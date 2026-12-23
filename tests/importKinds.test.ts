// The kinds of source the plugins read, as the page learns them
// (specs/app/plugins.feature.md "A plugin reads a kind of source for the
// import"): `GET /api/state` names each while a plugin's reader is registered.
// The import itself is the `import-specs` plugin's (SpecDriven/plugins).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importReaders } from "../src/plugins/host/loader";
import type { ImportReader } from "../src/plugins/host/services";
import { handleApi, reloader } from "../src/server/api";
import { writeState } from "../src/server/state";

const reader: ImportReader = {
  sites: async () => [],
  read: async ({ url }) => ({ url, title: "A source", text: "" }),
};
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;
let root: string;
let home: string;
let drops: (() => void)[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-import-kinds-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-import-kinds-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  await writeState({ reloadFrequencySeconds: 0 }, root);
});

afterEach(async () => {
  reloader.stop();
  for (const drop of drops.splice(0)) drop();
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  if (realRoot === undefined) delete process.env.SPECDRIVEN_ROOT;
  else process.env.SPECDRIVEN_ROOT = realRoot;
  if (realHome === undefined) delete process.env.SPECDRIVEN_HOME;
  else process.env.SPECDRIVEN_HOME = realHome;
});

describe("the state names the kinds of source the plugins read", () => {
  const kinds = async () =>
    ((await (await handleApi(new Request("http://localhost/api/state")))!.json()) as { importKinds: string[] }).importKinds;

  test("each kind while a plugin reads it, and no longer than that", async () => {
    expect(await kinds()).toEqual([]);
    const dropJira = importReaders.add("jira", reader);
    const dropWiki = importReaders.add("wiki", reader);
    drops = [dropJira, dropWiki];
    expect(await kinds()).toEqual(["jira", "wiki"]);
    dropJira();
    expect(await kinds()).toEqual(["wiki"]);
    dropWiki();
    expect(await kinds()).toEqual([]);
  });
});
