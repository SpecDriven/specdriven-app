// A plugin that takes a tool's links as its own (specs/app/plugins.feature.md
// "A plugin takes a tool's links as its own"), in the page itself: the real
// App, mounted in happy-dom over the real API and a folder kept on this
// computer, with a fixture plugin that claims qTest as the qTest plugin does
// — its chip and its field, the link on the card, and the links shown among
// the tickets, to open or remove, once the plugin is gone. What the server
// refuses, and how a link is read and written, is in programLinks.test.ts.

import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/frontend/App";
import { resolveLinkDraft } from "../src/frontend/externallinks";
import { claimOnProgram, type FeatureLinkChipProps, type ScenarioLinkFieldProps } from "../src/plugins/client/linkPrograms";
import { client } from "../src/plugins/client/loader";
import type { Context, Plugin } from "../src/plugins/kernel";
import { syncPlugins } from "../src/plugins/host/loader";
import { handleApi, reloader } from "../src/server/api";
import { createFeature } from "../src/server/features";
import { writeState } from "../src/server/state";

const realFetch = globalThis.fetch;
const REFUSAL = "qTest links are test cases, not tickets.";
const testCase = (id: string) => ({ program: "qTest", ticket: id, url: `https://acme.qtestnet.com/p/12/portal/project#object=1&id=${id.slice(3)}` });
const line = (id: string) => `[qTest:${id}](${testCase(id).url})`;

/** The fixture's chip: a click links TC-7, or removes the link there is. */
function Chip({ file, link, saveLink }: FeatureLinkChipProps) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <button
      type="button"
      className="fixture-chip"
      title={file}
      onClick={async () => setFailed(await saveLink(link ? null : testCase("TC-7")))}
    >
      {failed ?? link?.ticket ?? "No test case"}
    </button>
  );
}

/** Its field: what is typed is its own, here one of three buttons' worth. */
function Field({ link, onLink, onProblem, error }: ScenarioLinkFieldProps) {
  const [text, setText] = useState(link?.ticket ?? "");
  const type = (next: string) => {
    setText(next);
    const whole = /^TC-\d+$/.test(next);
    onProblem(next && !whole ? `"${next}" is no test case` : null);
    onLink(whole ? testCase(next) : null);
  };
  return (
    <div className="fixture-field">
      <span className="typed">{text}</span>
      <button type="button" className="half" onClick={() => type("TC-")} />
      <button type="button" className="whole" onClick={() => type("TC-9")} />
      {error && <p className="error">{error}</p>}
    </div>
  );
}

const fixture: Plugin<Context> = {
  name: "fixture-links",
  inject: ["linkPrograms"],
  apply(c) {
    const programs = c.need("linkPrograms");
    c.effect(() =>
      programs.add({
        id: "fixture",
        program: "qTest",
        order: 10,
        refusal: REFUSAL,
        label: "Fixture test case",
        FeatureChip: Chip,
        ScenarioField: Field,
      }),
    );
  },
};

let dispose: (() => Promise<void>) | null = null;
let root: string;
let home: string;
let reactRoot: Root | undefined;
let host: HTMLElement | undefined;
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;
/** Every write the page sent, "PUT /api/…". */
let writes: string[] = [];

const FILE = "specs/quotes.feature.md";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-link-programs-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-link-programs-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  writes = [];
  await createFeature(
    join(root, "data"),
    "Quotes",
    `# Quotes\n\n## First @v1 [proposed]\n\n${line("TC-1")}\n\n- **Given** a customer\n\n## Second @v1 [proposed]\n\n- **Given** an order\n`,
  );
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost/");
    if (init?.method && init.method !== "GET") writes.push(`${init.method} ${decodeURIComponent(url.pathname)}`);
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

/** The app on the Quotes feature, with the qTest switch on. */
async function open() {
  const data = join(root, "data");
  await writeState(
    { dataRepo: data, reloadFrequencySeconds: 0, plugins: { format: 2, repos: { [data]: { enabled: ["specs", "qtest"] } } } },
    root,
  );
  happyWindow!.happyDOM.setURL("http://localhost/");
  host = document.createElement("div");
  document.body.appendChild(host);
  reactRoot = createRoot(host);
  await act(async () => reactRoot!.render(<App />));
  const row = () => host!.querySelector<HTMLElement>('[data-file$="uotes.feature.md"]');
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
const all = (selector: string) => [...host!.querySelectorAll<HTMLElement>(selector)];
const one = (selector: string) => all(selector)[0] ?? null;
const click = (el: HTMLElement | null) => act(async () => el!.click());
const file = () => readFile(join(root, "data", FILE), "utf8");
const fileNow = () => readFileSync(join(root, "data", FILE), "utf8");
const untilFile = async (text: string) => {
  let now = "";
  await until(() => now.includes(text) || (void file().then((t) => (now = t)), false), `"${text}" in the file`);
};
/** The links on the scenario cards. */
const cardLinks = () => all("a.ext-link").map((a) => a.textContent);
/** The links listed with a ✕ among the tickets: in the header's popover, or under a scenario's field. */
const ticketRows = () => all("[data-ticket-link]").map((a) => a.textContent);
const fields = () => all(".link-field .field-label").map((label) => label.textContent);

const plugIn = async () => {
  const scope = client.plugin(fixture);
  await scope.ready;
  dispose = () => scope.dispose();
};
const openEditor = async (name: string) => {
  const title = all(".scenario-title > a").find((a) => a.textContent?.includes(name))!;
  await act(async () => {
    title.closest("li, article, section")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  await until(() => one('[aria-label="Scenario name"]') !== null, "the editor");
};

test("the plugin's chip saves and removes the feature's link", async () => {
  await plugIn();
  await open();
  await until(() => one(".fixture-chip") !== null, "the plugin's chip");
  expect(all(".fixture-chip").map((c) => [c.title, c.textContent])).toEqual([[FILE, "No test case"]]);
  // The scenario's, once, on its card.
  expect(cardLinks()).toEqual(["qTest:TC-1"]);

  await click(one(".fixture-chip"));
  await until(() => one(".fixture-chip")!.textContent === "TC-7", "the saved link");
  expect(await file()).toStartWith(`# Quotes\n\n${line("TC-7")}\n\n## S1: First`);
  await click(one(".fixture-chip"));
  await until(() => one(".fixture-chip")!.textContent === "No test case", "the link gone");
  expect(await file()).not.toContain("TC-7");
  expect(await file()).toContain(line("TC-1"));
});

test("the plugin's field makes the scenario's link, and a half-filled one stops Publish with its reason", async () => {
  await plugIn();
  await open();
  await openEditor("Second");
  expect(fields()).toEqual(["Ticket link", "Fixture test case"]);

  await click(one(".fixture-field .half"));
  expect(one(".fixture-field .error")).toBeNull();
  const before = writes.length;
  await click(labelled("Status: proposed")[0]!);
  const publish = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent?.includes("Publish"));
  await until(() => publish() !== undefined, "the status menu");
  await click(publish()!);
  await until(() => one(".fixture-field .error") !== null, "the field's reason");
  expect(one(".fixture-field .error")!.textContent).toBe('"TC-" is no test case');
  expect(writes.slice(before)).toEqual([]);

  // Filled in, the reason goes; leaving the scenario saves the link, and the
  // next one opens with a field of its own.
  await click(one(".fixture-field .whole"));
  expect(one(".fixture-field .error")).toBeNull();
  await click(labelled("Previous scenario")[0]!);
  await until(() => one(".fixture-field .typed")?.textContent === "TC-1", "the first scenario's field");
  await untilFile(line("TC-9"));
  expect(await file()).toContain(`## S2: Second @v1 [proposed]\n\n${line("TC-9")}\n`);
  expect(await file()).toContain(`## S1: First @v1 [proposed]\n\n${line("TC-1")}\n`);
});

test("a ticket can't go under the plugin's tool, and without the plugin its links are tickets like any other", async () => {
  expect(claimOnProgram("qTest")).toBeUndefined();
  await plugIn();
  expect(resolveLinkDraft({ program: "QTEST", ticket: "TC-1", url: testCase("TC-1").url })).toEqual({ link: null, error: REFUSAL });
  await open();
  await until(() => one(".fixture-chip") !== null, "the plugin's chip");
  await click(one(".fixture-chip"));
  await until(() => one(".fixture-chip")!.textContent === "TC-7", "the saved link");
  expect(host!.textContent).toContain("Link ticket");
  await openEditor("First");
  expect(ticketRows()).toEqual([]);
  await act(async () => {
    await dispose!();
    dispose = null;
  });
  expect(one(".fixture-field")).toBeNull();
  // Under the scenario's ticket field, to open or remove.
  expect(fields()).toEqual(["Ticket link"]);
  expect(ticketRows()).toEqual(["qTest:TC-1"]);
  await click(labelled("Remove qTest:TC-1")[0]!);
  expect(ticketRows()).toEqual([]);
  await click(labelled("Next scenario")[0]!);
  await until(() => !fileNow().includes("TC-1]"), "the scenario's link gone from the file");
  // The feature's stands on the ticket chip.
  expect(await file()).toContain(line("TC-7"));
});

test("without the plugin the feature's ticket chip shows and removes its link", async () => {
  await plugIn();
  await open();
  await until(() => one(".fixture-chip") !== null, "the plugin's chip");
  await click(one(".fixture-chip"));
  await until(() => one(".fixture-chip")!.textContent === "TC-7", "the saved link");
  await act(async () => {
    await dispose!();
    dispose = null;
  });
  expect(one(".fixture-chip")).toBeNull();
  expect(cardLinks()).toEqual(["qTest:TC-1"]);
  const chip = all("button").find((b) => b.textContent === "qTest:TC-7");
  await click(chip!);
  await until(() => ticketRows().length === 1, "the tickets");
  await click(labelled("Remove qTest:TC-7")[0]!);
  await until(() => !fileNow().includes("TC-7"), "the link gone from the file");
  expect(await file()).toContain(line("TC-1"));
});
