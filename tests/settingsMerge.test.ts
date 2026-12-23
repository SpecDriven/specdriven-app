// A settings write as the changes its writer made (src/server/settingsMerge.ts,
// specs/ui/app-start.feature.md "settings saved at the same time are all
// kept"): what a writer changed since it read the settings goes onto the
// settings as they are now, and what it left alone stays as another writer
// stored it.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeChanges, sameSetting } from "../src/server/settingsMerge";
import { readState, statePath, updateState, writeState } from "../src/server/state";
import { readSettings, writeSettings } from "./helpers/settingsFile";

test("a changed key is set, a removed one goes, and an untouched one stays as it is now", () => {
  type Settings = Record<string, unknown>;
  const before: Settings = { theme: "dark", ahaLinks: true, logLevel: "info" };
  const after: Settings = { theme: "light", logLevel: "info", ghostty: true };
  const now: Settings = { theme: "dark", ahaLinks: true, logLevel: "debug", syncServerUrl: "wss://x" };
  expect(mergeChanges(now, before, after)).toEqual({
    theme: "light",
    logLevel: "debug",
    ghostty: true,
    syncServerUrl: "wss://x",
  });
  // Nothing given is changed.
  expect(now.theme).toBe("dark");
  expect(before.ahaLinks).toBe(true);
});

test("a section is merged key by key, and a list is one value", () => {
  type Settings = Record<string, unknown>;
  const before: Settings = { plugins: { format: 2, repos: { "/a": { enabled: ["specs"] } } }, recentFolders: ["/a"] };
  const after: Settings = { plugins: { format: 2, repos: { "/a": { enabled: ["specs", "tasks"] } } }, recentFolders: ["/a", "/c"] };
  const now: Settings = {
    plugins: { format: 2, seen: ["pal"], repos: { "/a": { enabled: ["specs"], checked: true }, "/b": { enabled: ["notebook"] } } },
    recentFolders: ["/a", "/b"],
  };
  expect(mergeChanges(now, before, after)).toEqual({
    plugins: {
      format: 2,
      seen: ["pal"],
      repos: { "/a": { enabled: ["specs", "tasks"], checked: true }, "/b": { enabled: ["notebook"] } },
    },
    recentFolders: ["/a", "/c"],
  });
  // A section the writer added, or one that is gone meanwhile, is taken whole.
  expect(mergeChanges<Settings>({}, {}, { pluginSettings: { acme: { a: 1 } } })).toEqual({ pluginSettings: { acme: { a: 1 } } });
  expect(mergeChanges<Settings>({}, { s: { a: 1 } }, { s: { a: 2 } })).toEqual({ s: { a: 2 } });
});

test("values are compared by what they hold, whatever the order of their keys", () => {
  expect(sameSetting({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
  expect(sameSetting({ a: 1, gone: undefined }, { a: 1 })).toBe(true);
  expect(sameSetting([1, 2], [2, 1])).toBe(false);
  expect(sameSetting({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  expect(sameSetting([], {})).toBe(false);
  expect(sameSetting(null, undefined)).toBe(false);
});

// ---- through the settings file -------------------------------------------------

let root: string;
const realHome = process.env.SPECDRIVEN_HOME;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-settings-merge-"));
  process.env.SPECDRIVEN_HOME = join(root, "home");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  if (realHome === undefined) delete process.env.SPECDRIVEN_HOME;
  else process.env.SPECDRIVEN_HOME = realHome;
});

const file = () => readSettings(statePath(root));

test("settings written back after another writer stored something keep both", async () => {
  await writeState({ dataRepo: "/a", ahaLinks: true }, root);
  const mine = await readState(root);
  const theirs = await readState(root);
  theirs.logLevel = "debug";
  delete theirs.ahaLinks;
  await writeState(theirs, root);

  mine.dataRepo = "/b";
  await writeState(mine, root);
  expect(await file()).toMatchObject({ dataRepo: "/b", logLevel: "debug" });
  expect("ahaLinks" in (await file())).toBe(false);

  // Written again, the same settings carry only what changed since.
  await updateState((state) => ({ ...state, logLevel: "warn" }), root);
  mine.ghostty = true;
  await writeState(mine, root);
  expect(await file()).toMatchObject({ dataRepo: "/b", logLevel: "warn", ghostty: true });
});

test("settings put together afresh are written whole, and so are read ones once the file is gone or broken", async () => {
  await writeState({ dataRepo: "/a", ahaLinks: true }, root);
  const read = await readState(root);
  await writeState({ dataRepo: "/b" }, root);
  expect("ahaLinks" in (await file())).toBe(false);

  // The file went meanwhile: everything the writer holds is written, not its one change.
  await rm(statePath(root));
  read.logLevel = "debug";
  await writeState(read, root);
  expect(await file()).toMatchObject({ dataRepo: "/a", ahaLinks: true, logLevel: "debug" });

  // The same for a file somebody left half edited.
  const again = await readState(root);
  await Bun.write(statePath(root), "dataRepo: [unclosed\n");
  again.logLevel = "info";
  await writeState(again, root);
  expect(await file()).toMatchObject({ dataRepo: "/a", ahaLinks: true, logLevel: "info" });
});

test("changes made in one step at the same time all land, and one that answers null writes nothing", async () => {
  await writeSettings(statePath(root), { dataRepo: "/a" });
  await Promise.all(
    ["one", "two", "three", "four"].map((name) =>
      updateState((state) => ({ ...state, signedCommitRepos: [...(state.signedCommitRepos ?? []), name] }), root),
    ),
  );
  expect(((await file()).signedCommitRepos as string[]).sort()).toEqual(["four", "one", "three", "two"]);

  const text = await Bun.file(statePath(root)).text();
  const seen = await updateState(() => null, root);
  expect(seen.dataRepo).toBe("/a");
  expect(await Bun.file(statePath(root)).text()).toBe(text);
});
