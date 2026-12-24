// The special folders' shared host code (specs/app/roadmap.feature.md,
// specs/app/tasks.feature.md, specs/app/engineering-notebook.feature.md) —
// not a plugin itself. The notebook (src/plugins/builtin/notebook/host.ts)
// and the marketplace's `roadmap` and `tasks` plugins, which take it from the
// SDK (`pageFolderHost`), each register their routes from
// the groups below, parameterized by the folder's PageFolder descriptor
// (src/server/pages.ts), and add what only they have: a task's estimate, an
// entry's date, author, kind and supersession. The routes exist only while
// the folder's switch is on.
//
// What stays in the core: the switch creating the folder on the spot
// (api.ts putState), `scope=<folder>` search, and the notebook's drift pass
// (src/server/reload.ts), which runs whether the switch is on or off — the
// switch hides the tab, it must not strip a teammate's entries of their
// documents (specs/app/engineering-notebook.feature.md "Entries are shared
// through git").

import type { Context, Plugin } from "../../../kernel";
import { json, type Params } from "../../../../server/http";
import {
  archivePage,
  createPage,
  createPageFolder,
  deleteArchivedPage,
  deletePage,
  deletePageFolder,
  ensurePageFolder,
  ensureProjectPage,
  importPageDrift,
  listArchivedPages,
  listPageFolders,
  listPages,
  listProjects,
  movePage,
  pageFolderNamed,
  readPage,
  renamePageFile,
  renamePageFolder,
  restorePage,
  savePage,
  type PageFolder,
  type RenamePageOptions,
} from "../../../../server/pages";
import { currentAuthor } from "../../../../server/user";

/** A route handler against the data dir. */
export type DirHandler = (dir: string, req: Request, params: Params) => Response | Promise<Response>;

/** Adds a route for as long as the plugin is mounted. */
export type AddRoute = (method: string, pattern: string, handler: DirHandler) => void;

/** A folder plugin's routes start here: `/api/roadmap`, `/api/tasks`, `/api/notebook`. */
export const apiBase = (kind: PageFolder): string => `/api/${kind.folder}`;

/** The request's JSON body, or null when it has none or is not JSON. */
export const body = <T>(req: Request): Promise<T | null> =>
  req.json().catch(() => null) as Promise<T | null>;

/**
 * How a folder plugin adds its routes: against the data dir, with the pages
 * module's errors as 400 answers, and each one gone when the plugin is.
 * Needs `routes` and `data` injected.
 */
export function pageRoutes(ctx: Context): AddRoute {
  const routes = ctx.need("routes");
  const data = ctx.need("data");
  return (method, pattern, handler) =>
    ctx.effect(() =>
      routes.add(
        method,
        pattern,
        data.withDir(async (dir, req, params) => {
          try {
            return await handler(dir, req, params);
          } catch (e) {
            return json({ error: (e as Error).message }, 400);
          }
        }),
      ),
    );
}

/**
 * The folder's list and create, as the roadmap and the tasks have them. An
 * ordered folder lists its subfolders too, empty ones included, so a folder
 * just made has a row to drop a page on — and a projects folder its
 * subfolders as the projects they are, each with its name and owner. The
 * notebook lists and creates its own way (src/plugins/builtin/notebook/host.ts).
 */
export function addListAndCreate(add: AddRoute, kind: PageFolder): void {
  const base = apiBase(kind);
  add("GET", base, async (dir) =>
    json({
      pages: await listPages(dir, kind),
      ...(kind.ordered ? { folders: await listPageFolders(dir, kind) } : {}),
      ...(kind.projects ? { projects: await listProjects(dir, kind) } : {}),
    }),
  );
  add("POST", base, async (dir, req) => {
    const b = await body<{ name?: unknown }>(req);
    if (typeof b?.name !== "string") return json({ error: "name is required" }, 400);
    return json({ fileName: await createPage(dir, kind, b.name) }, 201);
  });
}

/**
 * An ordered folder's own order and subfolders (specs/app/tasks.feature.md
 * "Reorder tasks by dragging", "Task folder menu", specs/app/roadmap
 * .feature.md "Reorder roadmap pages"): a page put before another page of a
 * folder — or last, with no `before` — and the subfolders' ⋯ menu, as the
 * Specs tree's folders have.
 */
export function addOrderRoutes(add: AddRoute, kind: PageFolder): void {
  const base = apiBase(kind);
  add("POST", `${base}/:file/move`, async (dir, req, params) => {
    const b = await body<{ folder?: unknown; before?: unknown }>(req);
    if (typeof b?.folder !== "string") return json({ error: "folder is required" }, 400);
    const before = typeof b.before === "string" ? b.before : null;
    return json(await movePage(dir, kind, params.file ?? "", b.folder, before));
  });
  add("POST", `${base}-folders`, async (dir, req) => {
    const b = await body<{ path?: unknown }>(req);
    if (typeof b?.path !== "string") return json({ error: "path is required" }, 400);
    return json({ path: await createPageFolder(dir, kind, b.path) }, 201);
  });
  add("POST", `${base}-folders/:path/rename`, async (dir, req, params) => {
    const b = await body<{ name?: unknown }>(req);
    if (typeof b?.name !== "string") return json({ error: "name is required" }, 400);
    return json(await renamePageFolder(dir, kind, params.path ?? "", b.name));
  });
  add("DELETE", `${base}-folders/:path`, async (dir, _req, params) =>
    json(await deletePageFolder(dir, kind, params.path ?? "")),
  );
}

/**
 * A project's page (specs/app/tasks.feature.md "Projects group tasks"),
 * made the first time a project without one is opened; read, saved and
 * assigned like any page from then on.
 */
export function addProjectRoutes(add: AddRoute, kind: PageFolder): void {
  add("POST", `${apiBase(kind)}-folders/:path/page`, async (dir, _req, params) =>
    json({ fileName: await ensureProjectPage(dir, kind, params.path ?? "") }),
  );
}

/**
 * Archiving (specs/app/roadmap.feature.md "Archive a roadmap page"): the
 * markdown leaves the data repo and the page's document is kept, listed
 * under `<base>-archive` until it is restored or deleted for good. Each is
 * committed and pushed. Not on the read-only site's allowlist
 * (src/server/readOnlyMode.ts): an archived page is not shown there.
 */
export function addArchiveRoutes(add: AddRoute, kind: PageFolder): void {
  const base = apiBase(kind);
  add("POST", `${base}/:file/archive`, async (dir, _req, params) =>
    json(await archivePage(dir, kind, params.file ?? "", { by: await currentAuthor() })),
  );
  add("GET", `${base}-archive`, async (dir) => json({ pages: await listArchivedPages(dir, kind) }));
  add("POST", `${base}-archive/:file/restore`, async (dir, _req, params) =>
    json(await restorePage(dir, kind, params.file ?? "")),
  );
  add("DELETE", `${base}-archive/:file`, async (dir, _req, params) =>
    json(await deleteArchivedPage(dir, kind, params.file ?? "")),
  );
}

/**
 * What every page answers: read, save, rename and delete. Added after a
 * plugin's own `<base>/:file/<verb>` routes, as the last of its routes.
 */
export function addPageRoutes(
  add: AddRoute,
  kind: PageFolder,
  rename: RenamePageOptions = {},
): void {
  const base = apiBase(kind);
  add("GET", `${base}/:file`, async (dir, _req, params) => {
    const page = await readPage(dir, kind, params.file ?? "");
    return page === null
      ? json({ error: `${kind.label[0]!.toUpperCase()}${kind.label.slice(1)} not found` }, 404)
      : json(page);
  });

  // The page editor's autosave: a local write through the page's document —
  // the reload cron commits and pushes it, like a saved scenario. `base` is
  // the text the editor edited, so what the page gained since it was loaded
  // is merged in rather than written over.
  add("PUT", `${base}/:file`, async (dir, req, params) => {
    const b = await body<{ content?: unknown; base?: unknown }>(req);
    if (typeof b?.content !== "string") return json({ error: "content is required" }, 400);
    const from = typeof b.base === "string" ? b.base : undefined;
    return json(await savePage(dir, kind, params.file ?? "", b.content, from));
  });

  // Renaming a page (specs/app/roadmap.feature.md): the `# heading` and the
  // file both, so the url follows the title — a `git mv`, committed and
  // pushed. The notebook passes relinkEntries, so the links naming an entry
  // follow it.
  add("POST", `${base}/:file/rename`, async (dir, req, params) => {
    const b = await body<{ name?: unknown }>(req);
    if (typeof b?.name !== "string") return json({ error: "name is required" }, 400);
    return json(await renamePageFile(dir, kind, params.file ?? "", b.name, rename));
  });

  // Deleting a page (specs/app/roadmap.feature.md): the markdown and its
  // document go, committed and pushed like a deleted feature.
  add("DELETE", `${base}/:file`, async (dir, _req, params) =>
    json(await deletePage(dir, kind, params.file ?? "")),
  );
}

/**
 * The sync tick (src/server/reload.ts), scenario "Create roadmap folder if
 * necessary" and its twin for tasks: the folder is made when the repo has
 * none — the push commits everything in it like any other saved change —
 * and the pages' documents are kept in step with their markdown. Not the
 * notebook's: see the head of this file. Needs `sync` injected.
 */
export function keepFolderInStep(ctx: Context, kind: PageFolder): void {
  ctx.effect(() =>
    ctx.need("sync").drift(async (dir) => {
      await ensurePageFolder(dir, kind);
      return importPageDrift(dir, kind);
    }),
  );
}

/** What a plugin adds to its folder's host half. */
export interface PageFolderHostOptions {
  /** The plugin's own routes, added before the shared `<base>/:file` ones. */
  routes?: (add: AddRoute) => void;
}

/**
 * The whole host half of a plugin that shows one of the app's page folders,
 * by the folder's name — what the plugin SDK publishes
 * (src/plugins/sdk/host.ts), so the roadmap needs nothing else of the app.
 * What the folder can do — keep an order, hold projects, archive — comes
 * from its descriptor, which stays the core's (src/server/pageFolders.ts):
 * search, the commit messages and the document store read it too. A folder
 * the app does not have is an error, which is the reason Settings → Plugins
 * shows.
 */
export function pageFolderHost(folder: string, options: PageFolderHostOptions = {}): Plugin<Context> {
  return {
    name: folder,
    inject: ["routes", "data", "sync"],
    apply(ctx) {
      const kind = pageFolderNamed(folder);
      if (!kind) throw new Error(`SpecDriven has no page folder named "${folder}"`);
      const add = pageRoutes(ctx);
      addListAndCreate(add, kind);
      if (kind.ordered) addOrderRoutes(add, kind);
      if (kind.projects) addProjectRoutes(add, kind);
      if (kind.archivable) addArchiveRoutes(add, kind);
      options.routes?.(add);
      addPageRoutes(add, kind);
      keepFolderInStep(ctx, kind);
    },
  };
}
