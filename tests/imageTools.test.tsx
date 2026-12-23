// The Markdown editor's place for a plugin's image tools (specs/app/
// plugins.feature.md "A plugin adds a tool for the images in a text"): a
// tool's button in the toolbar and on the images it takes, its files in the
// image picker, its pane over the editor, and what the pane hands back put
// in the text. Driven here with a stand-in tool; Excalidraw, the first
// plugin to use the place, is tested in the SpecDriven/plugins repo.
//
// React needs a DOM to run the handlers; this file borrows one from happy-dom
// the way tests/commonEditor.test.tsx does.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { client, syncClientPlugins } from "../src/plugins/client/loader";
import type { ImageTool, ImageToolPaneProps } from "../src/plugins/client/imageTools";
import type { Context, Plugin } from "../src/plugins/kernel";
import { MarkdownEditor } from "../src/frontend/MarkdownEditor";

/** The pane the stand-in tool has open, as the editor opened it. */
let pane: ImageToolPaneProps | null = null;

/** Makes sketches, and takes the images whose url names one. */
const sketch: ImageTool = {
  id: "sketch",
  order: 10,
  Icon: () => <i>sketch</i>,
  create: "New sketch",
  files: { accept: ".sketch", opens: (name) => name.endsWith(".sketch") },
  offer: ({ alt, src }) =>
    src.includes("sketch")
      ? { toolbar: `Edit sketch "${alt}"`, label: `Edit "${alt}"`, title: "Edit this sketch" }
      : null,
  Pane: (props) => {
    pane = props;
    return <div className="sketch-pane" />;
  },
};

/** Only changes images, and takes every one. */
const frame: ImageTool = {
  id: "frame",
  order: 20,
  Icon: () => <i>frame</i>,
  offer: ({ alt }) => ({ toolbar: `Frame "${alt}"`, label: `Frame "${alt}"`, title: "Frame it" }),
  Pane: () => <div className="frame-pane" />,
};

const fixture: Plugin<Context> = {
  name: "fixture-image-tools",
  inject: ["imageTools"],
  apply(c) {
    // The later one first: `order` decides where each stands.
    for (const tool of [frame, sketch]) c.effect(() => c.need("imageTools").add(tool));
  },
};

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLTextAreaElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;

beforeAll(async () => {
  // Built-ins another test file mounted stay mounted in this process; start
  // from none, so the editor has only this file's tools.
  await syncClientPlugins([]);
  happyWindow = new Window({ url: "http://localhost/" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
});

afterAll(async () => {
  // React's scheduler may still have a task queued; let it run with a window.
  await new Promise((r) => setTimeout(r, 0));
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  saved.clear();
  await happyWindow?.happyDOM.close();
});

const SKETCH = "![plan](/api/images/plan-sketch-1.svg)";
const SHOT = "![shot](/api/images/shot-1.png)";
const STORED = "/api/images/stored-1.png";

let root: Root | undefined;
let host: HTMLElement;
let text = "";
/** The names of the files the editor uploaded. */
let uploads: string[] = [];
let unplug: (() => Promise<void>) | null = null;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  pane = null;
  uploads = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url !== "/api/images") return new Response("[]");
    uploads.push(((init!.body as FormData).get("file") as File).name);
    return Response.json({ path: STORED });
  }) as unknown as typeof fetch;
  host = document.createElement("div");
  document.body.appendChild(host);
  const scope = client.plugin(fixture);
  await scope.ready;
  unplug = () => scope.dispose();
});

afterEach(async () => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
  await unplug?.();
  unplug = null;
  globalThis.fetch = realFetch;
});

function Editor({ start, ...rest }: { start: string; readOnly?: boolean; initialTab?: "write" | "preview" }) {
  const [value, setValue] = useState(start);
  text = value;
  return <MarkdownEditor value={value} onChange={setValue} {...rest} />;
}

async function mount(el: React.ReactElement) {
  root = createRoot(host);
  await act(async () => root!.render(el));
}

const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === label) ?? null;
const click = (label: string) => act(async () => button(label)!.click());
const caretTo = (offset: number) =>
  act(async () => {
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
    view.focus();
    view.dispatch({ selection: { anchor: offset } });
  });
/** Hand the pane's result back, and let the upload it starts finish. */
const save = (result: Parameters<ImageToolPaneProps["onSave"]>[0]) =>
  act(async () => {
    pane!.onSave(result);
    await new Promise((r) => setTimeout(r, 0));
  });
const file = (name: string) => new File(["x"], name, { type: "image/svg+xml" });
const paneShown = () => host.querySelector(".sketch-pane") !== null;

describe("a tool's buttons", () => {
  test("the toolbar makes a new image, or changes the one the caret is in", async () => {
    await mount(<Editor start={`Given a policy\n\n${SKETCH}\n`} />);
    expect(button("New sketch")).not.toBeNull();
    expect(button('Edit sketch "plan"')).toBeNull();
    // A tool that makes no images has no button until there is one to change.
    expect(button('Frame "plan"')).toBeNull();
    await caretTo(20);
    expect(button("New sketch")).toBeNull();
    expect(button('Edit sketch "plan"')).not.toBeNull();
    expect(button('Frame "plan"')).not.toBeNull();
  });

  test("the preview puts one on each image a tool takes, in the tools' order", async () => {
    await mount(<Editor start={`${SKETCH}\n\n${SHOT}`} initialTab="preview" />);
    const labels = [...host.querySelectorAll(".md-img-edit")].map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual(['Edit "plan"', 'Frame "plan"', 'Frame "shot"']);
    await click('Edit "plan"');
    expect(pane!.open).toEqual({ mode: "edit", image: { alt: "plan", src: "/api/images/plan-sketch-1.svg" } });
  });

  test("a read-only body has none", async () => {
    await mount(<Editor start={SKETCH} readOnly />);
    expect(host.querySelector("img")).not.toBeNull();
    expect(host.querySelector(".md-img-edit")).toBeNull();
    expect(button("New sketch")).toBeNull();
  });

  test("they go with the plugin, and so does an open pane", async () => {
    await mount(<Editor start="Given a policy" />);
    await click("New sketch");
    expect(paneShown()).toBe(true);
    await act(() => unplug!());
    unplug = null;
    expect(paneShown()).toBe(false);
    expect(button("New sketch")).toBeNull();
    expect(host.querySelector<HTMLInputElement>("input[type=file]")!.accept).toBe("image/*");
  });
});

describe("a tool's files", () => {
  test("the image picker offers them, and one picked opens the pane on it", async () => {
    await mount(<Editor start="" />);
    const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
    expect(input.accept).toBe("image/*,.sketch");
    const picked = new File(["{}"], "plan.sketch");
    const image = new File(["x"], "shot.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [picked, image], configurable: true });
    await act(async () => void input.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event));
    expect(pane!.open).toEqual({ mode: "new", file: picked });
    // The image beside it uploads as it always did.
    expect(uploads).toEqual(["shot.png"]);
  });
});

describe("what a tool's pane hands back", () => {
  test("a new image is uploaded and put at the caret, under its file's name", async () => {
    await mount(<Editor start="" />);
    await click("New sketch");
    expect(pane!.open).toEqual({ mode: "new" });
    await save({ file: file("flow.svg") });
    expect(paneShown()).toBe(false);
    expect(uploads).toEqual(["flow.svg"]);
    expect(text).toContain(`![flow](${STORED})`);
  });

  test("a changed image takes the place of the one it was opened on", async () => {
    await mount(<Editor start={`${SHOT}\n\n${SKETCH}\n\nafter`} initialTab="preview" />);
    await click('Edit "plan"');
    await save({ file: file("renamed.svg") });
    expect(text).toBe(`${SHOT}\n\n![renamed](${STORED})\n\nafter`);
  });

  test("an alt handed back with the file is the one shown", async () => {
    await mount(<Editor start={SKETCH} initialTab="preview" />);
    await click('Edit "plan"');
    await save({ file: file("renamed.svg"), alt: "the plan" });
    expect(text).toBe(`![the plan](${STORED})`);
  });

  test("the url of a stored image is pointed at with nothing uploaded, the alt kept", async () => {
    await mount(<Editor start={SKETCH} initialTab="preview" />);
    await click('Edit "plan"');
    await save({ url: "/api/images/original.png" });
    expect(uploads).toEqual([]);
    expect(text).toBe("![plan](/api/images/original.png)");
  });

  test("cancelling leaves the text as it was", async () => {
    await mount(<Editor start={SKETCH} initialTab="preview" />);
    await click('Edit "plan"');
    await act(async () => pane!.onCancel());
    expect(paneShown()).toBe(false);
    expect(text).toBe(SKETCH);
  });
});
