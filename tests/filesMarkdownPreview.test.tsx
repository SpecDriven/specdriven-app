// Automates specs/app/project-plugin.feature.md "A markdown file has a
// Preview" in the browser half: which files offer it, how a link or an
// image written in the file is resolved against the repository, and the
// pane itself — Write and Preview tabs over a markdown file, the rendered
// text, a link to another file opening it on the tab, and no tabs over any
// other file. The pane is mounted in a DOM borrowed from happy-dom — only
// the globals React and CodeMirror touch, given back afterwards, as
// tests/codeLanguage.test.tsx does — against a stand-in fetch.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { FILES_API, setFilesApi } from "../src/frontend/files/api";
import { files } from "../src/frontend/files/filesStore";
import { FilesPane, type FilesLinks } from "../src/frontend/files/FilesPane";
import { isMarkdownPath, previewUrl, repoTarget } from "../src/frontend/files/markdownPreview";
import type { FilesView } from "../src/frontend/files/route";
import { renderMarkdown } from "../src/frontend/markdown";
import { PROJECT_API } from "../src/plugins/builtin/project/client";
import { parseProjectRoute, projectPath } from "../src/plugins/builtin/project/route";

// --- Which files, and where their links go ---------------------------------------

test("a markdown file offers a Preview, any other file does not", () => {
  for (const path of ["README.md", "docs/Guide.MD", "notes.markdown"]) expect(isMarkdownPath(path), path).toBe(true);
  for (const path of ["src/index.ts", "README", "md", "a.md.bak", "page.mdx"]) expect(isMarkdownPath(path), path).toBe(false);
});

test("a link or an image in a markdown file names a file beside it, or from the repository's top", () => {
  expect(repoTarget("README.md", "docs/setup.md")).toEqual({ path: "docs/setup.md", hash: "" });
  expect(repoTarget("docs/guide/a.md", "./b.md#install")).toEqual({ path: "docs/guide/b.md", hash: "#install" });
  expect(repoTarget("docs/guide/a.md", "../img/logo%20big.png")).toEqual({ path: "docs/img/logo big.png", hash: "" });
  expect(repoTarget("docs/a.md", "/LICENSE")).toEqual({ path: "LICENSE", hash: "" });
  // A `..` past the top stays at the top.
  expect(repoTarget("a.md", "../../etc/hosts")).toEqual({ path: "etc/hosts", hash: "" });
  // Not a file of the repository: left as written.
  for (const url of ["https://example.com/x.md", "mailto:a@b.c", "#usage", "//cdn.example.com/x.png", "", "/"]) {
    expect(repoTarget("docs/a.md", url), url).toBeNull();
  }
});

test("the preview shows a file's link as the tab's url and its image from the files routes", () => {
  const href = (path: string) => projectPath({ path });
  const image = (path: string) => `${PROJECT_API}/image?path=${encodeURIComponent(path)}`;
  expect(previewUrl("docs/a.md", "b.md#x", "link", href, image)).toBe("/project/docs/b.md#x");
  expect(previewUrl("docs/a.md", "logo.png", "image", href, image)).toBe("/api/project/files/image?path=docs%2Flogo.png");
  expect(previewUrl("docs/a.md", "https://example.com/", "link", href, image)).toBe("https://example.com/");
  // No tab urls to give it: the link stays as written.
  expect(previewUrl("docs/a.md", "b.md", "link", undefined, image)).toBe("b.md");
});

test("the markdown renderer shows links and images with the caller's urls, and pages' as before", () => {
  const text = "[Setup](docs/setup.md) ![Logo](img/logo.png) [Web](https://example.com/)";
  const html = renderToStaticMarkup(
    <>{renderMarkdown(text, { url: (u, kind) => (u.startsWith("https:") ? u : `/${kind}/${u}`) })}</>,
  );
  expect(html).toContain('href="/link/docs/setup.md"');
  expect(html).toContain('src="/image/img/logo.png"');
  expect(html).toContain('href="https://example.com/"');
  // Without a rewrite a path with no ./ is no link, as a page's preview has it.
  const page = renderToStaticMarkup(<>{renderMarkdown(text)}</>);
  expect(page).not.toContain('href="docs/setup.md"');
  expect(page).toContain('href="https://example.com/"');
});

// --- The pane, in a DOM ------------------------------------------------------------

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "localStorage",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "getComputedStyle",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;
const realFetch = globalThis.fetch;

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/project/README.md" });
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

const FILES: Record<string, string> = {
  "README.md":
    "# Code\n\nSee [the setup](docs/setup.md) and [the site](https://example.com/).\n\n![Logo](img/logo.png)\n\n" +
    '<p align="center"><em>Your team, your scale.</em></p>\n',
  "src/index.ts": "export const answer = 42;\n",
};

describe("a markdown file in the Project tab's pane", () => {
  let root: Root | undefined;
  let host: HTMLElement | undefined;
  let opened: FilesView[];
  const links: FilesLinks = {
    hrefOf: projectPath,
    match: parseProjectRoute,
    open: (view) => opened.push(view),
  };

  beforeEach(async () => {
    opened = [];
    setFilesApi(PROJECT_API);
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
    await files.configure("/code");
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    host?.remove();
    root = undefined;
    files.reset();
    setFilesApi(FILES_API);
    globalThis.fetch = realFetch;
  });

  async function mount(path: string) {
    root = createRoot(host!);
    await act(async () =>
      root!.render(<FilesPane path={path} repoCrumb={{ label: "code" }} autosaveSeconds={60} canOpenInIdea={false} links={links} />),
    );
    for (let i = 0; i < 50 && !host!.querySelector(".files-editor"); i++) {
      await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
    }
  }

  const tab = (name: string) =>
    [...host!.querySelectorAll<HTMLButtonElement>('.md-tabs [role="tab"]')].find((b) => b.textContent === name);
  const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));

  test("a markdown file has Write and Preview tabs, Preview rendering it with its links and images naming the repository's files", async () => {
    await mount("README.md");
    expect(tab("Write")?.getAttribute("aria-selected")).toBe("true");
    expect(host!.querySelector(".cm-editor")).not.toBeNull();

    await click(tab("Preview")!);
    expect(tab("Preview")?.getAttribute("aria-selected")).toBe("true");
    expect(host!.querySelector(".cm-editor")).toBeNull();
    const preview = host!.querySelector(".md-preview")!;
    expect(preview.querySelector("h1")?.textContent).toBe("Code");
    const setup = [...preview.querySelectorAll("a")].find((a) => a.textContent === "the setup")!;
    expect(setup.getAttribute("href")).toBe("/project/docs/setup.md");
    expect(preview.querySelector("img")?.getAttribute("src")).toBe("/api/project/files/image?path=img%2Flogo.png");
    // The file's own HTML is rendered, not shown as text.
    expect(preview.querySelector("p > em")?.textContent).toBe("Your team, your scale.");
    expect(preview.textContent).not.toContain("<p");

    // A file of the repository opens on the tab; a web link is the browser's.
    await click(setup);
    expect(opened).toEqual([{ path: "docs/setup.md" }]);
    const site = [...preview.querySelectorAll("a")].find((a) => a.textContent === "the site")!;
    await click(site);
    expect(opened).toEqual([{ path: "docs/setup.md" }]);

    // Back to Write: the editor again.
    await click(tab("Write")!);
    expect(host!.querySelector(".cm-editor")).not.toBeNull();
  });

  test("the last view picked is the one the next markdown file opens on; any other file has no tabs", async () => {
    await mount("README.md");
    await click(tab("Preview")!);
    await act(async () => root?.unmount());
    files.reset();
    await files.configure("/code");

    await mount("README.md");
    expect(tab("Preview")?.getAttribute("aria-selected")).toBe("true");
    expect(host!.querySelector(".md-preview h1")?.textContent).toBe("Code");
    await click(tab("Write")!);
    await act(async () => root?.unmount());

    await mount("src/index.ts");
    expect(host!.querySelector(".md-tabs")).toBeNull();
    expect(host!.querySelector(".cm-editor")).not.toBeNull();
  });
});
