// Import from Aha! (specs/external-links/aha-import.feature.md): the API
// keys this device holds per Aha! site, and the import of one Aha! feature
// as a new feature file — its requirements the scenarios, each linking its
// Aha! record. The import is opt-in: `ahaImport` in the plugin's settings,
// taken over from the app's own `ahaImport` switch (../host.ts). Mounted by
// ../host.ts, which keeps them out of the hosted app.

import {
  createFeature,
  json,
  normalizeAhaBase,
  parseAhaRecordUrl,
  parseAhaRef,
  saveResourceLinks,
  switchOnAhaLinks,
  type Handler,
  type PluginSettings,
} from "../../../sdk/host";
import { AhaError, getAhaFeature, validateAhaKey } from "./aha";
import { isAhaImportScope, planAhaImport } from "./ahaImport";
import { AHA_IMPORT_KEY } from "../ids";
import { ahaToken, clearAhaToken, listAhaTokens, saveAhaToken } from "./ahaTokens";

export { AHA_IMPORT_KEY };

/** The refusal while Import from Aha! is off. */
export const AHA_IMPORT_OFF = "Import from Aha! is off; switch it on in Settings → Import specs.";

/** Whether Import from Aha! is switched on. */
export async function ahaImportOn(settings: PluginSettings): Promise<boolean> {
  return (await settings.read())[AHA_IMPORT_KEY] === true;
}

// Aha! (specs/external-links/aha-import.feature.md "An Aha! API key is kept
// per site on this device"): one API key per Aha! site, kept on this device
// (./ahaTokens.ts), checked against the site before it is kept.
// The list never carries a key.
export const getAhaTokens: Handler = async () => json({ tokens: await listAhaTokens() });

export const postAhaToken: Handler = async (req) => {
  const body = (await req.json().catch(() => ({}))) as { base?: unknown; token?: unknown };
  if (typeof body.token !== "string" || !body.token.trim() || body.token.length > 1024) {
    return json({ error: "Paste an Aha! API key" }, 400);
  }
  const base = typeof body.base === "string" ? normalizeAhaBase(body.base) : null;
  if (!base) {
    return json({ error: "Enter the Aha! site's url, like https://acme.aha.io" }, 400);
  }
  try {
    const { user } = await validateAhaKey(base, body.token.trim());
    await saveAhaToken({ base, token: body.token.trim(), user });
    return json({ base, user });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
};

export const deleteAhaToken: Handler = async (req) => {
  const body = (await req.json().catch(() => ({}))) as { base?: unknown };
  if (typeof body.base !== "string" || !body.base.trim()) return json({ error: "base is required" }, 400);
  await clearAhaToken(body.base);
  return json({ tokens: await listAhaTokens() });
};

// (specs/external-links/aha-import.feature.md "Import a feature by its url",
// "Requirements become scenarios", "The feature links its Aha! record"): the
// Aha! feature the user names by its url — or its reference number against
// a site with a key — becomes a new feature file in the chosen folder, its
// requirements the scenarios, written the way createFeature writes a
// plugin's scaffold. The feature and each scenario then link their Aha!
// record on the document, like links added by hand, and Aha! links are
// switched on so the chips show. Only while Import from Aha! is switched on
// in Settings → Import specs.
export const postAhaImport =
  (settings: PluginSettings) =>
  async (dir: string, req: Request): Promise<Response> => {
    if (!(await ahaImportOn(settings))) return json({ error: AHA_IMPORT_OFF }, 403);
    const body = (await req.json().catch(() => ({}))) as {
      url?: unknown;
      base?: unknown;
      folder?: unknown;
      scope?: unknown;
    };
    const scope = body.scope ?? "requirements";
    if (!isAhaImportScope(scope)) return json({ error: "scope must be requirements or description" }, 400);
    const raw = typeof body.url === "string" ? body.url.trim() : "";
    const ref = parseAhaRecordUrl(raw) ?? (typeof body.base === "string" ? parseAhaRef(raw, body.base) : null);
    if (!ref) {
      return json({ error: "Paste an Aha! feature url, like https://acme.aha.io/features/APP-123" }, 400);
    }
    if (ref.kind !== "feature") {
      return json({ error: `Only Aha! features can be imported for now; ${ref.ref} is an ${ref.kind}` }, 400);
    }
    const record = await ahaToken(ref.base);
    if (!record) {
      return json({ error: `No Aha! API key for ${ref.base} — add one in Settings → Import specs` }, 401);
    }
    const folder = typeof body.folder === "string" ? body.folder.trim().replace(/^\/+|\/+$/g, "") : "";
    let ahaFeature: Awaited<ReturnType<typeof getAhaFeature>>;
    try {
      ahaFeature = await getAhaFeature(ref.base, record.token, ref.ref);
    } catch (e) {
      if (e instanceof AhaError) return json({ error: e.message }, e.status);
      return json({ error: (e as Error).message }, 502);
    }
    const plan = planAhaImport(ahaFeature, scope);
    let fileName: string;
    try {
      fileName = await createFeature(
        dir,
        folder ? `${folder}/${plan.name}` : plan.name,
        plan.text,
        (n) => `Import feature from Aha!: ${n} (${ahaFeature.referenceNum})`,
      );
    } catch (e) {
      const message = (e as Error).message;
      const exists = message.match(/^Feature file already exists: (.+)$/);
      if (exists) return json({ error: `Already imported as ${exists[1]} — open it instead.`, fileName: exists[1] }, 409);
      return json({ error: message }, 400);
    }
    const warnings: string[] = [];
    try {
      await saveResourceLinks(dir, fileName, null, "aha", [plan.featureLink]);
      for (const s of plan.scenarioLinks) {
        await saveResourceLinks(dir, fileName, { name: s.name, version: s.version }, "aha", [s.link]);
      }
    } catch (e) {
      // The file is there; only the links back could not be written.
      warnings.push(`The Aha! links were not saved: ${(e as Error).message}`);
    }
    await switchOnAhaLinks();
    return json(
      {
        fileName,
        title: plan.name,
        url: ahaFeature.url,
        reference: ahaFeature.referenceNum,
        scenarios: plan.scenarioLinks.length,
        ahaLinks: true,
        ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
      },
      201,
    );
  };
