// specs/editor/spec-editor.feature.md "Unpublish a Spec": in a published
// scenario's editor pane the status chip's menu has Back to proposed while
// Settings allows deleting published specs, and not otherwise. Picking it moves the scenario back to [proposed] and leaves the
// pane on it, now with the proposed chip.
// specs/domain/specification-states.feature.md: the same menu marks the
// scenario implemented, once the person confirms they tested it, and takes
// the mark back off. A proposed scenario's menu has it beside Publish, and
// takes the scenario straight there.
//
// This mounts the real App in happy-dom, routes its fetches to the real API
// over a temporary data folder, and opens a published scenario by its link
// (the same harness as scenarioEditorDraft.test.tsx).
// over a temporary data folder, and opens a draft scenario by its link.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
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

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/frontend/App";
import { readFeature } from "../src/server/features";
import { handleApi, reloader } from "../src/server/api";
import { writeState } from "../src/server/state";

const FEATURE = "# Quotes\n\n## Renewal @v1 [published]\n\nGiven a quote for {amount}\n";
const PROPOSED = FEATURE.replace("[published]", "[proposed]");

let root: string;
let home: string;
let data: string;
let reactRoot: Root | undefined;
let host: HTMLElement | undefined;
const realFetch = globalThis.fetch;
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;

async function setUp(deletePublished: boolean, feature = FEATURE) {
  root = await mkdtemp(join(tmpdir(), "specdriven-unpublish-chip-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-unpublish-chip-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  data = join(root, "data");
  await Bun.write(join(data, "specs/quotes.feature.md"), feature);
  await writeState(
    { dataRepo: data, reloadFrequencySeconds: 0, ...(deletePublished ? { deletePublished } : {}) },
    root,
  );
  // The app's relative fetches go to the real API; anything it has no route
  // for answers 404, the way the server would.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost/");
    const res = await handleApi(new Request(url, init));
    return res ?? new Response("Not found", { status: 404 });
  }) as typeof fetch;
}

afterEach(async () => {
  await act(async () => reactRoot?.unmount());
  host?.remove();
  reactRoot = undefined;
  globalThis.fetch = realFetch;
  reloader.stop();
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

async function openLink(path: string) {
  happyWindow!.happyDOM.setURL(`http://localhost${path}`);
  host = document.createElement("div");
  document.body.appendChild(host);
  reactRoot = createRoot(host);
  await act(async () => reactRoot!.render(<App />));
}

/** Waits for the app's fetches and renders to settle on `done`. */
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (done()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  throw new Error(`gave up waiting for ${what}; the page shows: ${host?.textContent?.slice(0, 400)}`);
}

const chipButton = (status: string) =>
  host!.querySelector<HTMLButtonElement>(`button.status-chip[aria-label="Status: ${status}"]`);

const menuItem = (label: string) =>
  [...host!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes(label));
const dialogButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [role="alertdialog"] button')].find(
    (el) => el.textContent?.trim() === label,
  );

describe("the published status chip", () => {
  test("with the setting on, Back to proposed moves the scenario back", async () => {
    await setUp(true);
    await openLink("/features/quotes/scenarios/renewal");
    await until(() => chipButton("published") !== null, "the published status chip menu");

    await act(async () => chipButton("published")!.click());
    const item = [...host!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes("Back to proposed"),
    );
    expect(item).toBeDefined();
    await act(async () => item!.click());
    await until(() => chipButton("proposed") !== null, "the proposed status chip");

    expect(await readFeature(data, "specs/quotes.feature.md")).toContain(
      "## S1: Renewal @v1 [proposed]",
    );
  });

  test("with the setting off, it has no Back to proposed", async () => {
    await setUp(false);
    await openLink("/features/quotes/scenarios/renewal");
    await until(() => chipButton("published") !== null, "the published status chip menu");
    await act(async () => chipButton("published")!.click());
    expect(menuItem("Mark as implemented")).toBeDefined();
    expect(menuItem("Back to proposed")).toBeUndefined();
  });

  test("Mark as implemented asks whether it was tested, and Back to published takes it back", async () => {
    await setUp(false);
    const file = () => readFeature(data, "specs/quotes.feature.md");
    await openLink("/features/quotes/scenarios/renewal");
    await until(() => chipButton("published") !== null, "the published status chip menu");

    await act(async () => chipButton("published")!.click());
    await act(async () => menuItem("Mark as implemented")!.click());
    // Nothing changes on the click alone.
    await until(() => dialogButton("Mark as implemented") !== undefined, "the confirmation");
    expect(document.body.textContent).toContain("Have you tested the actual behavior");
    expect(await file()).toContain("## Renewal @v1 [published]");

    await act(async () => dialogButton("Mark as implemented")!.click());
    await until(() => chipButton("implemented") !== null, "the implemented status chip");
    expect(await file()).toContain("## S1: Renewal @v1 [implemented]\n\nGiven a quote for {amount}");
    // Still published content: the title is a heading, not a field.
    expect(host!.querySelector(".scenario-pane-heading")?.textContent).toBe("Renewal");
    expect(host!.querySelector(".scenario-pane-name")).toBeNull();

    await act(async () => chipButton("implemented")!.click());
    expect(menuItem("Mark as implemented")).toBeUndefined();
    await act(async () => menuItem("Back to published")!.click());
    await until(() => chipButton("published") !== null, "the published status chip again");
    expect(await file()).toContain("## S1: Renewal @v1 [published]");
  });

  test("a published card's menu marks the scenario implemented, and back", async () => {
    await setUp(false);
    const file = () => readFeature(data, "specs/quotes.feature.md");
    const openCardMenu = async () => {
      await act(async () =>
        host!.querySelector<HTMLButtonElement>('.scenario-card button[aria-label="Menu for Renewal"]')!.click(),
      );
    };
    await openLink("/features/quotes");
    await until(() => host!.querySelector(".scenario-card.published") !== null, "the published card");
    await openCardMenu();
    await act(async () => menuItem("Mark as implemented")!.click());
    await until(() => dialogButton("Mark as implemented") !== undefined, "the confirmation");
    await act(async () => dialogButton("Mark as implemented")!.click());
    await until(() => host!.querySelector(".scenario-card.implemented") !== null, "the implemented card");
    expect(await file()).toContain("## S1: Renewal @v1 [implemented]");

    await openCardMenu();
    await act(async () => menuItem("Back to published")!.click());
    await until(() => host!.querySelector(".scenario-card.published") !== null, "the published card again");
    expect(await file()).toContain("## S1: Renewal @v1 [published]");
  });

  test("cancelling the confirmation leaves the scenario published", async () => {
    await setUp(false);
    await openLink("/features/quotes/scenarios/renewal");
    await until(() => chipButton("published") !== null, "the published status chip menu");
    await act(async () => chipButton("published")!.click());
    await act(async () => menuItem("Mark as implemented")!.click());
    await until(() => dialogButton("Cancel") !== undefined, "the confirmation");
    await act(async () => dialogButton("Cancel")!.click());
    await until(() => dialogButton("Cancel") === undefined, "the confirmation to close");
    expect(chipButton("published")).not.toBeNull();
    expect(await readFeature(data, "specs/quotes.feature.md")).not.toContain("[implemented]");
  });
});

describe("the proposed status chip", () => {
  const file = () => readFeature(data, "specs/quotes.feature.md");
  const openChip = async () => {
    await setUp(false, PROPOSED);
    await openLink("/features/quotes/scenarios/renewal");
    await until(() => chipButton("proposed") !== null, "the proposed status chip menu");
    await act(async () => chipButton("proposed")!.click());
  };
  const confirmMark = async () => {
    await act(async () => menuItem("Mark as implemented")!.click());
    await until(() => dialogButton("Mark as implemented") !== undefined, "the confirmation");
  };

  test("a proposed scenario's status menu lists Mark as implemented beside Publish, and goes straight there", async () => {
    await openChip();
    const items = [...host!.querySelectorAll('.chip-menu [role="menuitem"]')].map((el) => el.textContent ?? "");
    expect(items).toHaveLength(2);
    expect(items[0]).toContain("Publish");
    expect(items[1]).toContain("Mark as implemented");

    // What is typed goes out with it, under the one entry.
    // In happy-dom React hears the prototype's setter followed by a keyup.
    const title = host!.querySelector<HTMLInputElement>("input.scenario-pane-name")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      title.focus();
      setValue.call(title, "Early renewal");
      title.dispatchEvent(new KeyboardEvent("keyup", { key: "l", bubbles: true }));
    });
    if (!menuItem("Mark as implemented")) await act(async () => chipButton("proposed")!.click());
    await confirmMark();
    expect(document.body.textContent).toContain('Have you tested the actual behavior of "Early renewal" v1');
    expect(await file()).not.toContain("[implemented]");

    await act(async () => dialogButton("Mark as implemented")!.click());
    await until(() => host!.querySelector(".scenario-card.implemented") !== null, "the implemented card");
    expect(await file()).toBe(
      "# Quotes\n\n## S1: Early renewal @v1 [implemented]\n\nGiven a quote for {amount}\n",
    );
  });

  test("cancelling the confirmation keeps the proposed scenario open", async () => {
    await openChip();
    await confirmMark();
    await act(async () => dialogButton("Cancel")!.click());
    await until(() => dialogButton("Cancel") === undefined, "the confirmation to close");
    expect(chipButton("proposed")).not.toBeNull();
    expect(await file()).toContain("[proposed]");
  });

  test("a proposed card's menu marks the scenario implemented", async () => {
    await setUp(false, PROPOSED);
    await openLink("/features/quotes");
    await until(() => host!.querySelector(".scenario-card") !== null, "the proposed card");
    await act(async () =>
      host!.querySelector<HTMLButtonElement>('.scenario-card button[aria-label="Menu for Renewal"]')!.click(),
    );
    expect(menuItem("Publish")).toBeDefined();
    await confirmMark();
    await act(async () => dialogButton("Mark as implemented")!.click());
    await until(() => host!.querySelector(".scenario-card.implemented") !== null, "the implemented card");
    expect(await file()).toContain("## S1: Renewal @v1 [implemented]\n\nGiven a quote for {amount}");
  });

  test("a merge conflict on the way there is resolved as implemented", async () => {
    await openChip();
    const real = globalThis.fetch;
    const puts: Record<string, unknown>[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "PUT") return real(input, init);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (body.save) return real(input, init);
      puts.push(body);
      return puts.length === 1
        ? Response.json({ status: "conflict", ours: PROPOSED, theirs: PROPOSED, message: "both changed" }, { status: 409 })
        : Response.json({ status: "published", message: "done" });
    }) as typeof fetch;
    await confirmMark();
    await act(async () => dialogButton("Mark as implemented")!.click());
    await until(() => dialogButton("Accept yours") !== undefined, "the conflict dialog");
    await act(async () => dialogButton("Accept yours")!.click());
    await until(() => puts.length === 2, "the resolution");
    expect(puts[1]).toMatchObject({
      resolveConflict: true,
      implemented: true,
      scenario: { name: "Renewal", version: 1 },
    });
  });
});
