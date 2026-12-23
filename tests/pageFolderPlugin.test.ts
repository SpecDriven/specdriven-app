// What the plugin SDK gives a plugin that shows one of the app's page folders
// (src/plugins/sdk/host.ts `pageFolderHost`): the routes its folder's
// descriptor calls for, the plugin's own ahead of them, all gone with it.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi, reloader } from "../src/server/api";
import { json } from "../src/server/http";
import { writeState } from "../src/server/state";
import { host } from "../src/plugins/host/loader";
import { pageFolderHost } from "../src/plugins/sdk/host";
import { ROADMAP_TAB } from "../src/plugins/builtin/roadmap/tab";
import { ROADMAP } from "../src/server/pageFolders";

const { SPECDRIVEN_ROOT, SPECDRIVEN_HOME } = process.env;
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-page-folder-"));
  await mkdir(join(root, "data"), { recursive: true });
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = join(root, "home");
  await writeState({ dataRepo: join(root, "data") }, root);
});
afterEach(async () => {
  reloader.stop();
  for (const [name, value] of Object.entries({ SPECDRIVEN_ROOT, SPECDRIVEN_HOME })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
});

const ask = (method: string, path: string) => handleApi(new Request(`http://localhost${path}`, { method }));

test("a page folder's plugin has the routes its folder calls for, and its own", async () => {
  const scope = host.plugin(
    pageFolderHost("roadmap", { routes: (add) => add("GET", "/api/roadmap/extra", () => json({ own: true })) }),
  );
  await scope.ready;
  try {
    expect(await (await ask("GET", "/api/roadmap"))!.json()).toEqual({ pages: [], folders: [] });
    // The roadmap is archived and holds no projects.
    expect((await ask("GET", "/api/roadmap-archive"))!.status).toBe(200);
    expect(await ask("POST", "/api/roadmap-folders/later/page")).toBeNull();
    // Its own route comes before the shared `/:file`.
    expect(await (await ask("GET", "/api/roadmap/extra"))!.json()).toEqual({ own: true });
  } finally {
    await scope.dispose();
  }
  expect(await ask("GET", "/api/roadmap")).toBeNull();
});

test("a folder the app does not have is refused, and nothing is written", async () => {
  const ctx = { need: () => { throw new Error("not reached"); } } as never;
  expect(() => pageFolderHost("ideas").apply(ctx, undefined as never)).toThrow('SpecDriven has no page folder named "ideas"');
  expect(await readdir(join(root, "data"))).toEqual([]);
});

test("the roadmap's tab says of its pages what the app's folder does", () => {
  expect([ROADMAP_TAB.folder, ROADMAP_TAB.ordered, ROADMAP_TAB.archivable]).toEqual([
    ROADMAP.folder,
    ROADMAP.ordered,
    ROADMAP.archivable,
  ]);
});
