// What the Plugins page says and asks about services (src/frontend/
// PluginsPage.tsx; specs/app/plugins.feature.md "A plugin says which
// services it needs", "Switching off a plugin others need asks first"): a
// plugin that is on and waits shows the sentence the server gave, an error
// shows instead of it, and switching off a plugin another one needs asks
// first, naming who would wait.
//
// As tests/pluginsPageRollback.test.tsx does, only the handful of globals
// React needs are taken from happy-dom and given back after.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/plugins" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
});

afterAll(async () => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  saved.clear();
  await happyWindow?.happyDOM.close();
});

import { act } from "react";
import { createRoot } from "react-dom/client";
import { PluginsPage } from "../src/frontend/PluginsPage";
import type { ConfirmOptions } from "../src/frontend/ModalPrompts";
import type { PluginStatus } from "../src/plugins/client/loader";

afterEach(() => {
  document.body.innerHTML = "";
});

const plugin = (id: string, extra: Partial<PluginStatus> = {}): PluginStatus => ({
  id,
  enabled: true,
  active: true,
  displayName: id,
  version: "1.0.0",
  source: "home",
  installed: true,
  ...extra,
});

let asked: ConfirmOptions[] = [];
let switched: [string, boolean][] = [];

async function mount(plugins: PluginStatus[], answer = true) {
  asked = [];
  switched = [];
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () =>
    createRoot(container).render(
      <PluginsPage
        plugins={plugins}
        loadErrors={new Map()}
        hasIssuesRepo={false}
        demo={false}
        sources={[]}
        marketplaces={[]}
        error={null}
        setEnabled={async (id, on) => void switched.push([id, on])}
        move={async () => {}}
        patchSettings={async () => true}
        prompt={async () => null}
        confirm={async (opts) => {
          asked.push(opts);
          return answer;
        }}
        onChanged={async () => {}}
        onOpenSettings={() => {}}
        onClose={() => {}}
      />,
    ),
  );
  return container;
}
const rowOf = (container: Element, id: string) => container.querySelector(`.plugin-row[data-plugin="${id}"]`)!;

/** Flip a row's switch the way a click does. */
async function flip(container: Element, id: string, checked: boolean) {
  const input = rowOf(container, id).querySelector('input[role="switch"]')!;
  const key = Object.keys(input).find((k) => k.startsWith("__reactProps$"))!;
  await act(async () => {
    (input as unknown as Record<string, Record<string, (e: unknown) => void>>)[key]!.onChange!({ target: { checked } });
    await new Promise((r) => setTimeout(r, 0));
  });
}

test("a plugin that is on and waits says which service it waits for", async () => {
  const container = await mount([
    plugin("card", {
      active: false,
      requires: { greeter: "1" },
      waitingFor: "Waiting for the greeter service — switch on Greeter",
    }),
    plugin("greeter", { enabled: false, active: false, displayName: "Greeter", provides: { greeter: "1" } }),
    // Refused: the reason shows as the row's error, and no waiting line beside it.
    plugin("ahead", {
      active: false,
      requires: { ai: "2" },
      waitingFor: "Waiting for the ai service — install a plugin that provides it",
      error: "Needs the ai service 2; this app provides 1 — update the app",
    }),
  ]);
  const waiting = rowOf(container, "card").querySelector(".plugin-row-waiting")!;
  expect(waiting.textContent).toBe("Waiting for the greeter service — switch on Greeter");
  expect(waiting.getAttribute("role")).toBe("status");
  expect(rowOf(container, "card").querySelector(".plugin-row-error")).toBeNull();
  expect(rowOf(container, "greeter").querySelector(".plugin-row-waiting")).toBeNull();
  expect(rowOf(container, "ahead").querySelector(".plugin-row-waiting")).toBeNull();
  expect(rowOf(container, "ahead").querySelector(".plugin-row-error")!.textContent).toBe(
    "Needs the ai service 2; this app provides 1 — update the app",
  );
});

test("switching off a plugin another one needs asks first, and leaves it on when the answer is no", async () => {
  const rows = [
    plugin("greeter", { displayName: "Greeter", provides: { greeter: "1" } }),
    plugin("card", { displayName: "Cards", requires: { greeter: "1" } }),
    plugin("notes", { displayName: "Notes" }),
  ];
  let container = await mount(rows, false);
  await flip(container, "greeter", false);
  expect(asked).toEqual([
    {
      title: "Switch off Greeter?",
      body: "Cards needs Greeter and will wait until it is back.",
      confirmLabel: "Switch off",
    },
  ]);
  expect(switched).toEqual([]);

  document.body.innerHTML = "";
  container = await mount(rows, true);
  await flip(container, "greeter", false);
  expect(asked).toHaveLength(1);
  expect(switched).toEqual([["greeter", false]]);
});

test("a plugin nobody needs is switched off without a question, and so is one whose service the app provides", async () => {
  const container = await mount([
    plugin("greeter", { displayName: "Greeter", provides: { greeter: "1" } }),
    plugin("card", { displayName: "Cards", requires: { greeter: "1" }, enabled: false, active: false }),
    plugin("notes", { displayName: "Notes" }),
    // The app provides the AI service itself: a plugin naming it takes nothing away.
    plugin("spare", { displayName: "Spare", provides: { ai: "1" } }),
    plugin("asker", { displayName: "Asker", requires: { ai: "1" } }),
  ]);
  await flip(container, "notes", false);
  await flip(container, "greeter", false);
  await flip(container, "spare", false);
  await flip(container, "card", true);
  expect(asked).toEqual([]);
  expect(switched).toEqual([
    ["notes", false],
    ["greeter", false],
    ["spare", false],
    ["card", true],
  ]);
});
