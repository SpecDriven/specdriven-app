// The plugins the hosted image carries (specs/app/plugins.feature.md "The
// hosted app loads the plugins its image carries", src/plugins/host/
// sources.ts imagePluginsHome): a hosted worker reads the one folder its
// image names and no other, serves their browser halves from where they lie,
// and runs none of their code.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { proxyToWorker } from "../src/gateway/proxy";
import { workerIsolation, WorkerPool } from "../src/gateway/workers";
import { stopWatching, syncPlugins, type PluginState } from "../src/plugins/host/loader";
import { pluginBuildHome, pluginsHome, repoPluginsDir } from "../src/plugins/host/sources";
import { handleApi, reloader } from "../src/server/api";
import { writeState } from "../src/server/state";

const NAMES = ["SPECDRIVEN_ROOT", "SPECDRIVEN_HOME", "SPECDRIVEN_HOSTED", "SPECDRIVEN_IMAGE_PLUGINS"] as const;
const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
let base: string;
let root: string;
let image: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "sdi-"));
  root = join(base, "root");
  image = join(base, "image");
  await mkdir(root);
  await mkdir(image);
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = join(base, "home");
  process.env.SPECDRIVEN_HOSTED = "1";
  process.env.SPECDRIVEN_IMAGE_PLUGINS = image;
});

afterEach(async () => {
  reloader.stop();
  stopWatching();
  await syncPlugins({ plugins: { enabled: [] } }, { sources: true, dataDir: null });
  await syncPlugins({});
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  await rm(base, { recursive: true, force: true });
});

/** A released plugin as its zip unpacks: dist/ and a manifest that names the sources left behind. */
async function plugin(parent: string, id: string, manifest: Record<string, unknown> = {}): Promise<string> {
  const dir = join(parent, id);
  await mkdir(join(dir, "dist"), { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: id,
      version: "1.2.3",
      type: "module",
      specdriven: {
        id,
        api: "1",
        displayName: id,
        client: "./dist/client.js",
        lazy: { pane: "./dist/pane.js" },
        src: { client: "./src/client.tsx", lazy: { pane: "./src/pane.tsx" } },
        defaultEnabled: true,
        autoEnable: true,
        ...manifest,
      },
    }),
  );
  await writeFile(join(dir, "dist", "client.js"), `export default { name: "${id}", apply() {} };`);
  await writeFile(join(dir, "dist", "pane.js"), `export const pane = "${id}";`);
  await writeFile(join(dir, "dist", "host.js"), `globalThis.__ranHosted = true; export default { name: "${id}", apply() {} };`);
  return dir;
}

const get = async (path: string) => (await handleApi(new Request(`http://localhost${path}`))) as Response;

async function rows(): Promise<PluginState[]> {
  return ((await (await get("/api/state")).json()) as { plugins: PluginState[] }).plugins;
}

test("a hosted worker serves the image's plugins from where they lie, and reads no other folder", async () => {
  const data = join(base, "data");
  await mkdir(data);
  await plugin(image, "drawing");
  await plugin(pluginsHome(), "mine");
  await plugin(repoPluginsDir(data), "theirs");
  const linked = await plugin(join(base, "elsewhere"), "linked");
  await writeState(
    { reloadFrequencySeconds: 0, dataRepo: data, plugins: { format: 2, sources: [{ path: linked }], repos: { [data]: { enabled: ["specs"] } } } } as never,
    root,
  );

  const all = await rows();
  const drawing = all.find((p) => p.id === "drawing")!;
  expect(drawing).toMatchObject({ source: "image", version: "1.2.3", installed: true, enabled: true, active: true });
  // Where the operator keeps it is nothing to the person.
  expect(drawing.dir).toBeUndefined();
  expect(all.filter((p) => !p.builtin).map((p) => p.id)).toEqual(["drawing"]);

  expect(await (await get(drawing.client!)).text()).toContain(`name: "drawing"`);
  expect(await (await get(drawing.lazy!.pane!)).text()).toContain(`pane = "drawing"`);
  // Not copied into the person's folder, which would be paid for once each.
  expect(await readdir(pluginBuildHome()).catch(() => [])).toEqual([]);

  // Switched off, it stays off.
  const off = await handleApi(
    new Request("http://localhost/api/state", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plugins: { enabled: ["specs"] } }),
    }),
  );
  expect(off!.status).toBe(200);
  expect((await rows()).find((p) => p.id === "drawing")).toMatchObject({ enabled: false, active: false });
});

test("a plugin with a server half is refused in the hosted app, and its code is not run", async () => {
  await plugin(image, "server", { host: "./dist/host.js" });
  await plugin(image, "source", { src: { client: "./src/client.tsx", host: "./src/host.ts" }, lazy: undefined });
  const all = await rows();
  for (const id of ["server", "source"]) {
    const row = all.find((p) => p.id === id)!;
    expect(row).toMatchObject({ active: false, error: "It has a server half, and the hosted app loads browser halves only" });
    expect(row.client).toBeUndefined();
  }
  expect((globalThis as Record<string, unknown>).__ranHosted).toBeUndefined();
});

test("the image's folder is a hosted worker's alone, and only as a full path", async () => {
  await plugin(image, "drawing");
  process.env.SPECDRIVEN_IMAGE_PLUGINS = "image";
  expect((await rows()).filter((p) => !p.builtin)).toEqual([]);
  process.env.SPECDRIVEN_IMAGE_PLUGINS = image;
  delete process.env.SPECDRIVEN_HOSTED;
  expect((await rows()).filter((p) => !p.builtin)).toEqual([]);
});

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** What a worker the gateway starts says of its plugins, and its answer for a part of the first one. */
async function throughGateway(own: { osUid?: () => number; path?: string } = {}) {
  const pool = new WorkerPool({
    dataDir: base,
    entry: join(import.meta.dir, "..", "src", "index.ts"),
    idleMs: 60_000,
    secrets: async () => ({ github: null }),
    baseEnv: { ...process.env, ...(own.path ? { PATH: own.path } : {}) },
    ...(own.osUid ? { osUid: own.osUid } : {}),
    stdio: "ignore",
  });
  try {
    const worker = await pool.workerFor(USER);
    const ask = (path: string) => proxyToWorker(new Request(`http://localhost${path}`), worker, { secure: false });
    const state = (await (await ask("/api/state")).json()) as { hosted: boolean; plugins: PluginState[] };
    expect(state.hosted).toBe(true);
    const found = state.plugins.filter((p) => !p.builtin);
    const part = found[0]?.lazy?.pane;
    return { found, pane: part ? await (await ask(part)).text() : null };
  } finally {
    await pool.stopAll();
  }
}

test("a worker the gateway starts has the image's plugins", async () => {
  await plugin(image, "drawing");
  const { found, pane } = await throughGateway();
  expect(found).toMatchObject([{ id: "drawing", enabled: true, active: true }]);
  expect(pane).toContain(`pane = "drawing"`);
});

// A worker with a uid of its own confines itself (src/gateway/sandbox.ts) to
// the system and the app's own folder, which is why the image's plugins
// have to be under that. Needs Linux, root and setpriv, as the hosted image has.
test.skipIf(!workerIsolation())("a confined worker reads the image's plugins under the app's folder", async () => {
  const inApp = await mkdtemp(join(import.meta.dir, "..", "image-plugins-"));
  try {
    await chmod(inApp, 0o755);
    await plugin(inApp, "drawing");
    process.env.SPECDRIVEN_IMAGE_PLUGINS = inApp;
    const { found, pane } = await throughGateway({ osUid: () => 200_001, path: "/usr/local/bin:/usr/bin:/bin" });
    expect(found).toMatchObject([{ id: "drawing", enabled: true, active: true }]);
    expect(pane).toContain(`pane = "drawing"`);
  } finally {
    await rm(inApp, { recursive: true, force: true });
  }
});
