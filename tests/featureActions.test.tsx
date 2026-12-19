// A plugin's feature-page extension points (specs/app/plugins.feature.md
// "A plugin adds an action to a feature's ⋯ menu"): mounted, a plugin's
// browser half puts items in a feature's ⋯ menu — offered as its `when`
// says — and a dialog beside the Specs tab's; unmounted, both go. Plus the
// stack of a plugin's open dialogs, which ESC closes. qTest, the first
// plugin to use them, is tested with its package (SpecDriven/plugins
// plugins/qtest); the token store's backend for a plugin's kind is in
// persistence/siteTokens.test.ts.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { client, syncClientPlugins } from "../src/plugins/client/loader";
// Built-in plugins another test file mounted stay mounted in this process
// (Import specs adds folder items, a feature dialog and commands); start
// from none, so the registries hold only this file's fixtures.
beforeAll(() => syncClientPlugins([]));

import {
  featureActions,
  featureDialogs,
  visibleFeatureActions,
  type FeatureActionContext,
} from "../src/plugins/client/featureActions";
import { closeTopAppDialog, useAppDialog, useAppDialogsOpen } from "../src/plugins/client/appDialogs";
import type { Context, Plugin } from "../src/plugins/kernel";
import { parseFeature } from "../src/server/parser";

const FEATURE = parseFeature("# Quote Policy\n\n## Basic Quote @v1 [proposed]\n\n- **Given** a customer\n");
const ctx = (over: Partial<FeatureActionContext> = {}): FeatureActionContext => ({
  file: "specs/quote-policy.feature.md",
  feature: FEATURE,
  demo: false,
  hosted: false,
  ...over,
});

const ran: string[] = [];
const Dialog = () => null;

/** A plugin with two ⋯ menu items — one not in the demo — and a dialog. */
const fixture: Plugin<Context> = {
  name: "fixture-actions",
  inject: ["featureActions", "featureDialogs"],
  apply(c) {
    const actions = c.need("featureActions");
    c.effect(() => actions.add({ id: "later", label: "Later…", order: 20, run: () => void ran.push("later") }));
    c.effect(() =>
      actions.add({
        id: "first",
        label: "First…",
        order: 10,
        when: (x) => !x.demo,
        run: ({ file }) => void ran.push(`first ${file}`),
      }),
    );
    c.effect(() => c.need("featureDialogs").add({ id: "fixture", order: 10, Component: Dialog }));
  },
};

let dispose: (() => Promise<void>) | null = null;
afterEach(async () => {
  await dispose?.();
  dispose = null;
  ran.length = 0;
});

describe("a plugin's feature actions", () => {
  test("come with the plugin, in order, offered as `when` says, and go with it", async () => {
    const scope = client.plugin(fixture);
    await scope.ready;
    dispose = () => scope.dispose();
    expect(featureActions.list().map((a) => a.label)).toEqual(["First…", "Later…"]);
    expect(visibleFeatureActions(featureActions.list(), ctx()).map((a) => a.id)).toEqual(["first", "later"]);
    expect(visibleFeatureActions(featureActions.list(), ctx({ demo: true })).map((a) => a.id)).toEqual(["later"]);
    expect(featureDialogs.list().map((d) => d.id)).toEqual(["fixture"]);
    await featureActions.list()[0]!.run(ctx(), { confirm: async () => true, prompt: async () => null });
    expect(ran).toEqual(["first specs/quote-policy.feature.md"]);

    await scope.dispose();
    dispose = null;
    expect(featureActions.list()).toEqual([]);
    expect(featureDialogs.list()).toEqual([]);
  });
});

describe("a plugin's open dialogs", () => {
  let page: Window | null = null;
  const globals = ["window", "document", "HTMLElement", "Node", "IS_REACT_ACT_ENVIRONMENT"] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  afterEach(async () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as unknown as Record<string, unknown>)[key];
    }
    saved.clear();
    await page?.happyDOM.close();
    page = null;
  });
  function withPage() {
    page = new Window({ url: "http://localhost/" });
    const w = page as unknown as Record<string, unknown>;
    for (const key of globals) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      const value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  }

  function Dialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    useAppDialog(open, onClose);
    return null;
  }
  function Probe({ seen }: { seen: boolean[] }) {
    seen.push(useAppDialogsOpen());
    return null;
  }

  test("say they are open while they show, and ESC closes the one opened last", async () => {
    withPage();
    const closed: string[] = [];
    const seen: boolean[] = [];
    const root = createRoot(document.createElement("div"));
    const render = (a: boolean, b: boolean) =>
      act(() =>
        root.render(
          <>
            <Dialog open={a} onClose={() => closed.push("a")} />
            <Dialog open={b} onClose={() => closed.push("b")} />
            <Probe seen={seen} />
          </>,
        ),
      );
    await render(false, false);
    expect(seen.at(-1)).toBe(false);
    expect(closeTopAppDialog()).toBe(false);
    await render(true, false);
    await render(true, true);
    expect(seen.at(-1)).toBe(true);
    expect(closeTopAppDialog()).toBe(true);
    expect(closed).toEqual(["b"]);
    await render(true, false);
    expect(closeTopAppDialog()).toBe(true);
    expect(closed).toEqual(["b", "a"]);
    await render(false, false);
    expect(seen.at(-1)).toBe(false);
    await act(() => root.unmount());
  });
});
