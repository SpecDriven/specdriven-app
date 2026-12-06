// The Project tab's host half (specs/app/project-plugin.feature.md): the
// files of the specifications folder's code repository — the default one in
// Project settings — on routes that exist only while the plugin is mounted,
// so a switched-off tab answers 404 with no per-route check. The handlers
// are the ones a code repository opened directly is served by
// (src/server/filesRoutes.ts): the same tree, the same editor's read and
// save, the same searches, and the same refusals — nothing outside the
// repository, nothing inside `.git`.
//
// Not in a hosted worker (the core's files routes are refused there too),
// and not in the demo or on the read-only site, which have no code
// repository of their own to edit.

import { basename } from "node:path";
import type { Context, Plugin } from "../../kernel";
import type { DataAccess } from "../../host/services";
import { isDemoMode } from "../../../server/demoMode";
import { filesErrorResponse, filesHandlers, type WithRepo } from "../../../server/filesRoutes";
import { directoryExists } from "../../../server/fsx";
import { HOSTED_REFUSAL, isHostedMode } from "../../../server/hostedMode";
import { json, type Handler } from "../../../server/http";
import { readProjectSettings } from "../../../server/members";
import { isReadOnlyMode } from "../../../server/readOnlyMode";
import { manifest } from "./manifest";

/** Why the tab has no repository to show, worded for whoever asks. */
export const NO_CODE_REPO = "No code repository: set the default code repo in Project settings";

/** Whether this server serves a code repository's files at all. */
const served = () => !isHostedMode() && !isDemoMode() && !isReadOnlyMode();

/**
 * The data folder's code repository — the default one in Project settings —
 * when it is set and its folder is on disk; else null.
 */
export async function projectRepo(dataDir: string): Promise<string | null> {
  const { codeRepo } = await readProjectSettings(dataDir);
  return codeRepo !== null && (await directoryExists(codeRepo)) ? codeRepo : null;
}

/** Run a files handler in the data folder's code repository. */
const inProjectRepo =
  (data: DataAccess): WithRepo =>
  (handler) =>
    data.withDir(async (dir, req, params) => {
      if (!served()) return json({ error: isHostedMode() ? HOSTED_REFUSAL : "Not available here" }, 403);
      const root = await projectRepo(dir);
      if (root === null) return json({ error: NO_CODE_REPO }, 404);
      try {
        return await handler(root, req, params);
      } catch (e) {
        const refused = filesErrorResponse(e);
        if (refused) return refused;
        throw e;
      }
    });

const plugin: Plugin<Context> = {
  name: manifest.id,
  inject: ["routes", "data"],
  apply(ctx) {
    const routes = ctx.need("routes");
    const data = ctx.need("data");
    const add = (method: string, pattern: string, handler: Handler) =>
      ctx.effect(() => routes.add(method, pattern, handler));

    // Which repository the tab shows; `root` null says none, and the browser
    // half then offers no tab.
    add(
      "GET",
      "/api/project/root",
      data.withDir(async (dir) => {
        const root = served() ? await projectRepo(dir) : null;
        return json({ root, name: root === null ? null : basename(root) });
      }),
    );

    const files = filesHandlers(inProjectRepo(data));
    add("GET", "/api/project/files/dir", files.dir);
    add("GET", "/api/project/files/file", files.file);
    add("PUT", "/api/project/files/file", files.putFile);
    add("GET", "/api/project/files/image", files.image);
    add("POST", "/api/project/files/open-in-idea", files.openInIdea);
    add("POST", "/api/project/files/pull", files.pull);
    add("GET", "/api/project/files/find", files.find);
    add("GET", "/api/project/files/search", files.search);
  },
};

export default plugin;
