// The Import specs plugin's browser half (src/plugins/builtin/import-specs):
// "Import here…" in a folder's ⋯ menu and in the palette while a plugin reads
// Jira issues or Confluence pages, "Import from Aha! here…" while its switch
// is on, each opening its dialog on the folder it was asked from; none of it
// in the demo or the hosted app, and all of it gone with the plugin.

import { afterEach, expect, test } from "bun:test";
import plugin from "../src/plugins/builtin/import-specs/client";
import { importMode } from "../src/plugins/builtin/import-specs/ui/ImportDialogs";
import { importStore } from "../src/plugins/builtin/import-specs/ui/store";
import type { ShellCommand } from "../src/plugins/client/commands";
import type { FeatureDialog } from "../src/plugins/client/featureActions";
import { visibleFolderActions, type FolderAction, type FolderActionContext } from "../src/plugins/client/folderActions";
import type { SettingsSection } from "../src/plugins/client/settings";
import type { ShellApp } from "../src/plugins/client/shellWidgets";
import { Registry } from "../src/plugins/client/tabs";
import { Context, type Plugin } from "../src/plugins/kernel";

// A context of its own: the app's registries are shared by every test file,
// and one that mounts the whole app may leave its own copy of this plugin
// registered there under the same ids.
const folderActions = new Registry<FolderAction>((a) => a.order);
const commands = new Registry<ShellCommand>((c) => c.order);
const settingsSections = new Registry<SettingsSection>((s) => s.order);
const client = new Context();
client.provide("folderActions", folderActions);
client.provide("commands", commands);
client.provide("settings", settingsSections);
client.provide("featureDialogs", new Registry<FeatureDialog>((d) => d.order));

const folder = (over: Partial<FolderActionContext> = {}): FolderActionContext => ({
  path: "specs/billing",
  label: "Billing",
  features: [],
  demo: false,
  hosted: false,
  ...over,
});
const app = (selected: string | null): ShellApp => ({
  openSettings: () => {},
  expandSidebar: () => {},
  selectedFolder: () => selected,
});
const menu = (over: Partial<FolderActionContext> = {}) =>
  visibleFolderActions(folderActions.list(), folder(over)).map((a) => a.label);
const palette = () => commands.list().filter((c) => !c.when || c.when()).map((c) => c.label);
const command = (id: string) => commands.list().find((c) => c.id === id)!;
const action = (id: string) => folderActions.list().find((a) => a.id === id)!;
const asked = { confirm: async () => true, prompt: async () => null };

/** The state as `GET /api/state` answers it: the kinds plugins read, the plugin's own settings. */
const stateWith = (kinds: string[], ahaImport?: boolean) => ({
  importKinds: kinds,
  pluginSettings: ahaImport === undefined ? {} : { "import-specs": { ahaImport } },
});

let dispose: (() => Promise<void>) | null = null;
async function mount(settings: Record<string, unknown>, demo = false) {
  const scope = client.plugin(plugin as unknown as Plugin<Context>, { settings, demo });
  await scope.ready;
  dispose = () => scope.dispose();
}

afterEach(async () => {
  await dispose?.();
  dispose = null;
});

test("nothing is offered while no plugin reads a source and Aha! is off", async () => {
  await mount(stateWith([]));
  expect(menu()).toEqual([]);
  expect(palette()).toEqual([]);
});

test("Import here… is offered while a plugin reads Jira issues or Confluence pages, and opens on the folder", async () => {
  await mount(stateWith(["jira"]));
  expect(menu()).toEqual(["Import here…"]);
  expect(palette()).toEqual(["Import…"]);
  await action("import-specs").run(folder(), asked);
  expect(importStore.state().open).toEqual({ kind: "import", folder: "specs/billing" });
  importStore.close();

  // The palette's lands in the folder selected in the tree, or the top.
  command("import-specs").run(app("specs/claims"));
  expect(importStore.state().open).toEqual({ kind: "import", folder: "specs/claims" });
  importStore.close();
  command("import-specs").run(app(null));
  expect(importStore.state().open).toEqual({ kind: "import", folder: null });
});

test("a settings change is followed; Aha! switched on adds its item, the readers gone take Import away", async () => {
  await mount(stateWith(["wiki"]));
  expect(menu()).toEqual(["Import here…"]);
  client.emit("settings/changed", stateWith([], true));
  expect(menu()).toEqual(["Import from Aha! here…"]);
  expect(palette()).toEqual(["Import from Aha!…"]);
  await action("import-aha").run(folder(), asked);
  expect(importStore.state().open).toEqual({ kind: "aha", folder: "specs/billing" });
});

test("none of it in the demo or the hosted app", async () => {
  await mount(stateWith(["jira", "wiki"], true));
  expect(menu({ demo: true })).toEqual([]);
  expect(menu({ hosted: true })).toEqual([]);
  expect(settingsSections.list().find((s) => s.id === "import-specs")!.when!({ demo: false, hosted: true })).toBe(false);
  await dispose!();
  await mount(stateWith(["jira", "wiki"], true), true);
  expect(menu()).toEqual([]);
  expect(palette()).toEqual([]);
});

test("unmounted, its items, commands and section go, and what it knew is forgotten", async () => {
  await mount(stateWith(["jira"], true));
  importStore.open("import", "specs/billing");
  expect(settingsSections.list().map((s) => s.id)).toContain("import-specs");
  await dispose!();
  dispose = null;
  expect(folderActions.list()).toEqual([]);
  expect(commands.list()).toEqual([]);
  expect(settingsSections.list().map((s) => s.id)).not.toContain("import-specs");
  expect(importStore.state()).toMatchObject({ open: null, kinds: [], aha: false });
});

test("the palette offers them only while the Specs tab, which draws the dialogs, is on", async () => {
  const rows = (specs: boolean) => [{ id: "specs", enabled: specs, active: specs }, { id: "import-specs", enabled: true, active: true }];
  await mount({ ...stateWith(["jira"], true), plugins: rows(true) });
  expect(palette()).toEqual(["Import…", "Import from Aha!…"]);
  client.emit("settings/changed", { ...stateWith(["jira"], true), plugins: rows(false) });
  expect(palette()).toEqual([]);
});

test("the dialog's mode follows the kinds the plugins read", () => {
  expect(importMode(["jira", "wiki"])).toBe("both");
  expect(importMode(["jira"])).toBe("jira");
  expect(importMode(["wiki"])).toBe("wiki");
});
