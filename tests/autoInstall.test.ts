// Agent plugins installed for the commands found on this machine
// (src/plugins/host/autoInstall.ts, specs/agents/agent-plugins.feature.md
// "Agent plugins are installed for the commands found on this machine"):
// a marketplace row that names an agent whose command is on PATH is
// installed once; one the user removed is not installed again; a
// marketplace that cannot be reached installs nothing and says so. The
// offers the pane shows come from the cached indexes alone. Driven here
// with fakes for the marketplace, PATH and the installer.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentOffers,
  autoInstalled,
  ensureCommandPlugins,
  refreshMarketplacesOnStart,
  rememberAutoInstalled,
  setAutoInstallDeps,
} from "../src/plugins/host/autoInstall";
import { agents } from "../src/plugins/host/agents";
import { pluginStates, stopWatching, syncPlugins } from "../src/plugins/host/loader";
import { marketplacesHome, pluginsHome } from "../src/plugins/host/sources";
import { parseMarketplaceIndex, type MarketplacePlugin, type MarketplaceRef } from "../src/plugins/marketplace";
import { applyStartupState, autoInstalledOnStart, reloader, syncedOnStart } from "../src/server/api";
import { readState, writeState } from "../src/server/state";

const realHome = process.env.SPECDRIVEN_HOME;
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "specdriven-auto-install-"));
  process.env.SPECDRIVEN_HOME = home;
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  if (realHome === undefined) delete process.env.SPECDRIVEN_HOME;
  else process.env.SPECDRIVEN_HOME = realHome;
});

const market: MarketplaceRef = { name: "specdriven", source: "https://example.test/plugins" };
const rows: MarketplacePlugin[] = [
  { name: "agent-claude", source: "./plugins/agent-claude", description: "Claude", agent: { id: "claude", command: "claude" } },
  { name: "agent-codex", source: "./plugins/agent-codex", description: "Codex", agent: { id: "codex", command: "codex" } },
  { name: "agent-pi", source: "./plugins/agent-pi", description: "Pi", agent: { id: "pi", command: "pi" } },
  { name: "event-model", source: "./plugins/event-model", description: "Event models" },
];

test("the index's agent field is read when it names an id and a command", () => {
  const index = parseMarketplaceIndex({
    name: "m",
    plugins: [
      { name: "a", source: "./a", agent: { id: "gemini", command: " gemini " } },
      { name: "b", source: "./b", agent: { id: "x" } },
      { name: "c", source: "./c", agent: "gemini" },
    ],
  });
  expect(index.plugins.map((p) => p.agent)).toEqual([{ id: "gemini", command: "gemini" }, undefined, undefined]);
});

test("installs the agent plugins whose commands are on PATH, once, and remembers them", async () => {
  const installed: string[] = [];
  const persisted: unknown[] = [];
  const state: Record<string, unknown> = { plugins: { repos: {} } };
  const deps = {
    marketplaces: [market],
    commandFound: (c: string) => c === "claude" || c === "pi",
    installed: async () => ["agent-pi"],
    install: async (_e: MarketplaceRef, name: string) => {
      installed.push(name);
    },
    indexes: async () => [{ entry: market, plugins: rows }],
    log: () => {},
  };
  const first = await ensureCommandPlugins(state, async (s) => void persisted.push(structuredClone(s)), deps);
  expect(first.installed).toEqual(["agent-claude"]);
  expect(first.skipped).toEqual([
    { name: "agent-codex", why: "no `codex` on PATH" },
    { name: "agent-pi", why: "installed" },
  ]);
  expect(first.errors).toEqual([]);
  expect(autoInstalled(state)).toEqual(["agent-claude"]);
  expect(persisted).toHaveLength(1);

  // Gone from the plugin folders since (removed by the user): not installed
  // again, even with the command there.
  const second = await ensureCommandPlugins(state, async () => {}, deps);
  expect(second.installed).toEqual([]);
  expect(second.skipped).toContainEqual({ name: "agent-claude", why: "removed by the user" });
  expect(installed).toEqual(["agent-claude"]);
  rememberAutoInstalled(state, "agent-claude");
  expect(autoInstalled(state)).toEqual(["agent-claude"]);
});

test("a marketplace that cannot be reached, or an install that fails, installs nothing and is reported", async () => {
  const lines: string[] = [];
  const state: Record<string, unknown> = {};
  const result = await ensureCommandPlugins(state, async () => {}, {
    marketplaces: [market, { name: "other", source: "https://example.test/other" }],
    commandFound: () => true,
    installed: async () => [],
    install: async (_e, name) => {
      if (name === "agent-codex") throw new Error("clone failed");
    },
    indexes: async () => [
      { entry: market, plugins: rows.slice(0, 2) },
      { entry: { name: "other", source: "x" }, plugins: [], error: "offline" },
    ],
    log: (line) => lines.push(line),
  });
  expect(result.installed).toEqual(["agent-claude"]);
  expect(result.errors).toEqual(["agent-codex: clone failed", "other: offline"]);
  expect(lines.some((l) => l.includes("other not reachable"))).toBe(true);
  expect(autoInstalled(state)).toEqual(["agent-claude"]);
});

test("the offers come from the cached indexes on disk, for agents no plugin registers", async () => {
  const dir = join(marketplacesHome(), "specdriven");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "marketplace.json"), JSON.stringify({ name: "specdriven", plugins: rows }));
  const offers = await agentOffers({}, ["claude"], {
    marketplaces: [market, { name: "missing", source: "x" }],
    commandFound: (c) => c === "codex",
  });
  expect(offers).toEqual([
    { plugin: "agent-codex", marketplace: "specdriven", label: "Codex", description: "Codex", cli: "codex", cliFound: true },
    { plugin: "agent-pi", marketplace: "specdriven", label: "Pi", description: "Pi", cli: "pi", cliFound: false },
  ]);
  expect(await agentOffers({}, ["claude", "codex", "pi"], { marketplaces: [market] })).toEqual([]);
});

// The start itself (src/server/api.ts applyStartupState): the install runs
// after the plugins are synced, without being awaited, and what it put in
// place is mounted — the pane has its agent on the next /api/state.
test("a start installs the agent plugin for a command it finds, mounts it, and records it", async () => {
  const root = await mkdtemp(join(tmpdir(), "specdriven-auto-install-root-"));
  const realRoot = process.env.SPECDRIVEN_ROOT;
  const noInstall = process.env.SPECDRIVEN_NO_AUTO_INSTALL;
  process.env.SPECDRIVEN_ROOT = root;
  delete process.env.SPECDRIVEN_NO_AUTO_INSTALL;
  const data = join(root, "data");
  await mkdir(data, { recursive: true });
  // A dist-only plugin, as a marketplace install leaves it, whose host half
  // registers a provider.
  const install = async (_entry: MarketplaceRef, name: string) => {
    const dir = join(pluginsHome(), name);
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name,
        version: "1.0.0",
        specdriven: { id: name, api: "1", displayName: "Gem agent", description: "Gem in the pane", host: "./dist/host.js", autoEnable: true },
      }),
    );
    await writeFile(
      join(dir, "dist", "host.js"),
      `export default { name: ${JSON.stringify(name)}, inject: ["agents"], apply(ctx) {
        ctx.effect(() => ctx.need("agents").register({
          id: "gem", label: "Gem", description: "Gem", available: () => true, missingMessage: "no gem",
          capabilities: { permissionModes: ["default"], canInterrupt: false, canChangeModeMidSession: false, hasAccount: false, rememberPermissions: "none", oneShot: false },
          defaultPermissionMode: "default", async start() { throw new Error("not in this test"); },
        }));
      } };`,
    );
  };
  setAutoInstallDeps({
    marketplaces: [market],
    commandFound: (c) => c === "gem",
    install,
    indexes: async () => [{ entry: market, plugins: [{ name: "agent-gem", source: "./plugins/agent-gem", description: "Gem", agent: { id: "gem", command: "gem" } }, ...rows] }],
    log: () => {},
  });
  try {
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0 }, root);
    await applyStartupState();
    await autoInstalledOnStart();
    // Installed, remembered, found and mounted: the provider is on the registry.
    expect(((await readState(root)) as { plugins: { autoInstalled: string[] } }).plugins.autoInstalled).toEqual(["agent-gem"]);
    expect(pluginStates().find((p) => p.id === "agent-gem")).toMatchObject({ installed: true, enabled: true, active: true });
    expect(agents.get("gem")?.label).toBe("Gem");
    // Claude, Codex and Pi: their commands were not found, so nothing else arrived.
    expect(pluginStates().map((p) => p.id)).not.toContain("agent-claude");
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
});

// The start's marketplace refresh (refreshMarketplacesOnStart, specs/app/
// plugins.feature.md "The marketplaces are refreshed on start when
// external plugins are installed"): the default SpecDriven index — known by
// its url, whatever its name — is pulled on every start; every other
// marketplace only when a folder plugin is known.
test("the start's refresh pulls the default marketplace always and the others only when an external plugin is installed, and logs one it cannot reach", async () => {
  const pulled: string[][] = [];
  const lines: string[] = [];
  const other: MarketplaceRef = { name: "other", source: "https://example.test/other" };
  const deps = {
    marketplaces: [market, other],
    refresh: async (entries: readonly MarketplaceRef[]) => {
      pulled.push(entries.map((e) => e.name));
      return entries.map((e) => (e.name === "other" ? { name: e.name, error: "offline" } : { name: e.name }));
    },
    log: (line: string) => lines.push(line),
  };

  // Built-ins alone and no default index named: nothing is pulled.
  expect(await refreshMarketplacesOnStart({}, { ...deps, externalPlugins: () => [] })).toBeNull();
  expect(pulled).toEqual([]);

  // Built-ins alone: the default index, under the name the profile gave it, and nothing else.
  const defaultIndex: MarketplaceRef = { name: "plugins", source: "https://github.com/SpecDriven/plugins.git" };
  expect(
    await refreshMarketplacesOnStart({}, { ...deps, marketplaces: [defaultIndex, other], externalPlugins: () => [] }),
  ).toEqual({ refreshed: ["plugins"], errors: [] });
  expect(pulled).toEqual([["plugins"]]);
  pulled.length = 0;

  const result = await refreshMarketplacesOnStart({}, { ...deps, externalPlugins: () => ["event-model"] });
  expect(result).toEqual({ refreshed: ["specdriven"], errors: ["other: offline"] });
  expect(pulled).toEqual([["specdriven", "other"]]);
  expect(lines.some((l) => l.includes("other not refreshed on start"))).toBe(true);

  // Without a seam the profile's marketplaces are the ones pulled.
  pulled.length = 0;
  await refreshMarketplacesOnStart(
    { plugins: { marketplaces: [other] } },
    { refresh: deps.refresh, log: () => {}, externalPlugins: () => ["event-model"] },
  );
  expect(pulled).toEqual([["other"]]);
});

// specs/app/plugins.feature.md "Plugins are classified by tags, and the
// experimental ones are listed when asked for": what the index tags
// experimental is installed when the user picks it, never for a command
// found on PATH, and the pane does not offer it.
test("an agent plugin tagged experimental is neither installed for its command nor offered", async () => {
  const tagged: MarketplacePlugin[] = [
    rows[0]!,
    { name: "agent-lab", source: "./plugins/agent-lab", description: "Lab", agent: { id: "lab", command: "lab" }, tags: ["experimental"] },
  ];
  const installed: string[] = [];
  const state: Record<string, unknown> = {};
  const result = await ensureCommandPlugins(state, async () => {}, {
    marketplaces: [market],
    commandFound: () => true,
    installed: async () => [],
    install: async (_e: MarketplaceRef, name: string) => void installed.push(name),
    indexes: async () => [{ entry: market, plugins: tagged }],
    log: () => {},
  });
  expect(installed).toEqual(["agent-claude"]);
  expect(result.skipped).toEqual([{ name: "agent-lab", why: "experimental" }]);
  // Not remembered as installed: once the tag goes, the next start installs it.
  expect(autoInstalled(state)).toEqual(["agent-claude"]);

  const dir = join(marketplacesHome(), "specdriven");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "marketplace.json"), JSON.stringify({ name: "specdriven", plugins: tagged }));
  const offers = await agentOffers({}, [], { marketplaces: [market], commandFound: () => true });
  expect(offers.map((o) => o.plugin)).toEqual(["agent-claude"]);
});
