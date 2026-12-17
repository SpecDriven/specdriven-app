// The Confluence plugin's browser half (specs/external-links/confluence-wiki
// .feature.md "Confluence is on while the plugin is on"): "Publish to
// Confluence…" in a feature's ⋯ menu and in a folder's, the dialogs they
// open, and Settings → Confluence — there while the plugin is on, never in
// the demo or the hosted app. The menus are checked in the real App, mounted
// in happy-dom over the real API and a folder kept on this computer.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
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
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "../src/frontend/App";
import type { ConfluencePublishResult } from "../src/frontend/confluencePublish";
import { setRepoReadOnly } from "../src/frontend/repoReadOnly";
import { builtinClientPlugins } from "../src/plugins/builtin/client";
import confluenceClient from "../src/plugins/builtin/confluence/client";
import { finishedMessage } from "../src/plugins/builtin/confluence/ui/ConfluenceDialogs";
import { fetchConfluencePause, saveConfluencePause } from "../src/plugins/builtin/confluence/ui/ConfluencePause";
import { ConfluenceSettings } from "../src/plugins/builtin/confluence/ui/ConfluenceSettings";
import { confluenceStore } from "../src/plugins/builtin/confluence/ui/store";
import { featureActions, featureDialogs, visibleFeatureActions } from "../src/plugins/client/featureActions";
import { folderActions, visibleFolderActions } from "../src/plugins/client/folderActions";
import { syncClientPlugins } from "../src/plugins/client/loader";
import { sectionsAfter, settingsSections, visibleSettingsSections } from "../src/plugins/client/settings";
import { syncPlugins } from "../src/plugins/host/loader";
import { handleApi, reloader } from "../src/server/api";
import { createFeature } from "../src/server/features";
import { parseFeature } from "../src/server/parser";
import { writeState } from "../src/server/state";

const ON = [{ id: "confluence", enabled: true }];
const LABEL = "Publish to Confluence…";
const realFetch = globalThis.fetch;

afterEach(async () => {
  globalThis.fetch = realFetch;
  confluenceStore.close();
  setRepoReadOnly(null);
  await syncClientPlugins([]);
});

describe("the plugin's browser half", () => {
  const feature = parseFeature("# Quote Policy\n");
  const where = (demo: boolean, hosted: boolean) => ({ demo, hosted });
  const offered = (demo: boolean, hosted: boolean) => [
    ...visibleFeatureActions(featureActions.list(), { file: "f", feature, ...where(demo, hosted) }),
    ...visibleFolderActions(folderActions.list(), { path: "specs/a", label: "A", features: [], ...where(demo, hosted) }),
    ...visibleSettingsSections(settingsSections.list(), where(demo, hosted)),
  ].filter((item) => item.id === "confluence").length;

  test("the one the app loads is the plugin's, under the manifest's id", () => {
    const row = builtinClientPlugins.find((p) => p.manifest.id === "confluence")!;
    expect(row.plugin).toBe(confluenceClient);
    expect(confluenceClient.name).toBe(row.manifest.id);
    expect(row.manifest.legacyKey).toBe("confluenceEnabled");
    expect(row.manifest.defaultEnabled).toBe(false);
  });

  test("both menu items, the dialog, the section and its styles come with the plugin and go with it", async () => {
    const styles = () => document.querySelectorAll('style[data-plugin="confluence"]').length;
    expect([offered(false, false), styles()]).toEqual([0, 0]);
    await syncClientPlugins(ON, { demo: false });
    expect([offered(false, false), styles()]).toEqual([3, 1]);
    expect(featureActions.list().map((a) => a.label)).toEqual([LABEL]);
    expect(folderActions.list().map((a) => a.label)).toEqual([LABEL]);
    expect(featureDialogs.list().map((d) => d.id)).toEqual(["confluence"]);
    expect(settingsSections.list().find((s) => s.id === "confluence")?.title).toBe("Confluence");
    expect(sectionsAfter(settingsSections.list(), "qtest").map((s) => s.id)).toContain("confluence");
    confluenceStore.openFeature("f");
    await syncClientPlugins([]);
    expect([offered(false, false), styles(), featureDialogs.list().length]).toEqual([0, 0, 0]);
    expect(confluenceStore.state()).toBeNull();
  });

  test("none of it in the demo or the hosted app", async () => {
    await syncClientPlugins(ON, { demo: false });
    expect(offered(true, false)).toBe(0);
    expect(offered(false, true)).toBe(0);
  });
});

describe("a folder's dialog", () => {
  const folder = {
    path: "specs/billing",
    label: "Billing",
    features: [
      { file: "specs/billing/invoices.feature.md", name: "Invoices" },
      { file: "specs/billing/tax/vat.feature.md", name: "VAT" },
    ],
  };

  test("opens at once and fills in with the pages the server says the features link, in the tree's order", async () => {
    const linked = { file: folder.features[1]!.file, name: "VAT", linkedUrl: "https://wiki.acme.com/pages/9", parentUrl: "p" };
    let asked = "";
    globalThis.fetch = (async (url: string) => {
      asked = url;
      return Response.json({ features: [linked] });
    }) as unknown as typeof fetch;
    const done = confluenceStore.openFolder(folder);
    expect(confluenceStore.state()).toEqual({ kind: "folder", path: folder.path, label: "Billing", features: null });
    await done;
    expect(asked).toBe("/api/folders/specs%2Fbilling/confluence");
    expect(confluenceStore.state()).toMatchObject({ features: [folder.features[0], linked] });
  });

  test("without the server's answer every feature reads as a new page, and one closed meanwhile stays closed", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await confluenceStore.openFolder(folder);
    expect(confluenceStore.state()).toMatchObject({ features: folder.features });
    const late = confluenceStore.openFolder(folder);
    confluenceStore.close();
    await late;
    expect(confluenceStore.state()).toBeNull();
  });

  test("a finished run says how many pages were published and how many updated", () => {
    const page = (created: boolean) => ({ created }) as ConfluencePublishResult;
    expect(finishedMessage([page(true), page(true)])).toBe("Published 2 in Confluence");
    expect(finishedMessage([page(false)])).toBe("Updated 1 in Confluence");
    expect(finishedMessage([page(true), page(false), page(false)])).toBe("Published 1, updated 2 in Confluence");
  });
});

describe("Settings → Confluence", () => {
  const section = () =>
    renderToStaticMarkup(
      <ConfluenceSettings settings={{ dataDir: "/data" }} patchSettings={async () => true} demo={false} hosted={false} />,
    );

  test("holds the token form, says what a token is for, and the pause under it", () => {
    const markup = section();
    expect(markup).toContain("Confluence personal access tokens");
    expect(markup).toContain("reads pages into a new feature");
    expect(markup).toContain("Add a wiki");
    expect(markup.indexOf("Pause between calls (seconds)")).toBeGreaterThan(markup.indexOf("Add a wiki"));
    expect(markup).toContain('value="1.5"');
  });

  test("the pause is read from the plugin and saved to it, and what it refuses is said", async () => {
    let sent: { url: string; method: string; body: unknown }[] = [];
    const answer = (res: () => Response) => {
      sent = [];
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        sent.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return res();
      }) as unknown as typeof fetch;
    };
    answer(() => Response.json({ pauseSeconds: 0.5 }));
    expect(await fetchConfluencePause()).toBe(0.5);
    expect(sent).toEqual([{ url: "/api/confluence/pause", method: "GET", body: undefined }]);
    answer(() => Response.json({ error: "Not found" }, { status: 404 }));
    expect(await fetchConfluencePause()).toBe(1.5);
    answer(() => Response.json({ pauseSeconds: 3 }));
    expect(await saveConfluencePause(3)).toBe(3);
    expect(sent).toEqual([{ url: "/api/confluence/pause", method: "PUT", body: { pauseSeconds: 3 } }]);
    answer(() => Response.json({ error: "The pause is a number of seconds from 0 to 60" }, { status: 400 }));
    await expect(saveConfluencePause(61)).rejects.toThrow("The pause is a number of seconds from 0 to 60");
    answer(() => new Response("gone", { status: 502 }));
    await expect(saveConfluencePause(2)).rejects.toThrow("The pause was not saved");
  });
});

describe("the ⋯ menus in the page", () => {
  let root: string;
  let home: string;
  let reactRoot: Root | undefined;
  let host: HTMLElement | undefined;
  const realRoot = process.env.SPECDRIVEN_ROOT;
  const realHome = process.env.SPECDRIVEN_HOME;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "specdriven-confluence-page-"));
    home = await mkdtemp(join(tmpdir(), "specdriven-confluence-page-home-"));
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
    await act(async () => reactRoot?.unmount());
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

  /** The app on the Invoices feature, with Confluence on or off in a settings file from before the plugin. */
  async function open(confluenceEnabled: boolean) {
    await writeState({ dataRepo: "data", reloadFrequencySeconds: 0, ...(confluenceEnabled ? { confluenceEnabled } : {}) }, root);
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
  const dialog = () => document.querySelector<HTMLElement>(".confluence-dialog");

  const menu = async (label: string) => {
    await act(async () => labelled(label).at(-1)!.click());
    await until(() => items().length > 0, `the menu "${label}"`);
  };

  test("with Confluence on, a feature's menu and a folder's open its publish dialogs", async () => {
    await open(true);
    await menu("More actions");
    await act(async () => item(LABEL)!.click());
    await until(() => dialog() !== null, "the feature's dialog");
    expect(dialog()!.textContent).toContain("Publish to Confluence");
    await act(async () => confluenceStore.close());
    await until(() => dialog() === null, "the dialog to close");

    const folder = labelled("Menu for folder billing")[0] ?? labelled("Menu for folder specs/billing")[0]!;
    await menu(folder.getAttribute("aria-label")!);
    await act(async () => item(LABEL)!.click());
    await until(() => dialog()?.textContent?.includes("Invoices") ?? false, "the folder's dialog and its features");
    expect(dialog()!.textContent).toContain("VAT");
  });

  test("with Confluence off, neither menu mentions it", async () => {
    await open(false);
    await menu("More actions");
    expect(item("Delete")).not.toBeNull();
    expect(item("Confluence")).toBeNull();
    await act(async () => labelled("More actions").at(-1)!.click());
    const folder = labelled("Menu for folder billing")[0] ?? labelled("Menu for folder specs/billing")[0]!;
    await menu(folder.getAttribute("aria-label")!);
    expect(item("Delete")).not.toBeNull();
    expect(item("Confluence")).toBeNull();
  });
});
