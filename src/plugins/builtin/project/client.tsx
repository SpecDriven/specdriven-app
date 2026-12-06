// The Project tab's browser half (specs/app/project-plugin.feature.md): the
// specifications folder's code repository — the default one in Project
// settings — as a tab of its own. Everything on it is the Files tab's
// (src/frontend/files/, specs/app/code-repo-mode.feature.md): the tree, the
// plain code editor with its autosave and its "changed on disk" notice,
// Open in IntelliJ, Git Pull, the name search and the text search — pointed
// at the plugin's own routes and urls. The two tabs are never mounted
// together (the loader leaves the built-ins out while a code repository is
// the open folder), so they share the app's one files store.
//
// The tab is on offer only while the folder has a code repository on disk:
// the server says which, and the tab registers and unregisters as that
// comes and goes — a folder without one has no Project tab, whatever the
// switch says.

import { FolderCode } from "lucide-react";
import type { Context, Disposer, Plugin } from "../../kernel";
import type { TabPlugin } from "../../client/tabs";
import { FILES_API, setFilesApi } from "../../../frontend/files/api";
import { files } from "../../../frontend/files/filesStore";
import { FilesPane, readmeOf } from "../../../frontend/files/FilesPane";
import { spaClick } from "../../../frontend/files/FilesSearch";
import { FilesSidebar } from "../../../frontend/files/FilesSidebar";
import { findFiles, markedPath } from "../../../frontend/files/plugin";
import { baseName, FILES_HOME, filesKey, type FilesView } from "../../../frontend/files/route";
import { fileSearch } from "../../../frontend/files/searchStore";
import { repoDisplayName } from "../../../frontend/route";
import { manifest } from "./manifest";
import { parseProjectRoute, projectPath } from "./route";

/** The plugin's files routes (src/plugins/builtin/project/host.ts). */
export const PROJECT_API = "/api/project/files";

const TITLE = "Project";

/** The code repository's name, as the pane's trail and the window title show it. */
const repoName = () => repoDisplayName(files.getState().root ?? TITLE);

export const projectTab: TabPlugin<FilesView> = {
  id: manifest.id,
  title: TITLE,
  icon: FolderCode,
  order: 45,
  // The key a code repository's own Files tab has: the file tree, either way.
  shortcut: "g f",
  // The tab bar turns the sidebar to the tree; a row opens a file.
  opensOnSelect: false,
  route: {
    match: parseProjectRoute,
    path: projectPath,
    key: filesKey,
    title: (view) => (view.path ? baseName(view.path) : repoName()),
    home: FILES_HOME,
    // Home opens the repository's README.md when it has one; else the pane
    // asks for a file.
    resolve: (view) => {
      if (view.path !== null) return view;
      const readme = readmeOf(files.getState());
      return readme ? { path: readme } : view;
    },
  },
  Sidebar: ({ view, navigate }) => (
    <FilesSidebar view={view} navigate={navigate} tabId={manifest.id} title={TITLE} hrefOf={projectPath} />
  ),
  Pane: ({ view, app, navigate }) => (
    <FilesPane
      path={view.path}
      // The trail starts at the code repository, not at the specifications folder.
      repoCrumb={{
        label: repoName(),
        href: projectPath(FILES_HOME),
        title: files.getState().root ?? undefined,
        onClick: (e) => spaClick(e, () => navigate(FILES_HOME, { push: true })),
      }}
      autosaveSeconds={app.autosaveSeconds}
      canOpenInIdea
      tabTitle={TITLE}
      links={{ hrefOf: projectPath, match: parseProjectRoute, open: (v) => navigate(v, { push: true }) }}
    />
  ),
  palette: {
    group: TITLE,
    search: async (query, signal) =>
      (await findFiles(query, signal)).map((hit) => ({
        id: `project:${hit.path}`,
        label: hit.name,
        sub: markedPath(hit.path, hit.indexes),
        href: projectPath({ path: hit.path }),
        view: { path: hit.path },
      })),
  },
  // ⇧⌘F: the sidebar turns to the tab and its search field takes the focus.
  shortcuts: [
    { id: "project-search", keys: "mod+shift+f", label: "Search in project files", run: () => fileSearch.show() },
  ],
  recent: (view) => view.path,
  subscribe: files.subscribe,
};

/** Which repository the server would show: its folder, or null for none. */
export async function projectRoot(): Promise<string | null> {
  try {
    const res = await fetch("/api/project/root");
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { root?: unknown } | null;
    return typeof body?.root === "string" && body.root ? body.root : null;
  } catch {
    return null;
  }
}

const plugin: Plugin<Context> = {
  name: manifest.id,
  inject: ["tabs"],
  async apply(ctx) {
    const registry = ctx.need("tabs");
    setFilesApi(PROJECT_API);
    let registered: Disposer | null = null;
    let turn: Promise<void> = Promise.resolve();
    let gone = false;

    const drop = () => {
      if (registered) void registered();
      registered = null;
      files.reset();
      fileSearch.reset();
    };
    // The tab follows the folder's code repository: there while the server
    // names one, pointed at another when Project settings names another,
    // gone when the folder has none. One look at a time, in order.
    const follow = (): Promise<void> => {
      turn = turn.then(async () => {
        if (gone) return;
        const root = await projectRoot();
        if (gone) return;
        if (root === null) {
          drop();
          return;
        }
        if (files.getState().root !== root) fileSearch.reset();
        // The tree's top folder before the tab shows, so a deep link that
        // follows the mount — and home's README — find it there.
        await files.configure(root);
        if (!gone && !registered) registered = registry.add(projectTab as TabPlugin);
      });
      return turn;
    };

    ctx.effect(() => () => {
      gone = true;
      drop();
      setFilesApi(FILES_API);
    });
    // A folder switch: what the editor holds lands in this folder's
    // repository first; then the new folder's repository, or none.
    ctx.on("data/leaving", () => files.flush());
    ctx.on("data/changed", () => {
      drop();
      return follow();
    });
    // Project settings may have named another repository, or the first one
    // — saved on its page, or found changed when the app's state is read.
    ctx.on("project/changed", () => void follow());
    ctx.on("settings/changed", () => void follow());
    ctx.on("reload/tick", (open) => {
      void follow();
      // An agent or the IDE may have changed the files since: the tree is
      // listed again, and a file with nothing unsaved is read again.
      if (open?.tab === manifest.id) {
        void files.refresh();
        void files.recheck();
      }
    });
    await follow();
  },
};

export default plugin;
