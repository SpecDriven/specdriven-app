// What a plugin provides and requires (src/plugins/requirements.ts, the
// host loader; specs/app/plugins.feature.md "A plugin says which services
// it needs", "Switching a plugin on brings what it requires", "Switching
// off a plugin others need asks first"): the rules on their own, then two
// fixture plugins in a temporary home — one providing a service, one
// requiring it — through the loader: the consumer waits and says what for,
// runs once its provider is on, waits again when the provider goes, and is
// refused where the service is provided at another major.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi, matchApi } from "../src/server/api";
import { pluginGate, pluginGateFor, pluginStates, rebuildPlugin, stopWatching, syncPlugins } from "../src/plugins/host/loader";
import { openWorkspace, resetWorkspaces, runInWorkspace } from "../src/server/workspace";
import { pluginsHome } from "../src/plugins/host/sources";
import { parsePackageManifest } from "../src/plugins/manifest";
import { appServices } from "../src/plugins/builtin/manifests";
import { withPluginAndProviders } from "../src/plugins/profile";
import { sourceLiteral } from "./helpers/sourceLiteral";
import {
  SERVICE_KEY_PATTERN,
  dependentsOf,
  dependentsSentence,
  majorOf,
  mountOrder,
  providersToEnable,
  readServiceMap,
  unmet,
  type ServiceParty,
} from "../src/plugins/requirements";

describe("the rules", () => {
  const provider: ServiceParty = { id: "greeter", displayName: "Greeter", provides: { hello: "1.2" }, installed: true };
  const consumer: ServiceParty = { id: "card", displayName: "Cards", requires: { hello: "1" }, installed: true };

  test("a manifest's services are read as a map of service to version, and anything else is refused", () => {
    expect(readServiceMap(undefined, "requires")).toBeUndefined();
    expect(readServiceMap({}, "requires")).toBeUndefined();
    expect(readServiceMap({ ai: "1", importReaders: 2, hello: "1.4.2" }, "requires")).toEqual({
      ai: "1",
      importReaders: "2",
      hello: "1.4.2",
    });
    expect(() => readServiceMap(["ai"], "requires")).toThrow('"requires" must map a service to its version');
    expect(() => readServiceMap({ ai: "latest" }, "provides")).toThrow('"provides" must map a service to its version: {"ai":"latest"}');
    expect(() => readServiceMap({ "my service": "1" }, "provides")).toThrow(/must map a service/);
    expect(SERVICE_KEY_PATTERN.test("importReaders")).toBe(true);
    expect(SERVICE_KEY_PATTERN.test("Ai")).toBe(false);
    expect(majorOf("1.4.2")).toBe(1);
    expect(majorOf("12")).toBe(12);
  });

  test("a requirement is met by the app or by a running provider of the same major", () => {
    expect(unmet(undefined, {}, [])).toBeNull();
    expect(unmet({ ai: "1" }, { ai: "1.3" }, [])).toBeNull();
    expect(unmet({ hello: "1" }, {}, [{ ...provider, enabled: true, active: true }])).toBeNull();
  });

  test("a plugin that waits says which service and what would bring it", () => {
    expect(unmet({ hello: "1" }, {}, [])).toEqual({
      waiting: "Waiting for the hello service — install a plugin that provides it",
    });
    expect(unmet({ hello: "1" }, {}, [{ ...provider, enabled: false }])).toEqual({
      waiting: "Waiting for the hello service — switch on Greeter",
    });
    expect(unmet({ hello: "1" }, {}, [{ ...provider, enabled: true, active: false }])).toEqual({
      waiting: "Waiting for the hello service — Greeter is on but has not started",
    });
    // The first requirement not met is the one said.
    expect(unmet({ ai: "1", hello: "1", other: "1" }, { ai: "1" }, [])).toEqual({
      waiting: "Waiting for the hello service — install a plugin that provides it",
    });
  });

  test("a service at another major is refused, with who has to move", () => {
    expect(unmet({ ai: "2" }, { ai: "1" }, [])).toEqual({
      refused: "Needs the ai service 2; this app provides 1 — update the app",
    });
    expect(unmet({ ai: "1" }, { ai: "2" }, [])).toEqual({
      refused: "Needs the ai service 1; this app provides 2 — update the plugin",
    });
    expect(unmet({ hello: "2" }, {}, [{ ...provider, enabled: true, active: true }])).toEqual({
      refused: "Needs the hello service 2; Greeter provides 1.2",
    });
  });

  test("switching a plugin on names the providers to switch on with it, theirs too, providers first", () => {
    const base: ServiceParty = { id: "base", provides: { store: "1" }, installed: true };
    const greeter: ServiceParty = { ...provider, requires: { store: "1" } };
    const parties = [consumer, greeter, base];
    expect(providersToEnable("card", parties, {})).toEqual(["base", "greeter"]);
    // What the app provides needs no plugin; a provider already on is left alone.
    expect(providersToEnable("card", parties, { hello: "1" })).toEqual([]);
    expect(providersToEnable("card", [consumer, { ...greeter, enabled: true }, { ...base, enabled: true }], {})).toEqual([]);
    // Not installed, or at another major: nothing to switch on.
    expect(providersToEnable("card", [consumer, { ...provider, installed: false }], {})).toEqual([]);
    expect(providersToEnable("card", [consumer, { ...provider, provides: { hello: "2" } }], {})).toEqual([]);
    expect(providersToEnable("nobody", parties, {})).toEqual([]);

    expect(withPluginAndProviders(["specs", "tasks"], "card", parties, {})).toEqual([
      "specs",
      "tasks",
      "base",
      "greeter",
      "card",
    ]);
    expect(withPluginAndProviders(["tasks", "card"], "specs", parties, {})).toEqual(["specs", "tasks", "card"]);
  });

  test("the plugins that would wait without a provider are the ones on that no other provider serves", () => {
    const on = { ...consumer, enabled: true };
    expect(dependentsOf("greeter", [{ ...provider, enabled: true }, on], {})).toEqual([on]);
    expect(dependentsOf("greeter", [{ ...provider, enabled: true }, { ...consumer, enabled: false }], {})).toEqual([]);
    // Another provider that is on serves it; so does the app.
    const twin: ServiceParty = { id: "twin", provides: { hello: "1" }, enabled: true };
    expect(dependentsOf("greeter", [{ ...provider, enabled: true }, on, twin], {})).toEqual([]);
    expect(dependentsOf("greeter", [{ ...provider, enabled: true }, on], { hello: "1" })).toEqual([]);
    expect(dependentsOf("card", [{ ...provider, enabled: true }, on], {})).toEqual([]);

    expect(dependentsSentence("Greeter", [on])).toBe("Cards needs Greeter and will wait until it is back.");
    expect(dependentsSentence("Greeter", [on, { id: "notes" }, { id: "x", displayName: "Charts" }])).toBe(
      "Cards, notes and Charts need Greeter and will wait until it is back.",
    );
  });

  test("a provider mounts before what requires it, whatever the tab order says", () => {
    const manifests: Record<string, ServiceParty> = {
      card: consumer,
      greeter: { ...provider, requires: { store: "1" } },
      base: { id: "base", provides: { store: "1" } },
      // Two that require each other still both come out, once.
      a: { id: "a", provides: { x: "1" }, requires: { y: "1" } },
      b: { id: "b", provides: { y: "1" }, requires: { x: "1" } },
    };
    const of = (id: string) => manifests[id];
    expect(mountOrder(["specs", "card", "greeter", "tasks", "base"], of)).toEqual([
      "specs",
      "base",
      "greeter",
      "card",
      "tasks",
    ]);
    expect(mountOrder(["a", "b"], of).sort()).toEqual(["a", "b"]);
  });

  test("the app itself provides the AI service", () => {
    expect(appServices).toEqual({ ai: "1" });
  });
});

describe("the loader", () => {
  let home: string;
  const realHome = process.env.SPECDRIVEN_HOME;
  const opts = { sources: true, dataDir: null };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "specdriven-requires-home-"));
    process.env.SPECDRIVEN_HOME = home;
  });

  afterEach(async () => {
    stopWatching();
    await syncPlugins({ plugins: { enabled: [] } }, { sources: true, dataDir: null });
    await syncPlugins({});
    await rm(home, { recursive: true, force: true });
    if (realHome === undefined) delete process.env.SPECDRIVEN_HOME;
    else process.env.SPECDRIVEN_HOME = realHome;
  });

  /** A host-only plugin: its manifest's extras, and the body of its `apply(ctx)`. */
  async function plugin(id: string, manifest: Record<string, unknown>, apply: string): Promise<void> {
    const dir = join(pluginsHome(), id);
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: id,
        version: "0.1.0",
        type: "module",
        specdriven: { id, api: "1", displayName: `The ${id} plugin`, description: "", src: { host: "./src/host.ts" }, ...manifest },
      }),
    );
    await writeFile(join(dir, "src", "host.ts"), `export default { name: ${sourceLiteral(id)}, apply(ctx: any) { ${apply} } };`);
  }

  const provider = (id: string, version: string, word = "hello") =>
    plugin(id, { provides: { greeter: version } }, `ctx.provide("greeter", { word: () => ${sourceLiteral(word)} });`);
  const consumer = (id: string, requires: Record<string, string>) =>
    plugin(
      id,
      { requires },
      `const greeter = ctx.get("greeter");
       ctx.effect(() => ctx.need("routes").add("GET", ${sourceLiteral(`/api/${id}`)}, () =>
         Response.json({ word: greeter ? greeter.word() : null, ai: typeof ctx.need("ai").use })));`,
    );

  const row = (id: string) => pluginStates().find((p) => p.id === id);
  const answer = async (path: string) => (await handleApi(new Request(`http://localhost${path}`)))!.json();
  const profile = (...enabled: string[]) => ({ plugins: { enabled, seen: ["card", "greeter", "greeter2"] } });
  const until = async (check: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 200 && !(await check()); i++) await new Promise((r) => setTimeout(r, 10));
  };

  test("a plugin waits for the service it requires and says which, then runs once its provider is on", async () => {
    await consumer("card", { greeter: "1" });
    // Nothing installed provides the service.
    await syncPlugins(profile("card"), opts);
    expect(row("card")).toMatchObject({
      enabled: true,
      active: false,
      requires: { greeter: "1" },
      waitingFor: "Waiting for the greeter service — install a plugin that provides it",
    });
    expect(row("card")!.error).toBeUndefined();
    expect(matchApi("GET", "/api/card")).toBeNull();

    // Installed and off: the row names the plugin to switch on.
    await provider("greeter", "1.1");
    await syncPlugins(profile("card"), opts);
    expect(row("card")!.waitingFor).toBe("Waiting for the greeter service — switch on The greeter plugin");
    expect(row("greeter")).toMatchObject({ enabled: false, provides: { greeter: "1.1" } });
    expect(matchApi("GET", "/api/card")).toBeNull();

    // On, and listed after the plugin that needs it: mounted first all the same.
    await syncPlugins(profile("card", "greeter"), opts);
    expect(row("card")).toMatchObject({ enabled: true, active: true });
    expect(row("card")!.waitingFor).toBeUndefined();
    expect(await answer("/api/card")).toMatchObject({ word: "hello" });
  });

  test("a plugin goes back to waiting when its provider is switched off, and comes back with it", async () => {
    await provider("greeter", "1");
    await consumer("card", { greeter: "1" });
    await syncPlugins(profile("greeter", "card"), opts);
    expect(row("card")).toMatchObject({ active: true });

    await syncPlugins(profile("card"), opts);
    expect(row("card")).toMatchObject({
      enabled: true,
      active: false,
      waitingFor: "Waiting for the greeter service — switch on The greeter plugin",
    });
    expect(matchApi("GET", "/api/card")).toBeNull();

    await syncPlugins(profile("card", "greeter"), opts);
    await until(() => matchApi("GET", "/api/card") !== null);
    expect(row("card")).toMatchObject({ active: true });
    expect(await answer("/api/card")).toMatchObject({ word: "hello" });
  });

  test("a rebuilt provider takes the plugins that need it down and brings them back on the new build", async () => {
    await provider("greeter", "1");
    await consumer("card", { greeter: "1" });
    await syncPlugins(profile("greeter", "card"), opts);
    expect(await answer("/api/card")).toMatchObject({ word: "hello" });

    await provider("greeter", "1", "good day");
    await rebuildPlugin("greeter");
    await until(async () => matchApi("GET", "/api/card") !== null && (await answer("/api/card")).word === "good day");
    expect(await answer("/api/card")).toMatchObject({ word: "good day" });
    expect(row("card")).toMatchObject({ active: true });
  });

  test("a service provided at another major refuses the plugin, with the reason on its row", async () => {
    await provider("greeter2", "2");
    await consumer("card", { greeter: "1" });
    await syncPlugins(profile("greeter2", "card"), opts);
    expect(row("card")).toMatchObject({
      enabled: true,
      active: false,
      error: "Needs the greeter service 1; The greeter2 plugin provides 2",
    });
    expect(row("card")!.waitingFor).toBeUndefined();
    // The service is there, and the plugin still did not run against it.
    expect(matchApi("GET", "/api/card")).toBeNull();
    // Rebuilding it does not hang on a plugin that never applies.
    await rebuildPlugin("card");
    expect(matchApi("GET", "/api/card")).toBeNull();
  });

  test("a plugin that requires the app's AI service runs with no provider to switch on, and a later contract is refused", async () => {
    await consumer("card", { ai: "1" });
    await consumer("ahead", { ai: "2" });
    await syncPlugins({ plugins: { enabled: ["card", "ahead"], seen: ["card", "ahead"] } }, opts);
    expect(row("card")).toMatchObject({ active: true, requires: { ai: "1" } });
    expect(await answer("/api/card")).toMatchObject({ ai: "function" });
    expect(row("ahead")).toMatchObject({
      active: false,
      error: "Needs the ai service 2; this app provides 1 — update the app",
    });
    expect(matchApi("GET", "/api/ahead")).toBeNull();
  });

  test("with two folders open a plugin waits in the one whose list leaves its provider off", async () => {
    await provider("greeter", "1");
    await consumer("card", { greeter: "1" });
    const lists = { format: 2, seen: ["card", "greeter"], repos: { "/a": { enabled: ["greeter", "card"] }, "/b": { enabled: ["card"] } } };
    const both = { keys: ["/a", "/b"], dataDirs: [] };
    await syncPlugins({ dataRepo: "/a", plugins: lists }, { ...opts, open: both });
    await syncPlugins({ dataRepo: "/b", plugins: lists }, { ...opts, open: both });
    // Mounted once, for the folder that has both on.
    expect(matchApi("GET", "/api/card")).not.toBeNull();
    const a = openWorkspace("a", { dataRepo: "/a" });
    const b = openWorkspace("b", { dataRepo: "/b" });
    try {
      expect(runInWorkspace(a, () => row("card"))).toMatchObject({ enabled: true, active: true });
      expect(runInWorkspace(b, () => row("card"))).toMatchObject({
        enabled: true,
        active: false,
        waitingFor: "Waiting for the greeter service — switch on The greeter plugin",
      });
      // Its routes answer the window whose folder has the provider on, and not the other.
      expect(runInWorkspace(a, () => pluginGate())!("card")).toBe(true);
      expect(runInWorkspace(b, () => pluginGate())!("card")).toBe(false);
      expect(runInWorkspace(b, () => pluginGate())!("greeter")).toBe(false);
    } finally {
      resetWorkspaces();
    }
    expect(pluginGateFor("/nowhere")).toBeUndefined();
  });

  test("a package says what it provides and requires in its manifest, and a map that reads as none is refused", () => {
    const pkg = (specdriven: Record<string, unknown>) => ({
      name: "card",
      version: "1.0.0",
      specdriven: { api: "1", host: "./dist/host.js", ...specdriven },
    });
    expect(parsePackageManifest(pkg({ requires: { ai: "1" }, provides: { greeter: "1.2" } }), "0.1.0")).toMatchObject({
      requires: { ai: "1" },
      provides: { greeter: "1.2" },
    });
    const plain = parsePackageManifest(pkg({}), "0.1.0");
    expect(plain.requires).toBeUndefined();
    expect(plain.provides).toBeUndefined();
    expect(() => parsePackageManifest(pkg({ requires: "ai" }), "0.1.0")).toThrow('"requires" must map a service to its version');
    expect(() => parsePackageManifest(pkg({ provides: { greeter: "one" } }), "0.1.0")).toThrow(/"provides" must map a service/);
  });
});
