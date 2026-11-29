// qTest's host half (specs/external-links/qtest-test-cases.feature.md): the
// token routes behind Settings → qTest and the route that creates a
// feature's scenarios as test cases. They exist only while the plugin is
// mounted — switched off, every one answers 404 — and not in the hosted
// app, which keeps no device tokens. The last parent module a feature was
// published under is kept in the plugin's own settings, where the dialog
// reads it next time.

import {
  HOSTED_REFUSAL,
  QTEST_PROGRAM,
  isHostedMode,
  isPublishScope,
  json,
  moduleIdFromUrl,
  normalizeQtestBase,
  onQtestBase,
  parseModuleUrl,
  readFeatureView,
  saveFeature,
  saveQtestModule,
  serializeFeature,
  titleFromFileName,
  type Context,
  type DataAccess,
  type Feature,
  type Handler,
  type HostConfig,
  type Plugin,
} from "../../sdk/host";
import { QtestError, publishFeatureTestCases, validateToken as validateQtestToken } from "./server/qtest";
import { bareQtestToken, clearQtestToken, listQtestTokens, qtestToken, saveQtestToken } from "./server/tokens";

/** The plugin's setting the last parent module is kept under — the top-level key it had when built in. */
export const PARENT_URL_KEY = "qtestParentUrl";

/** No route of the plugin's in the hosted app. */
const unlessHosted =
  (handler: Handler): Handler =>
  (req, params) =>
    isHostedMode() ? json({ error: HOSTED_REFUSAL }, 403) : handler(req, params);

const getTokens: Handler = async () => json({ tokens: await listQtestTokens() });

// specs/external-links/qtest-test-cases.feature.md "One qTest token is kept
// on this device": checked against the site before it is kept, and the one
// token kept — saving replaces the last, whatever its site.
const postToken: Handler = async (req) => {
  const body = (await req.json().catch(() => ({}))) as { base?: unknown; token?: unknown };
  const token = typeof body.token === "string" ? bareQtestToken(body.token) : "";
  if (!token || token.length > 1024) {
    return json({ error: "Paste a qTest Bearer token" }, 400);
  }
  const base = typeof body.base === "string" ? normalizeQtestBase(body.base) : null;
  if (!base) {
    return json({ error: "Enter the qTest site's url, like https://acme.qtestnet.com" }, 400);
  }
  try {
    const { user } = await validateQtestToken(base, token);
    await saveQtestToken({ base, token, user });
    for (const other of await listQtestTokens()) {
      if (other.base.toLowerCase() !== base.toLowerCase()) await clearQtestToken(other.base);
    }
    return json({ base, user });
  } catch (e) {
    // What qTest answered goes along, for the error's detail box.
    const details = e instanceof QtestError ? e.details : undefined;
    return json({ error: (e as Error).message, ...(details ? { details } : {}) }, 400);
  }
};

const deleteToken: Handler = async (req) => {
  const body = (await req.json().catch(() => ({}))) as { base?: unknown };
  if (typeof body.base !== "string" || !body.base.trim()) return json({ error: "base is required" }, 400);
  await clearQtestToken(body.base);
  return json({ tokens: await listQtestTokens() });
};

// Create a feature's scenarios as qTest test cases
// (specs/external-links/qtest-test-cases.feature.md "Create qTest test cases
// from a feature"): one module named after the feature under the parent
// module the user names by its url, one test case per scenario — created
// the first time, updated after that. Each scenario then links its test
// case, and the feature its module, as `[qTest:…](url)` lines, saved the way
// the editor saves those links; the parent is remembered for next time.
const publish = (data: DataAccess, config: HostConfig): Handler =>
  data.withDir(async (dir, req, params) => {
    const body = (await req.json().catch(() => ({}))) as { parentUrl?: unknown; scope?: unknown };
    const scope = body.scope ?? "all";
    if (!isPublishScope(scope)) return json({ error: "scope must be all or published" }, 400);
    const parentUrl = typeof body.parentUrl === "string" ? body.parentUrl.trim() : "";
    const ref = parseModuleUrl(parentUrl);
    if (!ref) {
      return json(
        {
          error:
            "Paste the parent module's url from qTest, like https://acme.qtestnet.com/p/12/portal/project#tab=testdesign&object=0&id=901",
        },
        400,
      );
    }
    const record = await qtestToken(ref.base);
    if (!record) {
      return json({ error: `No qTest token for ${ref.base} — add one in Settings → qTest` }, 401);
    }
    const view = await readFeatureView(dir, params.file!);
    if (!view) return json({ error: "Feature not found" }, 404);
    const feature = view.parsed;
    const title = (feature.name.trim() || titleFromFileName(params.file!)).slice(0, 255);
    const linked = feature.qtest;
    const existingModuleId =
      linked && onQtestBase(linked.url, ref.base) ? (moduleIdFromUrl(linked.url) ?? undefined) : undefined;
    let result: Awaited<ReturnType<typeof publishFeatureTestCases>>;
    try {
      result = await publishFeatureTestCases({
        base: ref.base,
        token: record.token,
        projectId: ref.projectId,
        parentModuleId: ref.moduleId,
        feature,
        file: params.file!,
        title,
        scope,
        existingModuleId,
      });
    } catch (e) {
      if (e instanceof QtestError) return json({ error: e.message, ...(e.details ? { details: e.details } : {}) }, e.status);
      return json({ error: (e as Error).message }, 502);
    }
    const settings = await config.settings.read();
    if (settings[PARENT_URL_KEY] !== parentUrl) await config.settings.write({ [PARENT_URL_KEY]: parentUrl });
    // What kept the test cases from being tied to the Jira issue's requirement
    // is a warning: the test cases are written and linked back either way.
    const warnings: string[] = [...result.notices];
    const summary = {
      module: { id: result.module.id, pid: result.module.pid, url: result.module.url, created: result.module.created },
      cases: result.cases.map(({ scenarioName, id, pid, url, created }) => ({ scenarioName, id, pid, url, created })),
      created: result.cases.filter((c) => c.created).length,
      updated: result.cases.filter((c) => !c.created).length,
      // The test cases left in the module for no scenario — deleted, so the module is the feature's scenarios.
      deleted: result.deleted.length,
      deletedCases: result.deleted.map(({ id, pid, name }) => ({ id, pid, name })),
      // The requirements of the feature's Jira issues the test cases cover, those that were found.
      ...(result.requirements.length > 0 ? { requirements: result.requirements } : {}),
      title,
      parentUrl,
      // The test case qTest refused: the dialog stays open on it, with its details.
      ...(result.failed
        ? {
            failure: {
              scenarioName: result.failed.scenarioName,
              message: `${result.cases.length} of the test cases were written; “${result.failed.scenarioName}” was not: ${result.failed.error}`,
              ...(result.failed.details ? { details: result.failed.details } : {}),
            },
          }
        : {}),
    };
    const warned = () => (warnings.length > 0 ? { warning: warnings.join(" ") } : {});
    // The links back: the module on the feature, each test case on its scenario.
    const moduleLink = { program: QTEST_PROGRAM, ticket: result.module.pid, url: result.module.url };
    // A scenario left out of scope whose test case was deleted from the module loses its link.
    const scenarios = feature.scenarios.map((s, index) => {
      const written = result.cases.find((c) => c.index === index);
      if (written) return { ...s, qtest: { program: QTEST_PROGRAM, ticket: written.pid, url: written.url } };
      if (!result.unlinked.includes(index)) return s;
      const { qtest: _gone, ...rest } = s;
      return rest;
    });
    const next: Feature = { ...feature, qtest: moduleLink, scenarios };
    // The module and the parent it went under, kept in the document so the
    // dialog offers this feature that parent next time; the link lines are
    // saved first, as before, when they changed.
    const recorded = () => saveQtestModule(dir, params.file!, { id: result.module.id, parentUrl });
    if (serializeFeature(next) === serializeFeature(feature)) {
      return json({ ...(await recorded()), ...summary, ...warned(), message: "test case links unchanged" });
    }
    try {
      await saveFeature(dir, params.file!, serializeFeature(next));
      return json({ ...(await recorded()), ...summary, ...warned() });
    } catch (e) {
      // The test cases are in qTest; only the links back could not be written.
      warnings.push(`The test case links were not saved: ${(e as Error).message}`);
      return json({ ...view, ...summary, ...warned() });
    }
  });

const plugin: Plugin<Context, HostConfig> = {
  name: "qtest",
  inject: ["routes", "data"],
  async apply(ctx, config) {
    const routes = ctx.need("routes");
    const data = ctx.need("data");
    // The parent module the dialog last used, from when it was a top-level setting.
    await config.settings.adopt([PARENT_URL_KEY]);
    for (const [method, pattern, handler] of [
      ["GET", "/api/qtest/tokens", getTokens],
      ["POST", "/api/qtest/tokens", postToken],
      ["DELETE", "/api/qtest/tokens", deleteToken],
      ["POST", "/api/features/:file/qtest", publish(data, config)],
    ] as const) {
      ctx.effect(() => routes.add(method, pattern, unlessHosted(handler)));
    }
  },
};

export default plugin;
