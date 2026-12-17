// Confluence's host half (specs/external-links/confluence-wiki.feature.md):
// the routes behind Settings → Confluence (the wikis' tokens, the pause
// between calls, the page's template), the ones that publish a feature or a
// folder's features, and the reader the app's Import from Jira/Wiki asks for
// a wiki page. All of them exist only while the plugin is mounted — switched
// off, the routes answer 404 and the import takes no page url — and none in
// the hosted app, which keeps no device tokens, nor the demo's import.

import {
  HOSTED_REFUSAL,
  MAX_PAUSE_SECONDS,
  getLogger,
  htmlToMarkdown,
  isDemoMode,
  isHostedMode,
  isPauseSeconds,
  json,
  normalizeConfluenceBase,
  parseConfluencePageUrl,
  type Context,
  type Handler,
  type HostConfig,
  type ImportReader,
  type Plugin,
  type PluginSettings,
} from "../../sdk/host";
import { ConfluenceError, getPageBody, resolveParent, validateToken } from "./server/confluence";
import { PAUSE_KEY } from "./server/pause";
import { readPause, savePause } from "./server/pauseSetting";
import {
  getFolder,
  getTemplate,
  postPublish,
  postPublishFile,
  postPublishFolderFile,
  putTemplate,
} from "./server/publish";
import { clearConfluenceToken, confluenceToken, listConfluenceTokens, saveConfluenceToken } from "./server/tokens";

/** No route of the plugin's in the hosted app. */
const unlessHosted =
  (handler: Handler): Handler =>
  (req, params) =>
    isHostedMode() ? json({ error: HOSTED_REFUSAL }, 403) : handler(req, params);

// One personal access token per wiki, kept on this device and checked
// against the wiki before it is kept. The list never carries a token.
const getTokens: Handler = async () => json({ tokens: await listConfluenceTokens() });

const postToken: Handler = async (req) => {
  const body = (await req.json().catch(() => ({}))) as { base?: unknown; token?: unknown };
  if (typeof body.token !== "string" || !body.token.trim() || body.token.length > 1024) {
    return json({ error: "Paste a Confluence personal access token" }, 400);
  }
  const base = typeof body.base === "string" ? normalizeConfluenceBase(body.base) : null;
  if (!base) {
    return json({ error: "Enter the wiki's url, like https://wiki.acme.com or https://acme.com/wiki" }, 400);
  }
  try {
    const { user } = await validateToken(base, body.token.trim());
    await saveConfluenceToken({ base, token: body.token.trim(), user });
    return json({ base, user });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
};

const deleteToken: Handler = async (req) => {
  const body = (await req.json().catch(() => ({}))) as { base?: unknown };
  if (typeof body.base !== "string" || !body.base.trim()) return json({ error: "base is required" }, 400);
  await clearConfluenceToken(body.base);
  return json({ tokens: await listConfluenceTokens() });
};

const getPause =
  (settings: PluginSettings): Handler =>
  async () =>
    json({ pauseSeconds: await readPause(settings) });

const putPause =
  (settings: PluginSettings): Handler =>
  async (req) => {
    const body = (await req.json().catch(() => ({}))) as { pauseSeconds?: unknown };
    if (!isPauseSeconds(body.pauseSeconds)) {
      return json({ error: `The pause is a number of seconds from 0 to ${MAX_PAUSE_SECONDS}` }, 400);
    }
    await savePause(settings, body.pauseSeconds);
    return json({ pauseSeconds: await readPause(settings) });
  };

/**
 * The page a url names, read with its wiki's token, as markdown
 * (specs/jira-wiki-import.feature.md). A wiki without a token, and whatever
 * Confluence refuses, is a ConfluenceError — its status is the import's
 * answer.
 */
const wikiReader: ImportReader = {
  sites: async () => (await listConfluenceTokens()).map(({ base }) => ({ base })),
  async read({ url, base }) {
    const ref = parseConfluencePageUrl(url);
    if (!ref) throw new ConfluenceError("Not a Confluence page url", 400);
    const record = await confluenceToken(base);
    if (!record) throw new ConfluenceError(`No Confluence token for ${base} — add one in Settings → Confluence.`, 401);
    const { id } = await resolveParent(base, record.token, ref);
    const page = await getPageBody(base, record.token, id);
    return { url: page.url, title: page.title, text: htmlToMarkdown(page.html) };
  },
};

const plugin: Plugin<Context, HostConfig> = {
  name: "confluence",
  inject: ["routes", "data", "importReaders"],
  async apply(ctx, { settings }) {
    const routes = ctx.need("routes");
    const data = ctx.need("data");
    for (const [method, pattern, handler] of [
      ["GET", "/api/confluence/tokens", getTokens],
      ["POST", "/api/confluence/tokens", postToken],
      ["DELETE", "/api/confluence/tokens", deleteToken],
      ["GET", "/api/confluence/pause", getPause(settings)],
      ["PUT", "/api/confluence/pause", putPause(settings)],
      ["GET", "/api/confluence/template", data.withDir(getTemplate)],
      ["PUT", "/api/confluence/template", data.withDir(putTemplate)],
      ["POST", "/api/features/:file/confluence", data.withDir(postPublish(settings))],
      ["POST", "/api/features/:file/confluence/file", data.withDir(postPublishFile)],
      ["GET", "/api/folders/:path/confluence", data.withDir(getFolder)],
      ["POST", "/api/folders/:path/confluence/file", data.withDir(postPublishFolderFile)],
    ] as const) {
      ctx.effect(() => routes.add(method, pattern, unlessHosted(handler)));
    }
    // No reader in the demo or the hosted app, so no import of pages there.
    if (!isHostedMode() && !isDemoMode()) {
      ctx.effect(() => ctx.need("importReaders").add("wiki", wikiReader));
    }
    // The pause saved while it was the app's own setting, kept as it was. A
    // settings file that cannot be written leaves the default, nothing more.
    await settings.adopt([PAUSE_KEY]).catch((e: Error) => {
      getLogger("confluence").warn("The pause between calls could not be taken over", { "exception.message": e.message });
    });
  },
};

export default plugin;
