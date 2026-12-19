// Import specs' host half (specs/jira-wiki-import.feature.md,
// external-links/aha-import.feature.md): the routes behind the import
// dialogs — Analyze, the sites the readers hold a token for, Create — and
// Aha!'s keys and import. The Jira issues and wiki pages are read by the
// Jira and the Confluence plugins' readers (the app's `importReaders`). All
// of it exists only while the plugin is mounted — switched off, the routes
// answer 404 — and none in the hosted app, which keeps no device tokens.

import {
  HOSTED_REFUSAL,
  getLogger,
  isHostedMode,
  json,
  type Context,
  type Handler,
  type HostConfig,
  type Plugin,
} from "../../sdk/host";
import { AHA_IMPORT_KEY, deleteAhaToken, getAhaTokens, postAhaImport, postAhaToken } from "./server/ahaRoutes";
import { getImportSites, postImportCreate, postImportPropose } from "./server/routes";

/** No route of the plugin's in the hosted app. */
const unlessHosted =
  (handler: Handler): Handler =>
  (req, params) =>
    isHostedMode() ? json({ error: HOSTED_REFUSAL }, 403) : handler(req, params);

const plugin: Plugin<Context, HostConfig> = {
  name: "import-specs",
  inject: ["routes", "data", "importReaders"],
  async apply(ctx, { settings }) {
    const routes = ctx.need("routes");
    const data = ctx.need("data");
    const readers = ctx.need("importReaders");
    for (const [method, pattern, handler] of [
      ["POST", "/api/import/propose", data.withDir(postImportPropose(readers))],
      ["POST", "/api/import/create", data.withDir(postImportCreate(readers))],
      ["GET", "/api/import/sites", getImportSites(readers)],
      ["GET", "/api/aha/tokens", getAhaTokens],
      ["POST", "/api/aha/tokens", postAhaToken],
      ["DELETE", "/api/aha/tokens", deleteAhaToken],
      ["POST", "/api/aha/import", data.withDir(postAhaImport(settings))],
    ] as const) {
      ctx.effect(() => routes.add(method, pattern, unlessHosted(handler)));
    }
    // "Import features from Aha!" as it was switched while it was the app's
    // own setting, kept as it was. A settings file that cannot be written
    // leaves it off, nothing more.
    await settings.adopt([AHA_IMPORT_KEY]).catch((e: Error) => {
      getLogger("import-specs").warn("The Aha! import switch could not be taken over", { "exception.message": e.message });
    });
  },
};

export default plugin;
