// qTest's browser half as a feature page shows it
// (specs/external-links/qtest-test-cases.feature.md "Create qTest test cases
// from a feature", "One qTest token is kept on this device", "Publish the
// page and the test cases from one dialog"): the ⋯ menu item that asks first
// when the feature has no Confluence page, the dialogs it opens for the
// feature in the pane, the parent module they offer, the toast a run ends
// with, and the token form in Settings. Mounted in a borrowed DOM, with the
// app's fetch answered in the test.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { syncClientPlugins } from "../src/plugins/client/loader";
import { featureActions, type FeatureDialogProps } from "../src/plugins/client/featureActions";
import { parseFeature, type Feature } from "../src/server/parser";
import { toast } from "../src/frontend/Toasts";
import { QtestDialogs, qtestPublishedToast } from "../src/plugins/builtin/qtest/ui/QtestDialogs";
import { QtestSettings } from "../src/plugins/builtin/qtest/ui/QtestSettings";
import { qtestStore, useQtestStore } from "../src/plugins/builtin/qtest/ui/store";
import type { QtestPublishResult } from "../src/plugins/builtin/qtest/ui/QtestPublishDialog";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "FocusEvent",
  "KeyboardEvent",
  "MouseEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;
const realFetch = globalThis.fetch;

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  // The token routes, answered here: one site with a token.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/qtest/tokens")) return Response.json({ tokens: [SITE] });
    if (url.includes("/api/confluence/tokens")) return Response.json({ tokens: [] });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  await happyWindow?.happyDOM.close();
});

const SITE = { base: "http://127.0.0.1:3998", user: "1 project" };
const FILE = "specs/quote-policy.feature.md";
const PARENT = "http://127.0.0.1:3998/p/12/portal/project#tab=testdesign&object=0&id=1";
const feature = (extra = ""): Feature =>
  parseFeature(`# Quote Policy\n${extra}\n## Basic Quote @v1 [proposed]\n\n- **Given** a customer\n`);
const ctx = (f: Feature) => ({ file: FILE, feature: f, demo: false, hosted: false });

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  await syncClientPlugins([]);
  qtestStore.reset();
});

async function mount(el: React.ReactElement): Promise<HTMLElement> {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(el));
  // Let the token fetch answer.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return host;
}

const dialogProps = (f: Feature | null, file: string | null = FILE): FeatureDialogProps => ({
  file,
  feature: f,
  demo: false,
  hosted: false,
  applyFeature: () => {},
  confluencePublished: () => {},
  openObservability: () => {},
  confirm: async () => true,
});

describe("the ⋯ menu item", () => {
  test("a feature with no Confluence page asks first, and Cancel leaves the dialog closed", async () => {
    await syncClientPlugins([{ id: "qtest", enabled: true }], { demo: false });
    const item = featureActions.list().find((a) => a.id === "qtest")!;
    const asked: string[] = [];
    await item.run(ctx(feature()), {
      confirm: async (o) => (asked.push(o.title ?? ""), false),
      prompt: async () => null,
    });
    expect(asked).toEqual(["No Confluence page"]);
    expect(qtestStore.state().open).toBeNull();
    await item.run(ctx(feature()), { confirm: async () => true, prompt: async () => null });
    expect(qtestStore.state().open).toEqual({ kind: "qtest", file: FILE });
  });

  test("a feature with a Confluence page opens the dialog without asking", async () => {
    await syncClientPlugins([{ id: "qtest", enabled: true }], { demo: false });
    const item = featureActions.list().find((a) => a.id === "qtest")!;
    const linked = feature("\n[Confluence:99](https://wiki.acme.test/pages/viewpage.action?pageId=99)\n");
    let asked = false;
    await item.run(ctx(linked), { confirm: async () => (asked = true), prompt: async () => null });
    expect(asked).toBe(false);
    expect(qtestStore.state().open).toEqual({ kind: "qtest", file: FILE });
  });
});

describe("the dialogs", () => {
  test("show for the feature in the pane, offering the last parent module used on this device", async () => {
    qtestStore.applySettings({ pluginSettings: { qtest: { qtestParentUrl: PARENT } }, confluenceEnabled: true });
    qtestStore.openDialog("qtest", FILE);
    const page = await mount(<QtestDialogs {...dialogProps(feature())} />);
    const dialog = page.querySelector('[role="dialog"][aria-label="Publish qTest Test Cases"]');
    expect(dialog).not.toBeNull();
    expect((page.querySelector('input[aria-label="Parent module url"]') as HTMLInputElement).value).toBe(PARENT);
    // The site's token was read when it opened.
    expect(qtestStore.state().sites).toEqual([SITE]);
  });

  test("close when another feature is open in the pane", async () => {
    qtestStore.openDialog("wiki-qtest", FILE);
    const page = await mount(<QtestDialogs {...dialogProps(feature(), "specs/other.feature.md")} />);
    expect(page.querySelector('[role="dialog"]')).toBeNull();
    expect(qtestStore.state().open).toBeNull();
  });

  test("the Wiki & qTest dialog asks for the parent page and the parent module", async () => {
    qtestStore.openDialog("wiki-qtest", FILE);
    const page = await mount(<QtestDialogs {...dialogProps(feature())} />);
    expect(page.querySelector('input[aria-label="Parent page url"]')).not.toBeNull();
    expect(page.querySelector('input[aria-label="Parent module url"]')).not.toBeNull();
  });
});

describe("a run's toast", () => {
  test("says what was created, updated, deleted and linked, and offers Open module", () => {
    const said: { kind: string; message: string; action?: string }[] = [];
    const { success, error } = toast;
    toast.success = (message, o) => (said.push({ kind: "success", message, action: o?.action?.label }), 0);
    toast.error = (message) => (said.push({ kind: "error", message }), 0);
    try {
      const result = {
        module: { id: "1000", pid: "MD-1000", url: "u", created: true },
        cases: [],
        created: 2,
        updated: 1,
        deleted: 1,
        requirements: [{ key: "ACME-1", id: "300", pid: "RQ-300", name: "", url: "", linked: 3, alreadyLinked: 0 }],
        title: "Quote Policy",
        parentUrl: PARENT,
        content: "",
        parsed: feature(),
        warning: "No requirement for ACME-2",
      } as QtestPublishResult;
      qtestPublishedToast(result);
      expect(said).toEqual([
        { kind: "success", message: "qTest: created 2, updated 1, deleted 1, linked to RQ-300 for “Quote Policy”", action: "Open module" },
        { kind: "error", message: "No requirement for ACME-2" },
      ]);
    } finally {
      toast.success = success;
      toast.error = error;
    }
  });
});

describe("Settings → qTest token", () => {
  test("shows the saved site and what its token reaches", async () => {
    const page = await mount(<QtestSettings />);
    expect((page.querySelector('input[aria-label="qTest url"]') as HTMLInputElement).value).toBe(SITE.base);
    expect(page.textContent).toContain("Token saved — it reaches 1 project");
  });

  test("the store follows the state payload, the plugin's parent module and Confluence's switch", () => {
    qtestStore.applySettings({ pluginSettings: { qtest: { qtestParentUrl: PARENT } }, confluenceEnabled: true });
    expect(qtestStore.state()).toMatchObject({ parentUrl: PARENT, confluenceEnabled: true });
    qtestStore.applySettings({ confluenceEnabled: false });
    expect(qtestStore.state()).toMatchObject({ parentUrl: PARENT, confluenceEnabled: false });
  });

  test("a component reading the store renders again as it changes", async () => {
    function Open() {
      const { open } = useQtestStore();
      return <span id="open">{open ? open.kind : "closed"}</span>;
    }
    const page = await mount(<Open />);
    expect(page.querySelector("#open")!.textContent).toBe("closed");
    await act(async () => qtestStore.openDialog("wiki-qtest", FILE));
    expect(page.querySelector("#open")!.textContent).toBe("wiki-qtest");
  });
});
