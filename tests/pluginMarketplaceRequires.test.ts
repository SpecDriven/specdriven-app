// Installing a plugin that requires a shared service (src/plugins/host/
// marketplace.ts, src/plugins/marketplace.ts; specs/app/plugins.feature.md
// "Installing a plugin brings the plugin that provides what it needs",
// "Removing a plugin others need says who will wait"): a local git
// marketplace lists a plugin that requires a service and one that provides
// it. Staging the first stages the second too and names it in the one
// consent; the confirmation installs both, the provider first, and switches
// it on with the plugin that needs it. A service nothing provides is said
// before the install; a plugin written for a later contract of the app's
// own AI service is refused with nothing fetched into the plugins folder.

import { $ } from "bun";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi, matchApi } from "../src/server/api";
import { setGitEngine } from "../src/server/git";
import { readState, writeState } from "../src/server/state";
import { pluginStates, stopWatching, syncPlugins } from "../src/plugins/host/loader";
import { setBuildDisabled } from "../src/plugins/host/build";
import { pluginsHome } from "../src/plugins/host/sources";
import { parseMarketplaceIndex, providersToInstall } from "../src/plugins/marketplace";
import { consentBody } from "../src/frontend/PluginMarketplace";
import { sourceLiteral } from "./helpers/sourceLiteral";

let root: string;
let home: string;
let work: string;
const saved = {
  SPECDRIVEN_ROOT: process.env.SPECDRIVEN_ROOT,
  SPECDRIVEN_HOME: process.env.SPECDRIVEN_HOME,
  DEMO_MODE: process.env.DEMO_MODE,
  SPECDRIVEN_HOSTED: process.env.SPECDRIVEN_HOSTED,
  GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-needs-root-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-needs-home-"));
  work = await mkdtemp(join(tmpdir(), "specdriven-needs-work-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  delete process.env.DEMO_MODE;
  delete process.env.SPECDRIVEN_HOSTED;
  const gitconfig = join(work, "gitconfig");
  await writeFile(
    gitconfig,
    "[user]\n\tname = Fixture\n\temail = fixture@example.com\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = master\n",
  );
  process.env.GIT_CONFIG_GLOBAL = gitconfig;
  // Marketplace plugins ship dist/: the loader in node mode, as the desktop app runs it.
  setBuildDisabled(true);
  setGitEngine("cli");
});

afterEach(async () => {
  stopWatching();
  await syncPlugins({ plugins: { enabled: [] } }, { sources: true, dataDir: null });
  await syncPlugins({});
  setBuildDisabled(false);
  setGitEngine(null);
  for (const dir of [root, home, work]) await rm(dir, { recursive: true, force: true });
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

// ---- fixtures ------------------------------------------------------------------

interface Fixture {
  manifest?: Record<string, unknown>;
  /** The body of the host half's `apply(ctx)`. */
  apply: string;
}

const provides = (word: string, manifest: Record<string, unknown> = {}): Fixture => ({
  manifest: { provides: { greeter: "1.0" }, permissions: ["network"], ...manifest },
  apply: `ctx.provide("greeter", { word: () => ${sourceLiteral(word)} });`,
});
const requires = (id: string, needs: Record<string, string>): Fixture => ({
  manifest: { requires: needs },
  apply: `const greeter = ctx.get("greeter");
    ctx.effect(() => ctx.need("routes").add("GET", ${sourceLiteral(`/api/${id}`)}, () =>
      Response.json({ word: greeter ? greeter.word() : null })));`,
});

/** A marketplace repository whose plugins are subdirectories shipping dist/. */
async function marketplace(plugins: Record<string, Fixture>): Promise<string> {
  const dir = join(work, "market");
  await mkdir(dir, { recursive: true });
  const fresh = !(await stat(join(dir, ".git")).catch(() => null));
  if (fresh) await $`git init -q -b main ${dir}`.quiet();
  const rows = [];
  for (const [id, { manifest = {}, apply }] of Object.entries(plugins)) {
    const folder = join(dir, "plugins", id);
    await mkdir(join(folder, "dist"), { recursive: true });
    await writeFile(
      join(folder, "package.json"),
      JSON.stringify({
        name: id,
        version: "1.0.0",
        type: "module",
        specdriven: { id, api: "1", displayName: `The ${id} plugin`, description: `${id}, described`, host: "./dist/host.js", ...manifest },
      }),
    );
    await writeFile(join(folder, "dist", "host.js"), `export default { name: ${sourceLiteral(id)}, apply(ctx) { ${apply} } };`);
    rows.push({
      name: id,
      source: `./plugins/${id}`,
      version: "1.0.0",
      ...(manifest.provides ? { provides: manifest.provides } : {}),
      ...(manifest.requires ? { requires: manifest.requires } : {}),
    });
  }
  await writeFile(join(dir, "marketplace.json"), JSON.stringify({ name: "Local", plugins: rows }, null, 2));
  await $`git -C ${dir} -c user.name=Fixture -c user.email=fixture@example.com -c commit.gpgsign=false add -A`.quiet();
  await $`git -C ${dir} -c user.name=Fixture -c user.email=fixture@example.com -c commit.gpgsign=false commit -q -m index`.quiet();
  await writeState({ plugins: { enabled: [], marketplaces: [{ name: "local", source: dir }] } } as never, root);
  await syncPlugins((await readState(root)) as Record<string, unknown>, {
    sources: true,
    dataDir: null,
    persist: (s) => writeState(s as never, root),
    readState: async () => (await readState(root)) as Record<string, unknown>,
  });
  return dir;
}

const api = (method: string, path: string, body?: unknown) =>
  handleApi(
    new Request(`http://localhost${path}`, {
      method,
      ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    }),
  );
const json = async (res: Response | null) => ({ status: res!.status, body: (await res!.json()) as Record<string, any> });
const install = async (name: string, step: "stage" | "confirm" | "cancel") =>
  json(await api("POST", "/api/plugins/install", { marketplace: "local", name, step }));
const profile = async () => ((await readState(root)) as { plugins: { enabled: string[] } }).plugins.enabled;
const row = (id: string) => pluginStates().find((p) => p.id === id);
const folders = async (dir: string) => (await readdir(dir).catch(() => [])).filter((n) => !n.startsWith(".")).sort();
const staged = () => folders(join(pluginsHome(), ".staging"));

// ---- the index -------------------------------------------------------------------

test("the index says what a plugin provides and requires, and a map that reads as none refuses it", () => {
  const index = parseMarketplaceIndex({
    name: "specdriven",
    plugins: [
      { name: "card", source: "./plugins/card", requires: { greeter: "1", ai: 1 } },
      { name: "greeter", source: "./plugins/greeter", provides: { greeter: "1.2" } },
      { name: "plain", source: "./plugins/plain", provides: {} },
    ],
  });
  expect(index.plugins[0]).toMatchObject({ requires: { greeter: "1", ai: "1" } });
  expect(index.plugins[1]).toMatchObject({ provides: { greeter: "1.2" } });
  expect(index.plugins[2]).toEqual({ name: "plain", source: "./plugins/plain", description: "" });
  expect(() =>
    parseMarketplaceIndex({ name: "x", plugins: [{ name: "card", source: "./plugins/card", requires: ["greeter"] }] }),
  ).toThrow('"card": "requires" must map a service to its version');
});

test("what is installed with a plugin is each provider the marketplace lists for a service nothing here provides", () => {
  const index = parseMarketplaceIndex({
    name: "specdriven",
    plugins: [
      { name: "card", source: "./plugins/card", requires: { greeter: "1", store: "1", nowhere: "1", ai: "1" } },
      { name: "greeter-next", source: "./plugins/greeter-next", provides: { greeter: "2" } },
      { name: "greeter", source: "./plugins/greeter", provides: { greeter: "1.2" }, requires: { words: "1" } },
      { name: "words", source: "./plugins/words", provides: { words: "1" } },
      { name: "store", source: "./plugins/store", provides: { store: "1" } },
    ],
  });
  const names = (provided: (service: string) => boolean) => {
    const found = providersToInstall(index.plugins[0]!.requires, "card", index, provided);
    return { providers: found.providers.map((p) => p.name), unprovided: found.unprovided };
  };
  // A provider's own needs come first; another major is no provider; the app's service needs none.
  expect(names((service) => service === "ai")).toEqual({ providers: ["words", "greeter", "store"], unprovided: ["nowhere"] });
  // What an installed plugin provides is not fetched again.
  expect(names((service) => service !== "nowhere")).toEqual({ providers: [], unprovided: ["nowhere"] });
  expect(providersToInstall(undefined, "card", index, () => false)).toEqual({ providers: [], unprovided: [] });
});

// ---- installing -------------------------------------------------------------------

test("installing a plugin stages the plugin that provides what it needs, and one consent installs both", async () => {
  // The provider starts off by its own manifest: the plugin that needs it brings it on.
  await marketplace({ card: requires("card", { greeter: "1" }), greeter: provides("hello", { defaultEnabled: false }) });

  const stage = await install("card", "stage");
  expect(stage.status).toBe(200);
  expect(stage.body.preview).toMatchObject({ id: "card", requires: { greeter: "1" } });
  expect(stage.body.preview.providers).toHaveLength(1);
  expect(stage.body.preview.providers[0]).toMatchObject({
    id: "greeter",
    name: "greeter",
    displayName: "The greeter plugin",
    version: "1.0.0",
    permissions: ["network"],
    provides: { greeter: "1.0" },
  });
  expect(stage.body.preview.unprovided).toBeUndefined();
  // Both wait in staging; nothing is installed and nothing runs.
  expect(await staged()).toEqual(["card", "greeter"]);
  expect(await folders(pluginsHome())).toEqual([]);

  // Cancel throws both away.
  expect((await install("card", "cancel")).status).toBe(200);
  expect(await staged()).toEqual([]);

  // The confirmation, staging afresh on its own, installs the provider first and switches it on too.
  const done = await install("card", "confirm");
  expect(done.status).toBe(200);
  expect(done.body).toMatchObject({ id: "card", providers: ["greeter"] });
  expect(done.body.plugin).toMatchObject({ id: "card", enabled: true, active: true });
  expect(await folders(pluginsHome())).toEqual(["card", "greeter"]);
  expect(await staged()).toEqual([]);
  expect(await profile()).toEqual(["specs", "greeter", "card"]);
  expect(row("greeter")).toMatchObject({ enabled: true, active: true, install: { marketplace: "local", name: "greeter" } });
  expect(await (await api("GET", "/api/card"))!.json()).toEqual({ word: "hello" });
});

test("a provider that is installed already is not fetched again", async () => {
  await marketplace({ card: requires("card", { greeter: "1" }), greeter: provides("hello") });
  expect((await install("greeter", "confirm")).status).toBe(200);
  const stage = await install("card", "stage");
  expect(stage.body.preview.providers).toBeUndefined();
  expect(await staged()).toEqual(["card"]);
  const done = await install("card", "confirm");
  expect(done.body.providers).toBeUndefined();
  expect(done.body.plugin).toMatchObject({ active: true });
  expect(await (await api("GET", "/api/card"))!.json()).toEqual({ word: "hello" });
});

test("a service nothing provides is said before the install, and the plugin installs and waits", async () => {
  await marketplace({ card: requires("card", { greeter: "1" }) });
  const stage = await install("card", "stage");
  expect(stage.body.preview.unprovided).toEqual(["greeter"]);
  expect(stage.body.preview.providers).toBeUndefined();
  const done = await install("card", "confirm");
  expect(done.body.plugin).toMatchObject({
    enabled: true,
    active: false,
    waitingFor: "Waiting for the greeter service — install a plugin that provides it",
  });
  expect(matchApi("GET", "/api/card")).toBeNull();
});

test("a plugin written for a later contract of the app's AI service is refused before it is installed", async () => {
  await marketplace({ ahead: requires("ahead", { ai: "2" }), fine: requires("fine", { ai: "1" }) });
  const stage = await install("ahead", "stage");
  expect(stage.status).toBe(400);
  expect(stage.body.error).toBe("Needs the ai service 2; this app provides 1 — update the app");
  expect(await staged()).toEqual([]);
  expect((await install("ahead", "confirm")).status).toBe(400);
  expect(await folders(pluginsHome())).toEqual([]);
  // The contract this app speaks installs with nothing else to bring.
  const fine = await install("fine", "stage");
  expect(fine.body.preview).toMatchObject({ requires: { ai: "1" } });
  expect(fine.body.preview.providers).toBeUndefined();
  expect(fine.body.preview.unprovided).toBeUndefined();
});

test("a provider that cannot be fetched refuses the install, and leaves nothing staged", async () => {
  const dir = await marketplace({ card: requires("card", { greeter: "1" }), greeter: provides("hello") });
  // The index still lists the provider; its folder is gone from the marketplace.
  await rm(join(dir, "plugins", "greeter"), { recursive: true, force: true });
  await $`git -C ${dir} -c user.name=Fixture -c user.email=fixture@example.com -c commit.gpgsign=false commit -q -am gone`.quiet();
  await api("GET", "/api/plugins/marketplaces?refresh=1");
  const stage = await install("card", "stage");
  expect(stage.status).toBe(400);
  expect(stage.body.error).toMatch(/^greeter, which it needs: /);
  expect(await staged()).toEqual([]);
});

// ---- the consent -------------------------------------------------------------------

test("the consent names the plugin installed with it and what it declares, and a service nothing provides", () => {
  const preview = {
    id: "card",
    displayName: "Cards",
    description: "Cards on a tab.",
    version: "1.0.0",
    permissions: [],
    requires: { greeter: "1", nowhere: "1" },
    providers: [
      { id: "greeter", displayName: "Greeter", description: "", version: "1.2.0", permissions: ["network"], provides: { greeter: "1.2" } },
    ],
    unprovided: ["nowhere"],
  };
  const body = consentBody(preview, "local");
  expect(body).toContain(
    "It needs the greeter service, which Greeter v1.2.0 provides: Greeter is installed with it. Permissions Greeter declares: network.",
  );
  expect(body).toContain(
    "It needs the nowhere service, which nothing installed and nothing in local provides. Installed, it waits until a plugin that provides the service is installed and on.",
  );
  // A plugin that requires nothing reads as before.
  const plain = consentBody({ id: "plain", displayName: "Plain", description: "Plain.", version: "1.0.0", permissions: [] }, "local");
  expect(plain).not.toContain("It needs");
});
