// The import's readers (specs/app/plugins.feature.md "A plugin reads a kind
// of source for the import", src/plugins/host/services.ts): a plugin's host
// half registers what reads one kind of source, the import asks for the
// kind, and — with several folders open — only a plugin that is on for the
// asking folder answers.

import { expect, test } from "bun:test";
import { asPlugin, createImportReaders, type ImportReader } from "../src/plugins/host/services";

const reader = (title: string): ImportReader => ({
  sites: async () => [{ base: "https://jira.acme.com" }],
  read: async (ref) => ({ url: ref.url, title, text: "" }),
});

test("a reader is found by its kind until it is taken away", () => {
  const readers = createImportReaders();
  expect(readers.get("jira")).toBeNull();
  expect(readers.kinds()).toEqual([]);
  const jira = reader("jira");
  const drop = readers.add("jira", jira);
  expect(readers.get("jira")).toBe(jira);
  expect(readers.get("linear")).toBeNull();
  expect(readers.kinds()).toEqual(["jira"]);
  drop();
  expect(readers.get("jira")).toBeNull();
  expect(readers.kinds()).toEqual([]);
});

test("a plugin's reader answers only where the plugin is on; the app's own always does", () => {
  const readers = createImportReaders();
  const plugin = reader("plugin");
  asPlugin("jira", () => readers.add("jira", plugin));
  const on = (id: string) => id === "jira";
  const off = () => false;
  expect(readers.get("jira", on)).toBe(plugin);
  expect(readers.kinds(on)).toEqual(["jira"]);
  expect(readers.get("jira", off)).toBeNull();
  expect(readers.kinds(off)).toEqual([]);
  // No gate: a caller with no window behind it reaches every mounted plugin.
  expect(readers.get("jira")).toBe(plugin);

  const core = reader("core");
  readers.add("wiki", core);
  expect(readers.get("wiki", off)).toBe(core);
  expect(readers.kinds(off)).toEqual(["wiki"]);
});

test("the first reader added for a kind is the one asked", () => {
  const readers = createImportReaders();
  const first = reader("first");
  const drop = readers.add("jira", first);
  const second = reader("second");
  readers.add("jira", second);
  expect(readers.get("jira")).toBe(first);
  expect(readers.kinds()).toEqual(["jira"]);
  drop();
  expect(readers.get("jira")).toBe(second);
});
