// The ⋯ menus a plugin adds to (specs/app/plugins.feature.md "A plugin adds
// an action to a folder's ⋯ menu"), in the page itself: the real App, mounted
// in happy-dom over the real API and a folder kept on this computer, with a
// fixture plugin whose items stand in a feature's menu and in a folder's and
// open a dialog of its own — as the Confluence plugin's "Publish to
// Confluence…" does — and are gone once the plugin is. The registry alone is
// tested in folderActions.test.ts.

import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLFormElement",
  "Element",
  "Node",
  "Text",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
  "PopStateEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    let value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
    if (typeof value === "function" && /^[a-z]/.test(key)) value = (value as Function).bind(w);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 0));
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  saved.clear();
  await happyWindow?.happyDOM.close();
});

import React, { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/frontend/App";
import { client } from "../src/plugins/client/loader";
import type { Context, Plugin } from "../src/plugins/kernel";
import { syncPlugins } from "../src/plugins/host/loader";
import { handleApi, reloader } from "../src/server/api";
import { createFeature } from "../src/server/features";
import { writeState } from "../src/server/state";

const LABEL = "Send elsewhere…";
const realFetch = globalThis.fetch;

/** What the fixture's dialog shows: the feature's file, or the folder's features. */
const shown = {
  text: null as string | null,
  listeners: new Set<() => void>(),
  set(text: string | null) {
    shown.text = text;
    for (const listener of shown.listeners) listener();
  },
};

function FixtureDialog() {
  const text = useSyncExternalStore(
    (listener) => {
      shown.listeners.add(listener);
      return () => shown.listeners.delete(listener);
    },
    () => shown.text,
  );
  return text === null ? null : <div className="fixture-dialog">{text}</div>;
}

const fixture: Plugin<Context> = {
  name: "fixture-menus",
  inject: ["featureActions", "folderActions", "featureDialogs"],
  apply(c) {
    const feature = c.need("featureActions");
    const folder = c.need("folderActions");
    const dialogs = c.need("featureDialogs");
    c.effect(() => feature.add({ id: "fixture", label: LABEL, order: 10, run: ({ file }) => shown.set(`feature ${file}`) }));
    c.effect(() =>
      folder.add({
        id: "fixture",
        label: LABEL,
        order: 10,
        run: ({ label, features }) => shown.set(`folder ${label}: ${features.map((f) => f.name).join(", ")}`),
      }),
    );
    c.effect(() => dialogs.add({ id: "fixture", order: 10, Component: FixtureDialog }));
  },
};

let dispose: (() => Promise<void>) | null = null;
let root: string;
let home: string;
let reactRoot: Root | undefined;
let host: HTMLElement | undefined;
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-plugin-menus-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-plugin-menus-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  const data = join(root, "data");
  await createFeature(data, "billing/Invoices", "# Invoices\n\n## Send @v1 [proposed]\n\n- **Given** an order\n");
  await createFeature(data, "billing/tax/VAT", "# VAT\n\n## Rate @v1 [proposed]\n\n- **Given** a country\n");
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost/");
    return (await handleApi(new Request(url, init))) ?? new Response("Not found", { status: 404 });
  }) as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  await act(async () => {
    await dispose?.();
    reactRoot?.unmount();
  });
  dispose = null;
  shown.set(null);
  host?.remove();
  reactRoot = undefined;
  reloader.stop();
  await syncPlugins({});
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  for (const [name, value] of [
    ["SPECDRIVEN_ROOT", realRoot],
    ["SPECDRIVEN_HOME", realHome],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** The app on the Invoices feature. */
async function open() {
  await writeState({ dataRepo: "data", reloadFrequencySeconds: 0 }, root);
  happyWindow!.happyDOM.setURL("http://localhost/");
  host = document.createElement("div");
  document.body.appendChild(host);
  reactRoot = createRoot(host);
  await act(async () => reactRoot!.render(<App />));
  const row = () => host!.querySelector<HTMLElement>('[data-file$="nvoices.feature.md"]');
  await until(() => row() !== null, "the feature in the tree");
  await act(async () => (row()!.querySelector<HTMLElement>("button, a") ?? row()!).click());
  await until(() => labelled("More actions").length > 0, "the feature's page");
}

async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (done()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  throw new Error(`gave up waiting for ${what}; the page shows: ${host?.textContent?.slice(0, 400)}`);
}

const labelled = (label: string) => [...host!.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)];
const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const item = (label: string) => items().find((i) => i.textContent?.includes(label)) ?? null;
const dialog = () => document.querySelector<HTMLElement>(".fixture-dialog");

const menu = async (label: string) => {
  await act(async () => labelled(label).at(-1)!.click());
  await until(() => items().length > 0, `the menu "${label}"`);
};

/** The folder's ⋯ menu, by its button's label. */
const folderMenu = () =>
  menu((labelled("Menu for folder billing")[0] ?? labelled("Menu for folder specs/billing")[0]!).getAttribute("aria-label")!);

test("a plugin's items in a feature's menu and a folder's open its dialog, the folder's with every feature under it", async () => {
  const scope = client.plugin(fixture);
  await scope.ready;
  dispose = () => scope.dispose();
  await open();
  await menu("More actions");
  await act(async () => item(LABEL)!.click());
  await until(() => dialog() !== null, "the feature's dialog");
  expect(dialog()!.textContent).toMatch(/^feature .*nvoices\.feature\.md$/);
  await act(async () => shown.set(null));

  await folderMenu();
  await act(async () => item(LABEL)!.click());
  await until(() => dialog() !== null, "the folder's dialog");
  expect(dialog()!.textContent).toStartWith("folder ");
  expect(dialog()!.textContent).toContain("Invoices");
  // A subfolder's feature too.
  expect(dialog()!.textContent).toContain("VAT");
});

test("with no such plugin, neither menu has the item", async () => {
  await open();
  await menu("More actions");
  expect(item("Delete")).not.toBeNull();
  expect(item(LABEL)).toBeNull();
  expect(item("Confluence")).toBeNull();
  await act(async () => labelled("More actions").at(-1)!.click());
  await folderMenu();
  expect(item("Delete")).not.toBeNull();
  expect(item(LABEL)).toBeNull();
  expect(item("Confluence")).toBeNull();
});
