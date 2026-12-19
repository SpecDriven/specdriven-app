// The Specs tree's extension point (specs/app/plugins.feature.md "A plugin
// adds an action to a folder's ⋯ menu"): mounted, a plugin's browser half
// puts items in a folder's ⋯ menu — in order, offered as its `when` says —
// and unmounted they go. The menu in the page itself is tested in
// pluginMenus.test.tsx.

import { afterEach, beforeAll, expect, test } from "bun:test";
import { folderActions, visibleFolderActions, type FolderActionContext } from "../src/plugins/client/folderActions";
import { client, syncClientPlugins } from "../src/plugins/client/loader";
// Built-in plugins another test file mounted stay mounted in this process
// (Import specs adds folder items, a feature dialog and commands); start
// from none, so the registries hold only this file's fixtures.
beforeAll(() => syncClientPlugins([]));

import type { Context, Plugin } from "../src/plugins/kernel";

const ctx = (over: Partial<FolderActionContext> = {}): FolderActionContext => ({
  path: "specs/billing",
  label: "Billing",
  features: [{ file: "specs/billing/invoices.feature.md", name: "Invoices" }],
  demo: false,
  hosted: false,
  ...over,
});

const ran: string[] = [];

/** A plugin with two folder items, one of them not in the demo. */
const fixture: Plugin<Context> = {
  name: "fixture-folder-actions",
  inject: ["folderActions"],
  apply(c) {
    const actions = c.need("folderActions");
    c.effect(() => actions.add({ id: "later", label: "Later…", order: 20, run: () => void ran.push("later") }));
    c.effect(() =>
      actions.add({
        id: "first",
        label: "First…",
        order: 10,
        when: (x) => !x.demo,
        run: ({ path, features }) => void ran.push(`first ${path} ${features.length}`),
      }),
    );
  },
};

let dispose: (() => Promise<void>) | null = null;
afterEach(async () => {
  await dispose?.();
  dispose = null;
  ran.length = 0;
});

test("a plugin's folder actions come with it, in order, offered as `when` says, and go with it", async () => {
  const scope = client.plugin(fixture);
  await scope.ready;
  dispose = () => scope.dispose();
  expect(folderActions.list().map((a) => a.label)).toEqual(["First…", "Later…"]);
  expect(visibleFolderActions(folderActions.list(), ctx()).map((a) => a.id)).toEqual(["first", "later"]);
  expect(visibleFolderActions(folderActions.list(), ctx({ demo: true })).map((a) => a.id)).toEqual(["later"]);
  await folderActions.list()[0]!.run(ctx(), { confirm: async () => true, prompt: async () => null });
  expect(ran).toEqual(["first specs/billing 1"]);

  await scope.dispose();
  dispose = null;
  expect(folderActions.list()).toEqual([]);
});
