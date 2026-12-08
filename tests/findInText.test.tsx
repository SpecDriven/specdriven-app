// Automates specs/editor/common-editor.feature.md "Find in the text": ⌘F
// (Ctrl+F) opens a find bar under an editor's toolbar — a notebook entry, a
// page, a task, a scenario, a file of the Files tab — which marks every
// match of what is typed, in the Write tab's source and in the Preview's
// rendered text, counts them, and steps through them with Enter and
// Shift+Enter; Esc closes it.
//
// The matching itself is pure (src/frontend/find/findText.ts). The bar, the
// keys and the two panes need a DOM, borrowed from happy-dom — only the
// globals React and CodeMirror touch, given back afterwards, as
// tests/commonEditor.test.tsx explains. happy-dom lays nothing out and has
// no CSS Custom Highlight API, so the preview's paint is checked against a
// stand-in registry.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { MarkdownEditor } from "../src/frontend/MarkdownEditor";
import { CodeEditor } from "../src/frontend/files/CodeEditor";
import { FILES_API, setFilesApi } from "../src/frontend/files/api";
import { files } from "../src/frontend/files/filesStore";
import { FilesPane } from "../src/frontend/files/FilesPane";
import { findRanges } from "../src/frontend/find/findDom";
import { findMatches, firstFrom, wrapIndex } from "../src/frontend/find/findText";

describe("findMatches", () => {
  test("finds every occurrence whatever its case, none overlapping another", () => {
    expect(findMatches("Claim, claims and CLAIM", "claim")).toEqual([
      { from: 0, to: 5 },
      { from: 7, to: 12 },
      { from: 18, to: 23 },
    ]);
    expect(findMatches("aaaa", "aa")).toEqual([
      { from: 0, to: 2 },
      { from: 2, to: 4 },
    ]);
  });

  test("takes the query as written, punctuation and all", () => {
    expect(findMatches("a.b a+b (a.b)", "a.b")).toEqual([
      { from: 0, to: 3 },
      { from: 9, to: 12 },
    ]);
    expect(findMatches("cost is $5 [est]", "[est]")).toEqual([{ from: 11, to: 16 }]);
  });

  test("reads white space in the query as any white space, so a phrase is found across a line break", () => {
    expect(findMatches("cycle\ntime and cycle  time", "cycle time")).toEqual([
      { from: 0, to: 10 },
      { from: 15, to: 26 },
    ]);
  });

  test("finds nothing for an empty query", () => {
    expect(findMatches("some text", "")).toEqual([]);
  });
});

describe("where a search starts and how it steps", () => {
  const matches = findMatches("one two one two one", "one");

  test("a search starts on the first match at or after the caret, or the first of all", () => {
    expect(firstFrom(matches, 0)).toBe(0);
    expect(firstFrom(matches, 1)).toBe(1);
    expect(firstFrom(matches, 8)).toBe(1);
    expect(firstFrom(matches, 17)).toBe(0);
    expect(firstFrom([], 3)).toBe(0);
  });

  test("steps go round at either end", () => {
    expect(wrapIndex(2, 3)).toBe(2);
    expect(wrapIndex(3, 3)).toBe(0);
    expect(wrapIndex(-1, 3)).toBe(2);
    expect(wrapIndex(5, 0)).toBe(0);
  });
});

// ---- The bar and the panes, in a DOM ----

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "Element",
  "Node",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "getComputedStyle",
  "localStorage",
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

/** A key going down on `el`; true when something took it from the browser. */
const press = (el: EventTarget, key: string, init: KeyboardEventInit = {}) => {
  const e = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    el.dispatchEvent(e as unknown as Event);
  });
  return e.defaultPrevented;
};

/** Typing in a controlled field, as tests/tableEditor.test.tsx does it. */
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    input.focus();
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    set.call(input, value);
    input.dispatchEvent(new window.KeyboardEvent("keyup", { key: "a", bubbles: true }) as unknown as Event);
  });

describe("find in rendered text", () => {
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => host.remove());
  const found = (html: string, query: string) => {
    host.innerHTML = html;
    return findRanges(host, query).map((r) => r.toString());
  };

  test("a phrase is found through the bold and the link it runs into", () => {
    expect(found("<p><strong>Author:</strong> Priya <a href='#'>Raman</a></p>", "author: priya raman")).toEqual([
      "Author: Priya Raman",
    ]);
    expect(found("<p>one <em>two</em> one</p><ul><li>one</li></ul>", "one")).toEqual(["one", "one", "one"]);
  });

  test("a match never runs from one block into the next, nor over a line break", () => {
    expect(found("<h2>Context</h2><p>Decision</p>", "contextdecision")).toEqual([]);
    expect(found("<p>first<br>second</p>", "firstsecond")).toEqual([]);
    expect(found("<table><tr><td>ab</td><td>cd</td></tr></table>", "abcd")).toEqual([]);
  });

  test("a control drawn over the text is not searched", () => {
    expect(found("<p>Edit the table</p><button>Edit</button><span aria-hidden='true'>edit</span>", "edit")).toEqual([
      "Edit",
    ]);
  });
});

describe("the find bar", () => {
  let root: Root | undefined;
  let host: HTMLElement | undefined;

  beforeEach(() => {
    localStorage.clear();
    // The editor asks for the entity fields it completes; there are none.
    globalThis.fetch = (async () => new Response("[]")) as unknown as typeof fetch;
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = undefined;
    globalThis.fetch = realFetch;
    const g = globalThis as Record<string, unknown>;
    delete g.CSS;
    delete g.Highlight;
  });

  const TEXT = "# Cycle time\n\nWe report the **median** today.\n\nThe median moves when the mix moves.\n\n- one median more";

  function Editor({ initial = TEXT, tab = "write" }: { initial?: string; tab?: "write" | "preview" }) {
    const [value, setValue] = useState(initial);
    return <MarkdownEditor value={value} onChange={setValue} initialTab={tab} />;
  }

  // Async, so the entity-field load the editor starts lands inside act().
  async function mount(el: React.ReactElement) {
    root = createRoot(host!);
    await act(async () => root!.render(el));
  }
  const editors = () => [...host!.querySelectorAll<HTMLElement>(".md-editor")];
  const view = (editor: HTMLElement = editors()[0]!) =>
    EditorView.findFromDOM(editor.querySelector<HTMLElement>(".cm-editor")!)!;
  const bar = (editor: HTMLElement = editors()[0]!) => editor.querySelector<HTMLElement>(".find-bar");
  const field = (editor: HTMLElement = editors()[0]!) =>
    editor.querySelector<HTMLInputElement>(".find-bar input")!;
  const count = () => bar()!.querySelector(".find-count")!.textContent;
  const marked = () => [...host!.querySelectorAll(".find-match")].map((m) => m.textContent);
  const current = () => [...host!.querySelectorAll(".find-match-current")].map((m) => m.textContent);
  const selection = (v: EditorView) => v.state.selection.main;
  const button = (label: string) => host!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const tab = (name: string) =>
    [...host!.querySelectorAll<HTMLButtonElement>('.md-tabs [role="tab"]')].find((b) => b.textContent === name)!;
  /** The caret in the text at `offset`, the focus with it. */
  const caretTo = (v: EditorView, offset: number) =>
    act(() => {
      v.focus();
      v.dispatch({ selection: { anchor: offset } });
    });

  test("⌘F opens the bar with the focus in its field, and Ctrl+F opens it too", async () => {
    await mount(<Editor />);
    expect(bar()).toBeNull();
    expect(press(view().contentDOM, "f", { metaKey: true })).toBe(true);
    expect(bar()).not.toBeNull();
    expect(document.activeElement).toBe(field());
    expect(button("Find").getAttribute("aria-pressed")).toBe("true");

    press(field(), "Escape");
    expect(bar()).toBeNull();
    expect(press(view().contentDOM, "f", { ctrlKey: true })).toBe(true);
    expect(bar()).not.toBeNull();
    // ⇧⌘F is another search's key (the Files tab's), not this bar's.
    press(field(), "Escape");
    expect(press(view().contentDOM, "f", { metaKey: true, shiftKey: true })).toBe(false);
    expect(bar()).toBeNull();
  });

  test("typing marks every match and counts them, the first after the caret being the current one", async () => {
    await mount(<Editor />);
    const v = view();
    caretTo(v, TEXT.indexOf("The median"));
    press(v.contentDOM, "f", { metaKey: true });
    type(field(), "MEDIAN");
    expect(marked()).toEqual(["median", "median", "median"]);
    expect(current()).toEqual(["median"]);
    expect(count()).toBe("2 of 3");
    // The match is selected in the text, and the focus stays in the bar.
    expect(selection(v).from).toBe(TEXT.indexOf("median", TEXT.indexOf("The median")));
    expect(v.state.sliceDoc(selection(v).from, selection(v).to)).toBe("median");
    expect(document.activeElement).toBe(field());
  });

  test("Enter goes to the next match and Shift+Enter to the one before, round the ends", async () => {
    await mount(<Editor />);
    const v = view();
    caretTo(v, 0);
    press(v.contentDOM, "f", { metaKey: true });
    type(field(), "median");
    expect(count()).toBe("1 of 3");
    press(field(), "Enter");
    expect(count()).toBe("2 of 3");
    press(field(), "Enter");
    press(field(), "Enter");
    expect(count()).toBe("1 of 3");
    press(field(), "Enter", { shiftKey: true });
    expect(count()).toBe("3 of 3");
    expect(selection(v).from).toBe(TEXT.lastIndexOf("median"));
    // The bar's buttons step the same way.
    act(() => button("Previous match").click());
    expect(count()).toBe("2 of 3");
    act(() => button("Next match").click());
    expect(count()).toBe("3 of 3");
  });

  test("⌘G and ⇧⌘G step from the text while the bar is open, and are the browser's while it is closed", async () => {
    await mount(<Editor />);
    const v = view();
    expect(press(v.contentDOM, "g", { metaKey: true })).toBe(false);
    caretTo(v, 0);
    press(v.contentDOM, "f", { metaKey: true });
    type(field(), "median");
    act(() => v.focus());
    expect(press(v.contentDOM, "g", { metaKey: true })).toBe(true);
    expect(count()).toBe("2 of 3");
    press(v.contentDOM, "g", { metaKey: true, shiftKey: true });
    expect(count()).toBe("1 of 3");
  });

  test("Esc closes the bar, takes the marks away and leaves the caret on the match, the focus back in the text", async () => {
    await mount(<Editor />);
    const v = view();
    caretTo(v, 0);
    press(v.contentDOM, "f", { metaKey: true });
    type(field(), "median");
    expect(press(field(), "Escape")).toBe(true);
    expect(bar()).toBeNull();
    expect(marked()).toEqual([]);
    expect(v.state.sliceDoc(selection(v).from, selection(v).to)).toBe("median");
    expect(v.hasFocus).toBe(true);
    expect(button("Find").getAttribute("aria-pressed")).toBe("false");
  });

  test("Esc in the text closes an open bar too, and the toolbar's Find button opens and closes it", async () => {
    await mount(<Editor />);
    const v = view();
    act(() => button("Find").click());
    expect(bar()).not.toBeNull();
    expect(document.activeElement).toBe(field());
    act(() => v.focus());
    expect(press(v.contentDOM, "Escape")).toBe(true);
    expect(bar()).toBeNull();
    act(() => button("Find").click());
    act(() => button("Find").click());
    expect(bar()).toBeNull();
  });

  test("a query found nowhere says so and turns the steps off", async () => {
    await mount(<Editor />);
    press(view().contentDOM, "f", { metaKey: true });
    expect(count()).toBe("");
    type(field(), "nowhere");
    expect(count()).toBe("No results");
    expect(button("Next match").disabled).toBe(true);
    expect(button("Previous match").disabled).toBe(true);
    expect(marked()).toEqual([]);
  });

  test("the matches follow the text as it is typed under an open bar", async () => {
    await mount(<Editor />);
    const v = view();
    caretTo(v, 0);
    press(v.contentDOM, "f", { metaKey: true });
    type(field(), "median");
    act(() => v.dispatch({ changes: { from: v.state.doc.length, insert: "\n\nand a fourth median" } }));
    expect(count()).toBe("1 of 4");
    expect(marked().length).toBe(4);
  });

  test("the selected word is what the bar opens on", async () => {
    await mount(<Editor tab="preview" />);
    const strong = host!.querySelector(".md-preview strong")!;
    const range = document.createRange();
    range.selectNodeContents(strong);
    const selected = window.getSelection()!;
    selected.removeAllRanges();
    selected.addRange(range);
    press(window, "f", { metaKey: true });
    expect(field().value).toBe("median");
    expect(count()).toBe("1 of 3");
    selected.removeAllRanges();
  });

  test("the Preview tab finds in the rendered text, paints the matches and keeps the bar across tabs", async () => {
    // A stand-in for the CSS Custom Highlight API.
    const highlights = new Map<string, Set<Range>>();
    const g = globalThis as Record<string, unknown>;
    g.CSS = { highlights };
    g.Highlight = class extends Set<Range> {
      priority = 0;
    };
    await mount(<Editor initial={"**Author:** Priya\n\nThe median, the *median* and the author."} />);
    const v = view();
    caretTo(v, 0);
    press(v.contentDOM, "f", { metaKey: true });
    type(field(), "author: priya");
    // The source holds the bold's asterisks between the words.
    expect(count()).toBe("No results");

    act(() => tab("Preview").click());
    expect(bar()).not.toBeNull();
    expect(field().value).toBe("author: priya");
    expect(count()).toBe("1 of 1");
    expect([...highlights.get("sd-find")!].map((r) => r.toString())).toEqual(["Author: Priya"]);
    expect([...highlights.get("sd-find-current")!].map((r) => r.toString())).toEqual(["Author: Priya"]);

    type(field(), "median");
    expect(count()).toBe("1 of 2");
    press(field(), "Enter");
    expect(count()).toBe("2 of 2");
    expect(highlights.get("sd-find")!.size).toBe(2);
    const [second] = [...highlights.get("sd-find-current")!];
    expect(second!.startContainer.parentElement!.tagName).toBe("EM");

    // Back in the source the same query is marked there, and the paint is gone.
    act(() => tab("Write").click());
    expect(highlights.has("sd-find")).toBe(false);
    expect(marked()).toEqual(["median", "median"]);
    expect(count()).toBe("2 of 2");
    press(field(), "Escape");
    expect(bar()).toBeNull();
  });

  test("the key goes to the editor the focus is in, to the first on the page otherwise, and one bar shows at a time", async () => {
    await mount(
      <>
        <Editor initial="first text" />
        <Editor initial="second text" />
      </>,
    );
    const [first, second] = editors() as [HTMLElement, HTMLElement];
    act(() => view(second).focus());
    press(view(second).contentDOM, "f", { metaKey: true });
    expect(bar(first)).toBeNull();
    expect(bar(second)).not.toBeNull();

    // From nowhere in particular: the first editor's, and the other closes.
    act(() => field(second).blur());
    press(window, "f", { metaKey: true });
    expect(bar(first)).not.toBeNull();
    expect(bar(second)).toBeNull();
    expect(document.activeElement).toBe(field(first));
  });

  test("a second press from the bar itself is left to the browser's own Find", async () => {
    await mount(<Editor />);
    press(view().contentDOM, "f", { metaKey: true });
    expect(press(field(), "f", { metaKey: true })).toBe(false);
    expect(bar()).not.toBeNull();
  });

  test("behind a dialog the key is the browser's own, and so is a key an editor already took", async () => {
    await mount(<Editor />);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    expect(press(window, "f", { metaKey: true })).toBe(false);
    expect(bar()).toBeNull();
    dialog.remove();

    // A key the editor's own keymap handled never reaches the bar.
    const v = view();
    const taken = (e: Event) => e.preventDefault();
    v.contentDOM.addEventListener("keydown", taken);
    press(v.contentDOM, "f", { ctrlKey: true });
    v.contentDOM.removeEventListener("keydown", taken);
    expect(bar()).toBeNull();
  });

  test("with no editor on the page the key is the browser's own", async () => {
    await mount(<p>No editor here.</p>);
    expect(press(window, "f", { metaKey: true })).toBe(false);
  });

  test("a read-only body is searched too, rendered or as source", async () => {
    function ReadOnly() {
      return <MarkdownEditor value={TEXT} onChange={() => {}} readOnly />;
    }
    await mount(<ReadOnly />);
    press(window, "f", { metaKey: true });
    type(field(), "median");
    expect(count()).toBe("1 of 3");
    act(() => tab("Source").click());
    expect(marked()).toEqual(["median", "median", "median"]);
    expect(view().state.readOnly).toBe(true);
  });
});

describe("find in the Files tab", () => {
  let root: Root | undefined;
  let host: HTMLElement | undefined;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    host?.remove();
    root = undefined;
  });

  test("the plain editor marks what its find bar asks for and selects the current match", async () => {
    const text = "const one = 1;\nconst two = one + one;\n";
    const render = (find: { query: string; index: number } | null) =>
      act(async () =>
        root!.render(<CodeEditor path="notes.txt" value={text} onChange={() => {}} onSave={() => {}} find={find} />),
      );
    root = createRoot(host!);
    await render({ query: "one", index: 1 });
    const v = EditorView.findFromDOM(host!.querySelector<HTMLElement>(".cm-editor")!)!;
    expect([...host!.querySelectorAll(".find-match")].map((m) => m.textContent)).toEqual(["one", "one", "one"]);
    expect(v.state.selection.main.from).toBe(text.indexOf("one", 10));
    // A step past the last match is the first again.
    await render({ query: "one", index: 3 });
    expect(v.state.selection.main.from).toBe(text.indexOf("one"));
    await render(null);
    expect(host!.querySelector(".find-match")).toBeNull();
  });

  test("⌘F over an open file finds in it, another file starts without the bar, and a markdown file's Preview is searched too", async () => {
    const FILES: Record<string, string> = {
      "src/index.ts": "export const answer = 42;\nexport const question = answer / 7;\n",
      "src/other.ts": "export const other = 1;\n",
      "README.md": "# Code\n\nThe **answer** is here.\n",
    };
    setFilesApi(FILES_API);
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://x");
      const path = url.searchParams.get("path") ?? "";
      const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
      if (url.pathname.endsWith("/dir")) return respond(200, { path, entries: [] });
      if (url.pathname.endsWith("/file") && path in FILES) {
        return respond(200, { path, content: FILES[path], mtimeMs: 1, size: FILES[path]!.length, eol: "lf" });
      }
      return respond(404, { error: "not here" });
    }) as unknown as typeof fetch;
    try {
      await files.configure("/code");
      const show = async (path: string) => {
        await act(async () =>
          root!.render(<FilesPane path={path} repoCrumb={{ label: "code" }} autosaveSeconds={60} canOpenInIdea={false} />),
        );
        for (let i = 0; i < 50 && host!.querySelector(".files-editor .cm-editor") === null; i++) {
          await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
        }
      };
      root = createRoot(host!);
      await show("src/index.ts");
      const v = EditorView.findFromDOM(host!.querySelector<HTMLElement>(".cm-editor")!)!;
      expect(press(v.contentDOM, "f", { metaKey: true })).toBe(true);
      const field = host!.querySelector<HTMLInputElement>(".find-bar input")!;
      expect(document.activeElement).toBe(field);
      type(field, "answer");
      expect(host!.querySelector(".find-count")!.textContent).toBe("1 of 2");
      expect([...host!.querySelectorAll(".find-match")].map((m) => m.textContent)).toEqual(["answer", "answer"]);
      press(field, "Enter");
      expect(host!.querySelector(".find-count")!.textContent).toBe("2 of 2");
      expect(v.state.selection.main.from).toBe(FILES["src/index.ts"]!.lastIndexOf("answer"));

      await show("src/other.ts");
      expect(host!.querySelector(".find-bar")).toBeNull();

      // A markdown file's Preview is searched as it is rendered.
      await show("README.md");
      const preview = [...host!.querySelectorAll<HTMLButtonElement>('.md-tabs [role="tab"]')].find(
        (b) => b.textContent === "Preview",
      )!;
      await act(async () => preview.click());
      press(window, "f", { metaKey: true });
      type(host!.querySelector<HTMLInputElement>(".find-bar input")!, "the answer is");
      expect(host!.querySelector(".find-count")!.textContent).toBe("1 of 1");
      await act(async () =>
        [...host!.querySelectorAll<HTMLButtonElement>('.md-tabs [role="tab"]')].find((b) => b.textContent === "Write")!.click(),
      );
    } finally {
      await act(async () => files.reset());
      globalThis.fetch = realFetch;
    }
  });
});
