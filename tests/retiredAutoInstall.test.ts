// Retired built-ins the app installs by itself (src/plugins/host/
// autoInstall.ts ensureRetiredPlugins, specs/external-links/qtest-test-cases
// .feature.md "An app that had qTest on installs it from the marketplace",
// specs/jira-integration/jira-plugin.feature.md "An app that had Jira on
// installs it from the marketplace", specs/external-links/confluence-wiki
// .feature.md "An app that had Confluence on installs it from the
// marketplace"): qTest, Jira, Confluence, Import specs, Tests, the Roadmap, Tasks and GitHub issues left the app for the
// marketplace, so an app that finds one on in a profile — a folder's list,
// or `qtestLinks: true` / `jiraEnabled: true` / `confluenceEnabled: true`
// from before plugins — and not installed installs it at start, once,
// remembered only when it worked; turning qTest on in Settings installs it
// too. The Event Models, retired without the flag, are left to
// "Find in marketplace". One flagged "everyone" (specs/app/plugins.feature.md
// "A plugin everyone had is installed on the first start") is installed
// whatever the profiles say, just as once. Driven with fakes for the marketplace and the
// installer, and at the start and the switch through the API with a
// dist-only stand-in for the plugin.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retiredManifests } from "../src/plugins/builtin/manifests";
import { autoInstalled, ensureRetiredPlugins, setAutoInstallDeps, type AutoInstallDeps } from "../src/plugins/host/autoInstall";
import { pluginStates, rescanPlugins, stopWatching, syncPlugins } from "../src/plugins/host/loader";
import { pluginsHome } from "../src/plugins/host/sources";
import type { PluginManifest } from "../src/plugins/manifest";
import type { MarketplacePlugin, MarketplaceRef } from "../src/plugins/marketplace";
import {
  applyStartupState,
  autoInstalledOnStart,
  handleApi,
  reloader,
  retiredInstalled,
  syncedOnStart,
} from "../src/server/api";
import { readState, writeState } from "../src/server/state";
import { sourceLiteral } from "./helpers/sourceLiteral";

const realHome = process.env.SPECDRIVEN_HOME;
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "specdriven-retired-install-"));
  process.env.SPECDRIVEN_HOME = home;
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  if (realHome === undefined) delete process.env.SPECDRIVEN_HOME;
  else process.env.SPECDRIVEN_HOME = realHome;
});

const market: MarketplaceRef = { name: "specdriven", source: "https://example.test/plugins" };
const rows: MarketplacePlugin[] = [
  { name: "event-model", source: "./plugins/event-model", description: "Event models" },
  { name: "qtest", source: "./plugins/qtest", description: "qTest" },
  { name: "jira", source: "./plugins/jira", description: "Jira" },
  { name: "confluence", source: "./plugins/confluence", description: "Confluence" },
];

function fakes(over: { installed?: string[]; fail?: boolean; indexes?: AutoInstallDeps["indexes"] } = {}) {
  const installed: string[] = [];
  const persisted: Record<string, unknown>[] = [];
  return {
    installed,
    persisted,
    persist: async (s: Record<string, unknown>) => void persisted.push(structuredClone(s)),
    deps: {
      marketplaces: [market],
      installed: async () => over.installed ?? [],
      install: async (_e: MarketplaceRef, name: string) => {
        if (over.fail) throw new Error("clone failed");
        installed.push(name);
      },
      indexes: over.indexes ?? (async () => [{ entry: market, plugins: rows }]),
      log: () => {},
      // Those installed where they were on; the ones for everyone have tests
      // of their own below.
      retired: retiredManifests.filter((m) => m.autoInstall !== "everyone"),
    },
  };
}

test("a folder's list with qTest on installs it, once, and remembers it", async () => {
  const state: Record<string, unknown> = {
    dataRepo: "/a",
    plugins: { format: 2, repos: { "/a": { enabled: ["specs"] }, "/b": { enabled: ["specs", "qtest", "event-model"] } } },
  };
  const f = fakes();
  const first = await ensureRetiredPlugins(state, f.persist, f.deps);
  // qTest, from another folder's list; the Event Models wait for the marketplace page.
  expect(first.installed).toEqual(["qtest"]);
  expect(f.installed).toEqual(["qtest"]);
  expect(autoInstalled(f.persisted[0]!)).toEqual(["qtest"]);

  // Installed once: a later start leaves it alone even if its folder was removed since.
  const again = fakes();
  const second = await ensureRetiredPlugins(state, again.persist, again.deps);
  expect(second.installed).toEqual([]);
  expect(second.skipped).toEqual([{ name: "qtest", why: "removed by the user" }]);
  expect(again.persisted).toEqual([]);
});

test("a settings file from when qTest was built in, with its switch on, installs it", async () => {
  const f = fakes();
  const result = await ensureRetiredPlugins({ qtestLinks: true, plugins: { format: 2, repos: {} } }, f.persist, f.deps);
  expect(result.installed).toEqual(["qtest"]);
  // Off, or never on: nothing.
  const off = fakes();
  expect((await ensureRetiredPlugins({ qtestLinks: false }, off.persist, off.deps)).installed).toEqual([]);
  expect((await ensureRetiredPlugins({ plugins: { enabled: ["specs"] } }, off.persist, off.deps)).installed).toEqual([]);
  expect(off.installed).toEqual([]);
});

test("an installed qTest is left as it is", async () => {
  const f = fakes({ installed: ["qtest"] });
  const result = await ensureRetiredPlugins({ plugins: { enabled: ["qtest"] } }, f.persist, f.deps);
  expect(result).toEqual({ installed: [], skipped: [{ name: "qtest", why: "installed" }], errors: [] });
});

test("a marketplace that cannot be reached, or a failed install, means another try next start", async () => {
  const state: Record<string, unknown> = { plugins: { enabled: ["specs", "qtest"] } };
  const offline = fakes({ indexes: async () => [{ entry: market, plugins: [], error: "offline" }] });
  const unreached = await ensureRetiredPlugins(state, offline.persist, offline.deps);
  expect(unreached.installed).toEqual([]);
  expect(unreached.errors).toEqual(["specdriven: offline"]);
  expect(unreached.skipped).toEqual([{ name: "qtest", why: "in no marketplace" }]);
  expect(offline.persisted).toEqual([]);

  const failing = fakes({ fail: true });
  const failed = await ensureRetiredPlugins(state, failing.persist, failing.deps);
  expect(failed.errors).toEqual(["qtest: clone failed"]);
  expect(autoInstalled(state)).toEqual([]);

  const next = fakes();
  expect((await ensureRetiredPlugins(state, next.persist, next.deps)).installed).toEqual(["qtest"]);
});

test("a switch turned on installs it again, whatever was installed before", async () => {
  const state: Record<string, unknown> = { plugins: { enabled: ["specs", "qtest"], autoInstalled: ["qtest"] } };
  const f = fakes();
  const result = await ensureRetiredPlugins(state, f.persist, f.deps, { ids: ["qtest"], again: true });
  expect(result.installed).toEqual(["qtest"]);
});

test("Jira on from when it was built in — by its old switch, or on a folder's list — installs it, once", async () => {
  // The switch Settings → Jira had before plugins.
  const old = fakes();
  const fromSwitch = await ensureRetiredPlugins({ jiraEnabled: true, plugins: { format: 2, repos: {} } }, old.persist, old.deps);
  expect(fromSwitch.installed).toEqual(["jira"]);
  // A folder's list from 0.1.324, where Jira was a built-in plugin.
  const state: Record<string, unknown> = {
    dataRepo: "/a",
    plugins: { format: 2, repos: { "/a": { enabled: ["specs"] }, "/b": { enabled: ["specs", "jira"] } } },
  };
  const listed = fakes();
  expect((await ensureRetiredPlugins(state, listed.persist, listed.deps)).installed).toEqual(["jira"]);
  expect(autoInstalled(listed.persisted[0]!)).toEqual(["jira"]);
  // Once: removed since, it is left alone.
  const again = fakes();
  expect((await ensureRetiredPlugins(state, again.persist, again.deps)).skipped).toEqual([
    { name: "jira", why: "removed by the user" },
  ]);
  // Off, or never on: nothing — a fresh device finds it in the marketplace.
  const off = fakes();
  expect((await ensureRetiredPlugins({ jiraEnabled: false }, off.persist, off.deps)).installed).toEqual([]);
  expect((await ensureRetiredPlugins({ plugins: { enabled: ["specs"] } }, off.persist, off.deps)).installed).toEqual([]);
  expect(off.installed).toEqual([]);
});

test("Confluence on from when it was built in — by its old switch, or on a folder's list — installs it, once", async () => {
  // The switch Settings → Confluence had before plugins.
  const old = fakes();
  const fromSwitch = await ensureRetiredPlugins({ confluenceEnabled: true, plugins: { format: 2, repos: {} } }, old.persist, old.deps);
  expect(fromSwitch.installed).toEqual(["confluence"]);
  // A folder's list from 0.1.328, where Confluence was a built-in plugin.
  const state: Record<string, unknown> = {
    dataRepo: "/a",
    plugins: { format: 2, repos: { "/a": { enabled: ["specs"] }, "/b": { enabled: ["specs", "confluence"] } } },
  };
  const listed = fakes();
  expect((await ensureRetiredPlugins(state, listed.persist, listed.deps)).installed).toEqual(["confluence"]);
  expect(autoInstalled(listed.persisted[0]!)).toEqual(["confluence"]);
  // Once: removed since, it is left alone.
  const again = fakes();
  expect((await ensureRetiredPlugins(state, again.persist, again.deps)).skipped).toEqual([
    { name: "confluence", why: "removed by the user" },
  ]);
  // Off, or never on: nothing — a fresh device finds it in the marketplace.
  const off = fakes();
  expect((await ensureRetiredPlugins({ confluenceEnabled: false }, off.persist, off.deps)).installed).toEqual([]);
  expect(off.installed).toEqual([]);
  // Beside Jira, each is installed.
  const both = fakes();
  const pair = await ensureRetiredPlugins({ jiraEnabled: true, confluenceEnabled: true }, both.persist, both.deps);
  expect([...pair.installed].sort()).toEqual(["confluence", "jira"]);
});

test("Import specs is installed where a folder's list names it, not where it was switched off or never was", async () => {
  const listed: MarketplacePlugin[] = [...rows, { name: "import-specs", source: "./plugins/import-specs", description: "Import specs" }];
  const start = async (repos: Record<string, unknown>) => {
    const f = fakes({ indexes: async () => [{ entry: market, plugins: listed }] });
    const result = await ensureRetiredPlugins({ dataRepo: "/a", plugins: { format: 2, repos } }, f.persist, f.deps);
    return result.installed;
  };
  // As 0.1.334 to 0.1.338 left the list: it had switched itself on.
  expect(await start({ "/a": { enabled: ["specs", "import-specs"], autoEnabled: ["import-specs"] } })).toEqual(["import-specs"]);
  expect(await start({ "/a": { enabled: ["specs"], autoEnabled: ["import-specs"] } })).toEqual([]);
  expect(await start({ "/a": { enabled: ["specs"] } })).toEqual([]);
});

test("Tests on from when it was built in is installed though its row is tagged experimental, and only there", async () => {
  const listed: MarketplacePlugin[] = [
    ...rows,
    { name: "tests", source: "./plugins/tests", description: "Test management", tags: ["experimental"] },
  ];
  const start = async (state: Record<string, unknown>) => {
    const f = fakes({ indexes: async () => [{ entry: market, plugins: listed }] });
    return (await ensureRetiredPlugins(state, f.persist, f.deps)).installed;
  };
  // A folder's list from 0.1.339, and the switch from before plugins.
  expect(await start({ dataRepo: "/a", plugins: { format: 2, repos: { "/b": { enabled: ["specs", "tests"] } } } })).toEqual(["tests"]);
  expect(await start({ testing: true, plugins: { format: 2, repos: {} } })).toEqual(["tests"]);
  expect(await start({ dataRepo: "/a", plugins: { format: 2, repos: { "/a": { enabled: ["specs"] } } } })).toEqual([]);
  expect(await start({ testing: false })).toEqual([]);
});

test("the Roadmap on from when it was built in is installed, and only there", async () => {
  const listed: MarketplacePlugin[] = [...rows, { name: "roadmap", source: "./plugins/roadmap", description: "Roadmap" }];
  const start = async (state: Record<string, unknown>) => {
    const f = fakes({ indexes: async () => [{ entry: market, plugins: listed }] });
    return (await ensureRetiredPlugins(state, f.persist, f.deps)).installed;
  };
  // A folder's list from 0.1.341, and the switch from before plugins.
  expect(await start({ dataRepo: "/a", plugins: { format: 2, repos: { "/b": { enabled: ["specs", "roadmap"] } } } })).toEqual(["roadmap"]);
  expect(await start({ roadmap: true, plugins: { format: 2, repos: {} } })).toEqual(["roadmap"]);
  expect(await start({ dataRepo: "/a", plugins: { format: 2, repos: { "/a": { enabled: ["specs"] } } } })).toEqual([]);
  expect(await start({ roadmap: false })).toEqual([]);
});

test("Tasks on from when they were built in are installed, and only there", async () => {
  const listed: MarketplacePlugin[] = [...rows, { name: "tasks", source: "./plugins/tasks", description: "Tasks" }];
  const start = async (state: Record<string, unknown>) => {
    const f = fakes({ indexes: async () => [{ entry: market, plugins: listed }] });
    return (await ensureRetiredPlugins(state, f.persist, f.deps)).installed;
  };
  // A folder's list from 0.1.345, and the switch from before plugins.
  expect(await start({ dataRepo: "/a", plugins: { format: 2, repos: { "/b": { enabled: ["specs", "tasks"] } } } })).toEqual(["tasks"]);
  expect(await start({ tasks: true, plugins: { format: 2, repos: {} } })).toEqual(["tasks"]);
  expect(await start({ dataRepo: "/a", plugins: { format: 2, repos: { "/a": { enabled: ["specs"] } } } })).toEqual([]);
  expect(await start({ tasks: false })).toEqual([]);
});

test("GitHub issues on from when they were built in are installed, under the plugin's old id too, and only there", async () => {
  const listed: MarketplacePlugin[] = [...rows, { name: "github-issues", source: "./plugins/github-issues", description: "Issues" }];
  const start = async (state: Record<string, unknown>) => {
    const f = fakes({ indexes: async () => [{ entry: market, plugins: listed }] });
    return (await ensureRetiredPlugins(state, f.persist, f.deps)).installed;
  };
  // A folder's list from 0.1.346, one from before the plugin's id changed,
  // and the switch from before plugins.
  const inAnotherFolder = (id: string) => ({ dataRepo: "/a", plugins: { format: 2, repos: { "/b": { enabled: ["specs", id] } } } });
  expect(await start(inAnotherFolder("github-issues"))).toEqual(["github-issues"]);
  expect(await start(inAnotherFolder("issues"))).toEqual(["github-issues"]);
  expect(await start({ issues: true, plugins: { format: 2, repos: {} } })).toEqual(["github-issues"]);
  expect(await start(inAnotherFolder("notebook"))).toEqual([]);
  expect(await start({ issues: false })).toEqual([]);
});

/** A built-in everyone had, gone to the marketplace. */
const drawing: PluginManifest = {
  id: "drawing",
  api: "1",
  displayName: "Drawing",
  description: "Drawings",
  defaultEnabled: false,
  autoInstall: "everyone",
};
const withDrawing: MarketplacePlugin[] = [...rows, { name: "drawing", source: "./plugins/drawing", description: "Drawings" }];
const listsDrawing = async () => [{ entry: market, plugins: withDrawing }];

test("one for everyone is installed whatever the profiles say, once", async () => {
  // A new install: no folder, no list.
  const state: Record<string, unknown> = {};
  const f = fakes({ indexes: listsDrawing });
  expect((await ensureRetiredPlugins(state, f.persist, { ...f.deps, retired: [drawing] })).installed).toEqual(["drawing"]);
  expect(autoInstalled(f.persisted[0]!)).toEqual(["drawing"]);

  const again = fakes({ indexes: listsDrawing });
  const second = await ensureRetiredPlugins(state, again.persist, { ...again.deps, retired: [drawing] });
  expect(second).toEqual({ installed: [], skipped: [{ name: "drawing", why: "removed by the user" }], errors: [] });
});

test("Excalidraw is for everyone, and the only one", async () => {
  const listed: MarketplacePlugin[] = [...rows, { name: "excalidraw", source: "./plugins/excalidraw", description: "Diagrams" }];
  const f = fakes({ indexes: async () => [{ entry: market, plugins: listed }] });
  expect((await ensureRetiredPlugins({}, f.persist, { ...f.deps, retired: retiredManifests })).installed).toEqual(["excalidraw"]);
});

test("one for everyone that could not be reached is tried again next start", async () => {
  const state: Record<string, unknown> = {};
  const lines: string[] = [];
  const offline = fakes({ indexes: async () => [{ entry: market, plugins: [], error: "offline" }] });
  await ensureRetiredPlugins(state, offline.persist, { ...offline.deps, retired: [drawing], log: (line) => void lines.push(line) });
  expect(lines).toEqual([
    "Drawing comes with the app and is no longer built in, and no marketplace lists `drawing` (not reachable: specdriven: offline); trying again next start",
  ]);
  expect(offline.persisted).toEqual([]);
  const online = fakes({ indexes: listsDrawing });
  expect((await ensureRetiredPlugins(state, online.persist, { ...online.deps, retired: [drawing] })).installed).toEqual(["drawing"]);
});

test("one for everyone the user installed by hand is not brought back once removed", async () => {
  const state: Record<string, unknown> = {};
  const there = fakes({ installed: ["drawing"] });
  await ensureRetiredPlugins(state, there.persist, { ...there.deps, retired: [drawing] });
  expect(autoInstalled(there.persisted[0]!)).toEqual(["drawing"]);
  const removed = fakes({ indexes: listsDrawing });
  expect((await ensureRetiredPlugins(state, removed.persist, { ...removed.deps, retired: [drawing] })).installed).toEqual([]);
});

/** The kind of source each stand-in reads for the import, as the real plugin does. */
const READS: Record<string, string> = { jira: "jira", confluence: "wiki" };

// The start and the switch (src/server/api.ts): a dist-only stand-in for
// the plugin, as a marketplace install leaves it, whose host half adds the
// token route — and, for Jira and Confluence, the reader the import asks for
// an issue or a page.
async function standIn(_entry: MarketplaceRef, name: string): Promise<void> {
  const dir = join(pluginsHome(), name);
  await mkdir(join(dir, "dist"), { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name,
      version: name === "qtest" ? "2.0.0" : "1.0.0",
      specdriven: { id: name, api: "1", displayName: name, description: name, host: "./dist/host.js", defaultEnabled: true, ...(name === "drawing" ? { autoEnable: true } : {}) },
    }),
  );
  const reader =
    READS[name]
      ? `ctx.effect(() => ctx.need("importReaders").add(${sourceLiteral(READS[name])}, { sites: async () => [], read: async (ref) => ({ url: ref.url, title: ref.key, text: "" }) }));`
      : "";
  await writeFile(
    join(dir, "dist", "host.js"),
    `export default { name: ${sourceLiteral(name)}, inject: ["routes", "importReaders"], apply(ctx) {
      ctx.effect(() => ctx.need("routes").add("GET", ${sourceLiteral(`/api/${name}/tokens`)}, () => Response.json({ tokens: [] })));
      ${reader}
    } };`,
  );
}

async function withApp(
  run: (root: string, data: string) => Promise<void>,
  deps: AutoInstallDeps = {},
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "specdriven-retired-install-root-"));
  const realRoot = process.env.SPECDRIVEN_ROOT;
  const noInstall = process.env.SPECDRIVEN_NO_AUTO_INSTALL;
  process.env.SPECDRIVEN_ROOT = root;
  delete process.env.SPECDRIVEN_NO_AUTO_INSTALL;
  const data = join(root, "data");
  await mkdir(data, { recursive: true });
  setAutoInstallDeps({
    marketplaces: [market],
    commandFound: () => false,
    install: standIn,
    indexes: async () => [{ entry: market, plugins: rows }],
    log: () => {},
    ...deps,
  });
  try {
    await run(root, data);
  } finally {
    setAutoInstallDeps(null);
    await syncedOnStart();
    reloader.stop();
    stopWatching();
    await syncPlugins({ plugins: { enabled: [] } }, { sources: true, dataDir: null });
    await syncPlugins({});
    await rm(root, { recursive: true, force: true });
    if (realRoot === undefined) delete process.env.SPECDRIVEN_ROOT;
    else process.env.SPECDRIVEN_ROOT = realRoot;
    if (noInstall === undefined) delete process.env.SPECDRIVEN_NO_AUTO_INSTALL;
    else process.env.SPECDRIVEN_NO_AUTO_INSTALL = noInstall;
  }
}

const tokens = () => handleApi(new Request("http://localhost/api/qtest/tokens"));

test("a start with qTest on from when it was built in installs it, mounts it and records it", async () => {
  await withApp(async (root, data) => {
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0, qtestLinks: true } as never, root);
    await applyStartupState();
    await autoInstalledOnStart();
    const state = (await readState(root)) as { plugins: { autoInstalled: string[] }; qtestLinks?: boolean };
    expect(state.plugins.autoInstalled).toEqual(["qtest"]);
    expect(state.qtestLinks).toBeUndefined();
    expect(pluginStates().find((p) => p.id === "qtest")).toMatchObject({ installed: true, enabled: true, active: true });
    expect((await tokens())?.status).toBe(200);

    // Removed in Settings → Plugins, it stays off: the list drops it and the
    // folder's rescan does not adopt it again on its way out.
    const removed = await handleApi(new Request("http://localhost/api/plugins/qtest", { method: "DELETE" }));
    expect(removed!.status).toBe(200);
    expect(await tokens()).toBeNull();
    const after = (await readState(root)) as { plugins: { repos: Record<string, { enabled: string[] }> } };
    expect(after.plugins.repos[data]!.enabled).not.toContain("qtest");
  });
});

test("turning qTest on in Settings → Plugins installs the plugin and mounts it", async () => {
  await withApp(async (root, data) => {
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0, plugins: { format: 2, repos: { [data]: { enabled: ["specs"] } } } } as never, root);
    await applyStartupState();
    await autoInstalledOnStart();
    expect(await tokens()).toBeNull();
    const res = await handleApi(
      new Request("http://localhost/api/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plugins: { enabled: ["specs", "qtest"] } }),
      }),
    );
    expect(res!.status).toBe(200);
    await retiredInstalled();
    expect(pluginStates().find((p) => p.id === "qtest")).toMatchObject({ installed: true, enabled: true, active: true });
    expect((await tokens())?.status).toBe(200);
  });
});

// specs/jira-integration/jira-plugin.feature.md "An app that had Jira on
// installs it from the marketplace": the plugin arrives at start, its
// routes and its reader with it, and the import takes Jira urls again.
test("a start with Jira on from when it was built in installs it, mounts it and reads Jira for the import again", async () => {
  await withApp(async (root, data) => {
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0, jiraEnabled: true } as never, root);
    await applyStartupState();
    await autoInstalledOnStart();
    const state = (await readState(root)) as { plugins: { autoInstalled: string[] }; jiraEnabled?: boolean };
    expect(state.plugins.autoInstalled).toEqual(["jira"]);
    expect(state.jiraEnabled).toBeUndefined();
    expect(pluginStates().find((p) => p.id === "jira")).toMatchObject({ installed: true, enabled: true, active: true });
    expect((await handleApi(new Request("http://localhost/api/jira/tokens")))?.status).toBe(200);
    const shown = (await (await handleApi(new Request("http://localhost/api/state")))!.json()) as Record<string, unknown>;
    expect(shown.importKinds).toEqual(["jira"]);
    expect(shown.jiraEnabled).toBe(true);
  });
});

// specs/external-links/confluence-wiki.feature.md "An app that had Confluence
// on installs it from the marketplace": the same, and the tokens kept on this
// device while it was built in stay where the plugin looks for them.
test("a start with Confluence on from when it was built in installs it, mounts it and reads wiki pages for the import again", async () => {
  await withApp(async (root, data) => {
    const kept = JSON.stringify([{ base: "https://wiki.acme.com", token: "kept", user: "Ada" }]);
    await writeFile(join(home, "confluence-tokens.json"), kept);
    await writeState(
      { dataRepo: data, reloadFrequencySeconds: 0, confluenceEnabled: true, confluencePauseSeconds: 2 } as never,
      root,
    );
    await applyStartupState();
    await autoInstalledOnStart();
    const state = (await readState(root)) as {
      plugins: { autoInstalled: string[] };
      confluenceEnabled?: boolean;
      confluencePauseSeconds?: number;
    };
    expect(state.plugins.autoInstalled).toEqual(["confluence"]);
    expect(state.confluenceEnabled).toBeUndefined();
    // The pause from before the plugin is left for the plugin to take over.
    expect(state.confluencePauseSeconds).toBe(2);
    expect(await Bun.file(join(home, "confluence-tokens.json")).text()).toBe(kept);
    expect(pluginStates().find((p) => p.id === "confluence")).toMatchObject({ installed: true, enabled: true, active: true });
    expect((await handleApi(new Request("http://localhost/api/confluence/tokens")))?.status).toBe(200);
    const shown = (await (await handleApi(new Request("http://localhost/api/state")))!.json()) as Record<string, unknown>;
    expect(shown.importKinds).toEqual(["wiki"]);
    expect(shown.confluenceEnabled).toBe(true);
  });
});

async function expectNeverInstalled(id: string): Promise<void> {
  await withApp(async (root, data) => {
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0 } as never, root);
    await applyStartupState();
    await autoInstalledOnStart();
    expect(pluginStates().find((p) => p.id === id)).toBeUndefined();
    expect(await handleApi(new Request(`http://localhost/api/${id}/tokens`))).toBeNull();
    const shown = (await (await handleApi(new Request("http://localhost/api/state")))!.json()) as Record<string, unknown>;
    expect(shown.importKinds).toEqual([]);
  });
}

test("an app that never had Jira on installs nothing, and lists no Jira plugin", async () => {
  await expectNeverInstalled("jira");
});

test("an app that never had Confluence on installs nothing, and lists no Confluence plugin", async () => {
  await expectNeverInstalled("confluence");
});

const start = async () => {
  await applyStartupState();
  await autoInstalledOnStart();
};
const everyone: AutoInstallDeps = { retired: [drawing], indexes: listsDrawing };
const drawingRow = () => pluginStates().find((p) => p.id === "drawing");

test("a new install has a plugin everyone had, on; removed it stays removed, and installed again it is on again", async () => {
  await withApp(async (root, data) => {
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0 } as never, root);
    await start();
    expect(drawingRow()).toMatchObject({ installed: true, enabled: true, active: true });

    const removed = await handleApi(new Request("http://localhost/api/plugins/drawing", { method: "DELETE" }));
    expect(removed!.status).toBe(200);
    await start();
    expect(drawingRow()).toBeUndefined();

    await standIn(market, "drawing");
    await rescanPlugins();
    expect(drawingRow()).toMatchObject({ installed: true, enabled: true, active: true });
  }, everyone);
});

test("a folder that had it switched off while it was built in keeps it off", async () => {
  await withApp(async (root, data) => {
    const lists = { [data]: { enabled: ["specs"], autoEnabled: ["drawing"], checked: true } };
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0, plugins: { format: 2, repos: lists } } as never, root);
    await start();
    expect(drawingRow()).toMatchObject({ installed: true, enabled: false });
    await start();
    expect(drawingRow()).toMatchObject({ installed: true, enabled: false });
  }, everyone);
});

test("a start that may not reach the marketplaces installs nothing for everyone either", async () => {
  await withApp(async (root, data) => {
    process.env.SPECDRIVEN_NO_AUTO_INSTALL = "1";
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0 } as never, root);
    await start();
    expect(drawingRow()).toBeUndefined();
  }, everyone);
});
