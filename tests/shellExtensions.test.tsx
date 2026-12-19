// The shell's places for a plugin with no tab (specs/app/plugins.feature.md
// "A plugin puts a widget in the sidebar", "A plugin adds a command", "A
// plugin puts text in front of the window title"): mounted, a plugin's
// browser half puts parts in the sidebar and the rail, commands among the
// shell's keys and the palette's, and text before the window title;
// unmounted, all of it goes. The Pomodoro, the first plugin to use them, is
// tested with its package (SpecDriven/plugins plugins/pomodoro).

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { client, syncClientPlugins } from "../src/plugins/client/loader";
// Built-in plugins another test file mounted stay mounted in this process
// (Import specs adds folder items, a feature dialog and commands); start
// from none, so the registries hold only this file's fixtures.
beforeAll(() => syncClientPlugins([]));

import { commandShortcuts, commands, type ShellCommand } from "../src/plugins/client/commands";
import { shellWidgets, widgetsWith, type ShellApp } from "../src/plugins/client/shellWidgets";
import { titlePrefixText, titlePrefixes, useTitlePrefix } from "../src/plugins/client/titlePrefix";
import type { Context, Plugin } from "../src/plugins/kernel";

/** A clock a test moves by hand, with the listeners a title prefix needs. */
function makeClock() {
  let text: string | null = null;
  const listeners = new Set<() => void>();
  return {
    read: () => text,
    set(next: string | null) {
      text = next;
      for (const l of listeners) l();
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

const clock = makeClock();
const ran: string[] = [];
let running = false;

/** A plugin with a header icon, a panel, a rail chip, two commands and a clock. */
const fixture: Plugin<Context> = {
  name: "fixture-shell",
  inject: ["shellWidgets", "commands", "titlePrefixes"],
  apply(c) {
    c.effect(() =>
      c.need("shellWidgets").add({
        id: "timer",
        order: 10,
        SidebarHeader: () => <button type="button">timer</button>,
        SidebarPanel: ({ app }) => (
          <button type="button" onClick={() => app.openSettings("timer")}>
            settings
          </button>
        ),
      }),
    );
    c.effect(() => c.need("shellWidgets").add({ id: "chip", order: 5, Rail: () => <i>chip</i> }));
    c.effect(() =>
      c.need("commands").add({
        id: "start",
        label: "Start",
        keys: "p",
        group: "Create",
        order: 10,
        when: () => !running,
        run: () => void ran.push("start"),
      }),
    );
    c.effect(() =>
      c.need("commands").add({
        id: "settings",
        label: "Settings…",
        keys: [],
        order: 20,
        run: (app) => app.openSettings("timer"),
      }),
    );
    c.effect(() => c.need("titlePrefixes").add({ id: "timer", order: 10, ...clock }));
  },
};

const app: ShellApp = {
  openSettings: (id) => void ran.push(`settings ${id ?? ""}`),
  expandSidebar: () => void ran.push("expand"),
  selectedFolder: () => null,
};

let dispose: (() => Promise<void>) | null = null;
async function mount(): Promise<void> {
  const scope = client.plugin(fixture);
  await scope.ready;
  dispose = () => scope.dispose();
}
afterEach(async () => {
  await dispose?.();
  dispose = null;
  ran.length = 0;
  running = false;
  clock.set(null);
});

test("a plugin's widgets come with it, each part in its place and order, and go with it", async () => {
  await mount();
  expect(shellWidgets.list().map((w) => w.id)).toEqual(["chip", "timer"]);
  expect(widgetsWith(shellWidgets.list(), "SidebarHeader").map((w) => w.id)).toEqual(["timer"]);
  expect(widgetsWith(shellWidgets.list(), "SidebarPanel").map((w) => w.id)).toEqual(["timer"]);
  expect(widgetsWith(shellWidgets.list(), "Rail").map((w) => w.id)).toEqual(["chip"]);
  await dispose!();
  dispose = null;
  expect(shellWidgets.list()).toEqual([]);
});

describe("a plugin's commands", () => {
  const gate = { keys: true, palette: true };
  const shortcuts = () =>
    commandShortcuts(commands.list(), { keys: () => gate.keys, palette: () => gate.palette }, app);
  afterEach(() => {
    gate.keys = true;
    gate.palette = true;
  });

  test("become the shell's shortcuts, a palette-only one kept out of the cheat sheet", async () => {
    await mount();
    const [start, settings] = shortcuts();
    expect(start).toMatchObject({ id: "start", keys: "p", label: "Start", group: "Create" });
    expect(start!.hidden).toBeUndefined();
    expect(settings).toMatchObject({ id: "settings", keys: [], group: "Actions", hidden: true });
    const key = {} as KeyboardEvent;
    start!.run(key);
    settings!.run(key);
    expect(ran).toEqual(["start", "settings timer"]);
  });

  test("follow the shell's gate and their own when", async () => {
    await mount();
    const start = () => shortcuts().find((s) => s.id === "start")!;
    expect([start().when!(), start().palette!()]).toEqual([true, true]);
    gate.keys = false;
    expect([start().when!(), start().palette!()]).toEqual([false, true]);
    gate.keys = true;
    running = true;
    expect([start().when!(), start().palette!()]).toEqual([false, false]);
  });

  test("go when the plugin goes", async () => {
    await mount();
    expect(commands.list().map((c: ShellCommand) => c.id)).toEqual(["start", "settings"]);
    await dispose!();
    dispose = null;
    expect(commands.list()).toEqual([]);
  });
});

describe("a plugin's text before the window title", () => {
  test("joins every prefix that has text, in order", () => {
    const p = (id: string, order: number, text: string | null) => ({
      id,
      order,
      read: () => text,
      subscribe: () => () => {},
    });
    expect(titlePrefixText([])).toBeNull();
    expect(titlePrefixText([p("a", 1, null), p("b", 2, "")])).toBeNull();
    expect(titlePrefixText([p("a", 1, "24:59 · Focus"), p("b", 2, null), p("c", 3, "3 due")])).toBe(
      "24:59 · Focus · 3 due",
    );
  });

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

  function Probe({ seen }: { seen: (string | null)[] }) {
    seen.push(useTitlePrefix());
    return null;
  }

  test("follows the prefix as it changes, and is gone with the plugin", async () => {
    withPage();
    const seen: (string | null)[] = [];
    const root = createRoot(document.createElement("div"));
    await act(() => root.render(<Probe seen={seen} />));
    expect(seen.at(-1)).toBeNull();
    await act(() => mount());
    await act(() => clock.set("24:59 · Focus"));
    expect(seen.at(-1)).toBe("24:59 · Focus");
    await act(() => clock.set("24:58 · Focus"));
    expect(seen.at(-1)).toBe("24:58 · Focus");
    await act(async () => {
      await dispose!();
      dispose = null;
    });
    expect(seen.at(-1)).toBeNull();
    expect(titlePrefixes.list()).toEqual([]);
    await act(() => root.unmount());
  });
});
