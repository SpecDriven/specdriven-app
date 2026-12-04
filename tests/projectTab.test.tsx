// Automates specs/app/project-plugin.feature.md in the browser half: the
// Project tab's urls, the Files tab's tree and pane rendered for it, and
// the loader mounting the tab for a specifications folder that has a code
// repository — reading the plugin's routes, not a directly opened code
// repository's. Static markup and the loader against a stand-in fetch.

import { test, expect, afterEach } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FILES_API, filesApi } from "../src/frontend/files/api";
import { files, type FilesState } from "../src/frontend/files/filesStore";
import { FilesPane } from "../src/frontend/files/FilesPane";
import { resultRows } from "../src/frontend/files/FilesSearch";
import { FilesSidebar, treeRows } from "../src/frontend/files/FilesSidebar";
import { client, matchPluginRoute, syncClientPlugins, tabs } from "../src/plugins/client/loader";
import { PROJECT_API, projectTab } from "../src/plugins/builtin/project/client";
import { parseProjectRoute, projectPath } from "../src/plugins/builtin/project/route";

const realFetch = globalThis.fetch;

afterEach(async () => {
  await syncClientPlugins([]);
  globalThis.fetch = realFetch;
});

/** A server with one code repository at `root.value`, or none while it is null. */
function fakeServer(root: { value: string | null }) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://x");
    calls.push(url.pathname);
    const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.pathname === "/api/project/root") return respond(200, { root: root.value });
    if (url.pathname.endsWith("/dir")) {
      return respond(200, { entries: [{ name: "README.md", path: "README.md", kind: "file" }] });
    }
    return respond(404, { error: "not here" });
  }) as unknown as typeof fetch;
  return calls;
}

/** Wait until `done` holds; the tab follows the server a turn or two later. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(done()).toBe(true);
}

const ON = [{ id: "project", enabled: true }];

test("the Project tab's urls are /project for home and /project/<path> for a file", () => {
  expect(parseProjectRoute("/project")).toEqual({ path: null });
  expect(parseProjectRoute("/project/src/a%20b.ts")).toEqual({ path: "src/a b.ts" });
  expect(projectPath({ path: null })).toBe("/project");
  expect(projectPath({ path: "src/a b.ts" })).toBe("/project/src/a%20b.ts");
  expect(parseProjectRoute(projectPath({ path: "docs/#1.md" }))).toEqual({ path: "docs/#1.md" });
  // Home is the specifications folder's, and Project settings is the app's page.
  expect(parseProjectRoute("/")).toBeNull();
  expect(parseProjectRoute("/project-settings")).toBeNull();
  expect(parseProjectRoute("/files/src/x.ts")).toBeNull();
});

test("the Project tab's tree and search results link to its own urls", () => {
  const state: FilesState = {
    root: "/code",
    dirs: {
      "": { entries: [{ name: "src", path: "src", kind: "dir" }] },
      src: { entries: [{ name: "x.ts", path: "src/x.ts", kind: "file" }] },
    },
    expanded: ["src"],
    open: null,
    goto: null,
  };
  const tree = renderToStaticMarkup(
    <>{treeRows(state, null, { toggle: async () => {} }, () => {}, "", 0, projectPath)}</>,
  );
  expect(tree.includes('href="/project/src/x.ts"')).toBe(true);
  expect(tree.includes('href="/files/')).toBe(false);
  const found = [{ path: "src/x.ts", matches: [{ line: 3, col: 1, length: 1, text: "x", start: 0, end: 1 }] }];
  const results = renderToStaticMarkup(<>{resultRows(found, null, { goTo: () => {} }, () => {}, projectPath)}</>);
  expect(results.includes('href="/project/src/x.ts"')).toBe(true);
  expect(results.includes('href="/files/')).toBe(false);
});

test("the Project tab's sidebar and empty pane carry its name", () => {
  const sidebar = renderToStaticMarkup(
    <FilesSidebar view={{ path: null }} navigate={() => {}} tabId="project" title="Project" hrefOf={projectPath} />,
  );
  expect(sidebar.includes('id="side-panel-project"')).toBe(true);
  expect(sidebar.includes('aria-labelledby="side-tab-project"')).toBe(true);
  expect(sidebar.includes('href="/project"')).toBe(true);
  const pane = renderToStaticMarkup(
    <FilesPane path={null} repoCrumb={{ label: "code" }} autosaveSeconds={6} canOpenInIdea tabTitle="Project" />,
  );
  expect(pane.includes("Pick a file in the Project tab.")).toBe(true);
});

test("a folder with a code repository gets the Project tab, reading the plugin's routes", async () => {
  const calls = fakeServer({ value: "/code" });
  await syncClientPlugins(ON);
  expect(tabs.list().map((t) => t.id)).toEqual(["project"]);
  expect(tabs.get("project")!.title).toBe("Project");
  expect(files.getState().root).toBe("/code");
  expect(filesApi("/dir")).toBe(`${PROJECT_API}/dir`);
  expect(calls.includes("/api/project/files/dir")).toBe(true);
  expect(calls.includes("/api/files/dir")).toBe(false);
  expect(matchPluginRoute("/project/src/x.ts")).toEqual({ tab: tabs.get("project")!, view: { path: "src/x.ts" } });
  // Home opens the repository's README.md.
  expect(projectTab.route.resolve!({ path: null })).toEqual({ path: "README.md" });
  expect(projectTab.route.title({ path: null })).toBe("code");
});

test("the Project tab comes and goes with the folder's code repository", async () => {
  const root: { value: string | null } = { value: null };
  fakeServer(root);
  await syncClientPlugins(ON);
  // Switched on, but the folder names no code repository: no tab.
  expect(tabs.list()).toEqual([]);
  // Project settings names one.
  root.value = "/code";
  client.emit("project/changed");
  await until(() => tabs.get("project") !== undefined);
  expect(files.getState().root).toBe("/code");
  // ...then another: the same tab, on the other repository.
  root.value = "/other";
  client.emit("settings/changed", {});
  await until(() => files.getState().root === "/other");
  expect(tabs.list().map((t) => t.id)).toEqual(["project"]);
  // ...then none again.
  root.value = null;
  client.emit("settings/changed", {});
  await until(() => tabs.get("project") === undefined);
  expect(files.getState().root).toBeNull();
});

test("switching the Project plugin off takes its tab and gives the files routes back", async () => {
  fakeServer({ value: "/code" });
  await syncClientPlugins(ON);
  expect(tabs.get("project") !== undefined).toBe(true);
  await syncClientPlugins([{ id: "project", enabled: false }]);
  expect(tabs.list()).toEqual([]);
  expect(files.getState().root).toBeNull();
  expect(filesApi("/dir")).toBe(`${FILES_API}/dir`);
});

test("a code repository opened directly shows its Files tab, not the Project tab", async () => {
  const calls = fakeServer({ value: "/code" });
  await syncClientPlugins(ON);
  expect(tabs.list().map((t) => t.id)).toEqual(["project"]);
  calls.length = 0;
  await syncClientPlugins(ON, { demo: false, codeRepo: "/code" });
  expect(tabs.list().map((t) => t.id)).toEqual(["files"]);
  expect(calls.includes("/api/files/dir")).toBe(true);
  expect(calls.includes("/api/project/files/dir")).toBe(false);
  // Back to the specifications folder: the Project tab, on its own routes again.
  await syncClientPlugins(ON, { demo: false, codeRepo: null });
  expect(tabs.list().map((t) => t.id)).toEqual(["project"]);
  expect(filesApi("/dir")).toBe(`${PROJECT_API}/dir`);
});
