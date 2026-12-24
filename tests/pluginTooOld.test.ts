// Automates specs/app/plugins.feature.md "A plugin too old for the app is
// updated by itself": a retired built-in's row may name the oldest version of
// the plugin this app loads (src/plugins/manifest.ts minVersion) — qTest's
// does, since one before 2.0.0 would create its test cases again and delete
// the ones it had made. An older one never runs, wherever it comes from,
// Settings says why, and one from a marketplace is updated at the start, held
// or not; offline it stays off until a start that finds the update.

import { $ } from "bun";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginBelowMinimum, retiredManifests } from "../src/plugins/builtin/manifests";
import { updateTooOldPlugins } from "../src/plugins/host/autoInstall";
import { setBuildDisabled } from "../src/plugins/host/build";
import { pluginStates, rebuildPlugin, stopWatching, syncPlugins } from "../src/plugins/host/loader";
import { pluginsHome, repoPluginsDir } from "../src/plugins/host/sources";
import { zipEntries } from "../src/plugins/host/zip";
import { INSTALL_RECORD_FILE, releaseFileName, setPermanentMarketplacesForTests, type InstallRecord } from "../src/plugins/marketplace";
import { applyStartupState, autoInstalledOnStart, handleApi, reloader, syncedOnStart } from "../src/server/api";
import { setGitEngine } from "../src/server/git";
import { readState, writeState } from "../src/server/state";
import { sourceLiteral } from "./helpers/sourceLiteral";

let root: string;
let home: string;
let work: string;
let data: string;
let market: string;
const NAMES = ["SPECDRIVEN_ROOT", "SPECDRIVEN_HOME", "SPECDRIVEN_NO_AUTO_INSTALL", "DEMO_MODE", "SPECDRIVEN_HOSTED"];
const saved = NAMES.map((name) => [name, process.env[name]] as const);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-too-old-root-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-too-old-home-"));
  work = await mkdtemp(join(tmpdir(), "specdriven-too-old-work-"));
  data = join(root, "data");
  market = join(work, "market");
  await mkdir(data, { recursive: true });
  for (const name of NAMES) delete process.env[name];
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  setBuildDisabled(true);
  setGitEngine("cli");
});

afterEach(async () => {
  await syncedOnStart();
  reloader.stop();
  stopWatching();
  await syncPlugins({ plugins: { enabled: [] } }, { sources: true, dataDir: null });
  await syncPlugins({});
  setBuildDisabled(false);
  setGitEngine(null);
  for (const dir of [root, home, work]) await rm(dir, { recursive: true, force: true });
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** A stand-in for the plugin at a version: a publish route that says which version answered. */
const files = (id: string, version: string | undefined) => ({
  "package.json": JSON.stringify({
    name: id,
    ...(version ? { version } : {}),
    specdriven: { id, api: "1", displayName: id === "qtest" ? "qTest" : id, description: id, host: "./dist/host.js", client: "./dist/client.js" },
  }),
  "dist/host.js": `export default { name: ${sourceLiteral(id)}, inject: ["routes"], apply(ctx) {
    ctx.effect(() => ctx.need("routes").add("POST", ${sourceLiteral(`/api/${id}/publish`)}, () => Response.json({ version: ${sourceLiteral(version ?? "")} })));
  } };`,
  "dist/client.js": `export default { name: ${sourceLiteral(id)}, apply() {} };`,
});

async function folder(dir: string, id: string, version: string | undefined, record?: Partial<InstallRecord>) {
  await mkdir(join(dir, "dist"), { recursive: true });
  for (const [path, text] of Object.entries(files(id, version))) await writeFile(join(dir, path), text);
  if (!record) return;
  const install = { marketplace: "local", name: id, source: `./plugins/${id}`, version, installedAt: "2026-11-13T00:00:00.000Z", ...record };
  await writeFile(join(dir, INSTALL_RECORD_FILE), JSON.stringify(install));
}

/** The marketplace, with each plugin released at the versions given, newest first. */
async function publish(plugins: Record<string, string[]>) {
  const encode = (text: string) => new TextEncoder().encode(text);
  if (!(await Bun.file(join(market, "marketplace.json")).exists())) {
    await mkdir(market, { recursive: true });
    await $`git init -q -b main ${market}`.quiet();
  }
  for (const [name, versions] of Object.entries(plugins)) {
    const release = join(market, "plugins", name, "release");
    await mkdir(release, { recursive: true });
    const releases = [];
    for (const version of versions) {
      const zip = zipEntries(Object.entries(files(name, version)).map(([path, text]) => ({ path, data: encode(text) })));
      const file = releaseFileName(name, version);
      await writeFile(join(release, file), zip);
      releases.push({ version, file, sha256: createHash("sha256").update(zip).digest("hex"), api: "1" });
    }
    await writeFile(join(release, "releases.json"), JSON.stringify({ plugin: name, releases }));
  }
  const rows = Object.entries(plugins).map(([name, [version]]) => ({ name, source: `./plugins/${name}`, description: name, version, api: "1" }));
  await writeFile(join(market, "marketplace.json"), JSON.stringify({ name: "Local", plugins: rows }));
  await $`git -C ${market} add -A`.quiet();
  await $`git -C ${market} -c user.name=Fixture -c user.email=fixture@example.com -c commit.gpgsign=false commit -q -m index`.quiet();
}

const settings = (enabled: string[], extra: Record<string, unknown> = {}) =>
  writeState(
    {
      dataRepo: data,
      reloadFrequencySeconds: 0,
      plugins: {
        format: 2,
        repos: { [data]: { enabled: ["specs", ...enabled] } },
        seen: enabled,
        // Its copy here is the fixture's; the SpecDriven one is always listed, and points nowhere.
        marketplaces: [{ name: "local", source: market }, { name: "specdriven", source: join(work, "nowhere") }],
        ...extra,
      },
    } as never,
    root,
  );
const start = async () => {
  await applyStartupState();
  await autoInstalledOnStart();
};
const publishRoute = async (id = "qtest") => {
  const res = await handleApi(new Request(`http://localhost/api/${id}/publish`, { method: "POST" }));
  return res === null || res.status === 404 ? 404 : ((await res.json()) as { version: string }).version;
};
const row = (id = "qtest") => pluginStates().find((p) => p.id === id)!;
const record = async () => JSON.parse(await readFile(join(pluginsHome(), "qtest", INSTALL_RECORD_FILE), "utf8")) as InstallRecord;
const OLD = "SpecDriven needs qTest 2.0.0 or newer; this is 1.0.1";

test("only qTest names a minimum, and a copy that names no version is below it", () => {
  expect(retiredManifests.filter((m) => m.minVersion).map((m) => [m.id, m.minVersion])).toEqual([["qtest", "2.0.0"]]);
  expect(pluginBelowMinimum("qtest", "1.0.1")).toBe(OLD);
  expect(pluginBelowMinimum("qtest", "2.0.0")).toBeNull();
  expect(pluginBelowMinimum("qtest", "10.0.0")).toBeNull();
  expect(pluginBelowMinimum("qtest", undefined)).toContain("names no version");
  expect(pluginBelowMinimum("jira", "0.0.1")).toBeNull();
});

test("a start updates it before it ever runs, one held at the old version too, and asks nothing", async () => {
  for (const held of [false, true]) {
    await rm(home, { recursive: true, force: true });
    await rm(market, { recursive: true, force: true });
    await publish({ qtest: ["2.1.0", "2.0.0", "1.0.1"], hello: ["1.1.0", "1.0.0"] });
    await folder(join(pluginsHome(), "qtest"), "qtest", "1.0.1", held ? { held: true } : {});
    await folder(join(pluginsHome(), "hello"), "hello", "1.0.0", {});
    await settings(["qtest", "hello"]);
    await applyStartupState();
    expect(await publishRoute()).not.toBe("1.0.1");
    await autoInstalledOnStart();
    expect(row()).toMatchObject({ version: "2.1.0", enabled: true, active: true });
    expect(row().error).toBeUndefined();
    expect(await publishRoute()).toBe("2.1.0");
    const now = await record();
    expect(now).toMatchObject({ version: "2.1.0", previous: "1.0.1" });
    expect(now.held).toBeUndefined();
    // Another plugin with an update is still asked about.
    expect(row("hello").version).toBe("1.0.0");
    const res = await handleApi(new Request("http://localhost/api/plugins/updates"));
    expect(((await res!.json()) as { updates: { id: string }[] }).updates.map((u) => u.id)).toEqual(["hello"]);
    await syncedOnStart();
    reloader.stop();
    stopWatching();
  }
}, 30_000);

test("offline it stays off with the reason, and a later start that reaches the marketplace updates it", async () => {
  await folder(join(pluginsHome(), "qtest"), "qtest", "1.0.1", {});
  await settings(["qtest"]);
  await start(); // no marketplace there yet
  expect(row()).toMatchObject({ displayName: "qTest", version: "1.0.1", enabled: true, active: false, error: OLD });
  expect(row().client).toBeUndefined();
  expect(await publishRoute()).toBe(404);
  // Nor by a switch turned off and on, or a rebuild.
  for (const enabled of [["specs"], ["specs", "qtest"]]) {
    const res = await handleApi(
      new Request("http://localhost/api/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plugins: { enabled } }),
      }),
    );
    expect(res!.status).toBe(200);
  }
  await rebuildPlugin("qtest");
  expect(await publishRoute()).toBe(404);

  await syncedOnStart();
  await publish({ qtest: ["2.0.0", "1.0.1"] });
  await start();
  expect(row()).toMatchObject({ version: "2.0.0", active: true });
  expect(await publishRoute()).toBe("2.0.0");
}, 30_000);

test("one installed while the marketplace had another name is updated from it all the same", async () => {
  await publish({ qtest: ["2.0.0", "1.0.1"] });
  setPermanentMarketplacesForTests([{ name: "specdriven", source: market }]);
  try {
    await folder(join(pluginsHome(), "qtest"), "qtest", "1.0.1", { marketplace: "specdriven" });
    await settings(["qtest"], { marketplaces: [{ name: "plugins", source: market }] });
    await start();
    expect(row()).toMatchObject({ version: "2.0.0", active: true });
    expect(await publishRoute()).toBe("2.0.0");
    // The record has the name of today, for the next update.
    expect(await record()).toMatchObject({ marketplace: "plugins", version: "2.0.0", previous: "1.0.1" });
  } finally {
    setPermanentMarketplacesForTests([]);
  }
}, 30_000);

test("a marketplace that has no newer one leaves it off, and says so in the log", async () => {
  await publish({ qtest: ["1.0.1"] });
  await folder(join(pluginsHome(), "qtest"), "qtest", "1.0.1", {});
  await settings(["qtest"]);
  await start();
  expect(await publishRoute()).toBe(404);
  const lines: string[] = [];
  const state = (await readState(root)) as Record<string, unknown>;
  expect(await updateTooOldPlugins(state, { log: (line) => void lines.push(line) })).toEqual([]);
  expect(lines).toEqual([`${OLD}, and no marketplace here has one; qtest stays off until the next start finds it`]);
});

test("an update that fails is logged and leaves the plugin off", async () => {
  const lines: string[] = [];
  const index = { name: "Local", plugins: [{ name: "qtest", source: "./plugins/qtest", description: "", releases: [{ version: "2.0.0", file: "q.zip", sha256: "" }] }] };
  const updated = await updateTooOldPlugins({}, {
    marketplaces: [{ name: "local", source: market }],
    installed: () => [
      { id: "qtest", displayName: "qTest", version: "1.0.1", install: { marketplace: "local", name: "qtest" } as InstallRecord },
      { id: "jira", displayName: "Jira", version: "0.0.1", install: { marketplace: "local", name: "jira" } as InstallRecord },
    ],
    indexes: async (entries) => [{ entry: entries[0]!, index }],
    update: async () => {
      throw new Error("no space left");
    },
    log: (line) => void lines.push(line),
  });
  expect(updated).toEqual([]);
  expect(lines).toEqual([`${OLD}; could not update it: no space left; trying again next start`]);
});

test("it never runs from a linked folder or a data folder's own plugins either", async () => {
  process.env.SPECDRIVEN_NO_AUTO_INSTALL = "1";
  const linked = join(work, "linked");
  await folder(linked, "qtest", "1.0.1");
  await settings(["qtest"], { sources: [{ path: linked }] });
  await start();
  expect(row()).toMatchObject({ source: "path", active: false, error: OLD });
  expect(await publishRoute()).toBe(404);
  await syncedOnStart();

  const own = join(repoPluginsDir(data), "qtest");
  await folder(own, "qtest", "1.0.1");
  await settings(["qtest"], { trusted: [own] });
  await start();
  expect(row()).toMatchObject({ source: "repo", active: false, error: OLD });
  expect(await publishRoute()).toBe(404);
});

test("a running copy put back to an old version stops with the rebuild", async () => {
  process.env.SPECDRIVEN_NO_AUTO_INSTALL = "1";
  const dir = join(pluginsHome(), "qtest");
  await folder(dir, "qtest", "2.0.0", {});
  await settings(["qtest"]);
  await start();
  expect(await publishRoute()).toBe("2.0.0");
  await folder(dir, "qtest", "1.0.1", {});
  await rebuildPlugin("qtest");
  expect(await publishRoute()).toBe(404);
  expect(row()).toMatchObject({ active: false, error: OLD });
});

test("an old version can't be picked in the marketplace list, and asking for it leaves the newer one", async () => {
  await publish({ qtest: ["2.0.0", "1.0.1"] });
  await folder(join(pluginsHome(), "qtest"), "qtest", "2.0.0", {});
  await settings(["qtest"]);
  await start();
  const listed = await handleApi(new Request("http://localhost/api/plugins/marketplaces"));
  const { marketplaces } = (await listed!.json()) as { marketplaces: { name: string; index?: { plugins: { releases: { version: string; refusal?: string }[] }[] } }[] };
  const releases = marketplaces.find((m) => m.name === "local")!.index!.plugins[0]!.releases;
  expect(releases.map((r) => [r.version, r.refusal])).toEqual([["2.0.0", undefined], ["1.0.1", "version 1.0.1 is too old for this app"]]);
  const res = await handleApi(
    new Request("http://localhost/api/plugins/qtest/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: "1.0.1" }),
    }),
  );
  expect(res!.status).toBeGreaterThanOrEqual(400);
  expect(((await res!.json()) as { error: string }).error).toContain("too old for this app");
  expect(await publishRoute()).toBe("2.0.0");
});
