// Automates specs/app/project-plugin.feature.md "HTML in a markdown file is
// rendered": the HTML a README carries — a centred logo, a folded section,
// keys, a table — shown as GitHub shows it in the Files and Project tabs'
// Preview, with nothing that could run (a script, a style, an event
// handler, a javascript: link) let through; and a page's preview reading
// HTML as it always has. Static markup: the renderer builds React elements
// from a list of tags of its own, so what the markup holds is what a
// browser would get.

import { test, expect } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { headingFor, headingSlug } from "../src/frontend/files/markdownPreview";
import { renderMarkdown } from "../src/frontend/markdown";
import { decodeEntities, HTML_AS, HTML_BLOCK_TAGS, HTML_TAGS, htmlBlockStart, HtmlTree } from "../src/frontend/markdownHtml";

/** A file's Preview: HTML on, links and images under /link and /image. */
const preview = (text: string) =>
  renderToStaticMarkup(
    <>{renderMarkdown(text, { html: true, url: (u, kind) => (/^(https?:|#|javascript:)/i.test(u) ? u : `/${kind}/${u}`) })}</>,
  ).replace(/<link rel="preload"[^>]*>/g, "");

test("HTML in a markdown file is rendered, a centred logo and line, keys and a line break", () => {
  const html = preview(
    [
      '<p align="center">',
      '  <img src="docs/logo.png" alt="Logo" width="200">',
      "</p>",
      '<p align="center"><em>Your team, your scale.</em></p>',
      "",
      "Press <kbd>⌘</kbd>+<kbd>K</kbd>, H<sub>2</sub>O<br>and **bold** &amp; `<div>` &mdash; done",
    ].join("\n"),
  );
  expect(html).toContain('<p style="text-align:center">');
  expect(html).toContain('<img src="/image/docs/logo.png" alt="Logo" width="200"/>');
  expect(html).toContain('<p style="text-align:center"><em>Your team, your scale.</em></p>');
  expect(html).toContain("<kbd>⌘</kbd>+<kbd>K</kbd>, H<sub>2</sub>O<br/>and <strong>bold</strong> &amp; <code>&lt;div&gt;</code> — done");
  // No tag is left showing as text.
  expect(html).not.toContain("&lt;p");
  expect(html).not.toContain("&lt;em");
});

test("markdown inside an open HTML element is rendered as markdown, a code fence in it left alone", () => {
  const html = preview(
    [
      '<div align="center">',
      "",
      "# Title",
      "",
      "</div>",
      "",
      "<details>",
      "<summary>More <b>info</b></summary>",
      "",
      "- one",
      "",
      "```html",
      "<div>code</div>",
      "</details>",
      "```",
      "",
      "</details>",
      "",
      "After",
    ].join("\n"),
  );
  expect(html).toContain('<div style="text-align:center">\n<h1>Title</h1></div>');
  expect(html).toContain("<summary>More <b>info</b></summary>\n<ul><li>one</li></ul>");
  expect(html).toContain("<pre><code>&lt;div&gt;code&lt;/div&gt;\n&lt;/details&gt;</code></pre></details>");
  expect(html.endsWith("<p>After</p>")).toBe(true);
});

test("an HTML table, a preformatted block and a tag written over several lines are read as HTML", () => {
  const html = preview(
    [
      "<table>",
      '  <tr><td align="center" colspan="2"><a href="https://a.io"><img src="a.png" width="50"><br><sub>Ann</sub></a></td>',
      "  <tr><th>h",
      "</table>",
      "",
      "<pre>",
      "keep   spaces",
      "",
      "and &lt;b&gt;",
      "</pre>",
      "",
      "<img",
      '  src="multi.png"',
      '  alt="multi">',
    ].join("\n"),
  );
  expect(html).toContain('<table><tbody><tr><td style="text-align:center" colSpan="2"><a href="https://a.io"');
  expect(html).toContain('<img src="/image/a.png" alt="" width="50"/><br/><sub>Ann</sub></a></td></tr><tr><th>h');
  expect(html).toContain("<pre>\nkeep   spaces\n\nand &lt;b&gt;\n</pre>");
  expect(html).toContain('<p><img src="/image/multi.png" alt="multi"/>');
});

test("a script, a style, an event handler and a javascript link are left out of the preview", () => {
  const html = preview(
    [
      "<script>alert(1)</script>",
      "<style>p { display: none }</style>",
      '<a href="javascript:alert(1)" onclick="x()" style="position:fixed">bad</a> <a href="docs/setup.md" title="Setup">good</a>',
      '<iframe src="https://evil.example"></iframe><div onmouseover="x()" class="c" id="i">box</div>',
      "",
      'Inline <img src="x.png" onerror="alert(1)"> and <span style="color: red; position: fixed">red</span>',
    ].join("\n"),
  );
  for (const gone of ["alert", "script", "display", "javascript", "onclick", "onerror", "onmouseover", "iframe", "evil", "position", 'class="c"', "id="]) {
    expect(html, gone).not.toContain(gone);
  }
  expect(html).toContain("<span>bad</span>");
  expect(html).toContain('<a href="/link/docs/setup.md" target="_blank" rel="noreferrer" title="Setup">good</a>');
  expect(html).toContain("<div>box</div>");
  expect(html).toContain('<img src="/image/x.png" alt=""/>');
  expect(html).toContain('<span class="md-color" style="color:red">red</span>');
});

test("a tag nobody closed, a tag in prose and a comment do not swallow the text after them", () => {
  const html = preview(
    [
      "<!-- a comment",
      "",
      "over lines -->",
      "Text after <!-- inline --> it, a < b and List<String> x.",
      "",
      "<p>never closed",
      "",
      "<picture><source srcset=\"dark.png\"><img src=\"light.png\"></picture>",
      "",
      "Para",
      '<h2 align="right">Interrupts</h2>',
    ].join("\n"),
  );
  expect(html).not.toContain("comment");
  expect(html).toContain("<p>Text after  it, a &lt; b and List x.</p>");
  expect(html).toContain("<p>never closed\n</p><p><img");
  expect(html).toContain('<img src="/image/light.png" alt=""/>');
  expect(html).not.toContain("picture");
  expect(html).toContain('<p>Para</p><h2 style="text-align:right">Interrupts</h2>');
});

test("an image that is a link shows as a linked image, in a file and on a page", () => {
  const badge = "[![Build](https://ci.example/badge.svg)](https://ci.example/run) [<img src=\"https://x.example/a.png\" width=\"20\">](docs/a.md)";
  const html = preview(badge);
  expect(html).toContain('<a href="https://ci.example/run" target="_blank" rel="noreferrer"><img src="https://ci.example/badge.svg" alt="Build"/></a>');
  expect(html).toContain('<a href="/link/docs/a.md" target="_blank" rel="noreferrer"><img src="https://x.example/a.png" alt="" width="20"/></a>');
  const page = renderToStaticMarkup(<>{renderMarkdown("[![Build](/api/images/b-1.png)](https://ci.example/run)")}</>);
  expect(page).toContain('<a href="https://ci.example/run" target="_blank" rel="noreferrer"><img src="/api/images/b-1.png" alt="Build"/></a>');
});

test("a page's preview shows HTML as written, but for an image and a coloured span", () => {
  const page = renderToStaticMarkup(
    <>{renderMarkdown('<p align="center">x</p>\n\nA <kbd>K</kbd> &amp; <span style="color: red">r</span> <img src="/api/images/a-1.png">')}</>,
  );
  expect(page).toContain("&lt;p align=&quot;center&quot;&gt;x&lt;/p&gt;");
  expect(page).toContain("&lt;kbd&gt;K&lt;/kbd&gt; &amp;amp; ");
  expect(page).toContain('<span class="md-color" style="color:red">r</span>');
  expect(page).toContain('<img src="/api/images/a-1.png" alt=""/>');
});

test("nothing that runs, embeds or takes input is on the list of tags the preview renders", () => {
  const rendered = new Set([...HTML_TAGS, ...Object.values(HTML_AS)]);
  for (const tag of ["script", "style", "iframe", "object", "embed", "svg", "math", "form", "input", "button", "textarea", "select", "link", "meta", "base", "video", "audio"]) {
    expect(rendered.has(tag), tag).toBe(false);
  }
  // An old or a sectioning tag is shown as one that is rendered.
  for (const as of Object.values(HTML_AS)) expect(HTML_TAGS.has(as), as).toBe(true);
  // What starts an HTML block and is dropped is still a block start: the lines after it are not a paragraph.
  for (const tag of ["script", "style", "div", "details", "table"]) expect(HTML_BLOCK_TAGS.has(tag), tag).toBe(true);
});

test("a line starts an HTML block with a block tag, a comment or a tag alone on it", () => {
  for (const line of ['<p align="center">', "</div>", "<details>", "<!-- note", "  <table>", "<picture>", '<a href="x">', "<img", "<br>"]) {
    expect(htmlBlockStart(line), line).toBe(true);
  }
  for (const line of ["<b>bold</b> text", "a < b", "<https://example.com>", "    <div>", "text <div>", "<3"]) {
    expect(htmlBlockStart(line), line).toBe(false);
  }
  // Only a block tag or a comment ends the paragraph before it.
  expect(htmlBlockStart("<div>", true)).toBe(true);
  expect(htmlBlockStart("<picture>", true)).toBe(false);
});

test("the HTML tree closes what the next tag ends, and keeps a <pre> open over blank lines", () => {
  const tree = new HtmlTree();
  tree.feed("<ul><li>a<li>b</ul><pre>x\n", 0);
  expect(tree.open).toBe(true);
  expect(tree.raw).toBe(true);
  tree.feed("\n</pre>", 0);
  expect(tree.open).toBe(false);
  const [list, pre] = tree.root as { tag: string; children: { tag?: string }[] }[];
  expect(list!.children.map((c) => c.tag)).toEqual(["li", "li"]);
  expect(pre!.tag).toBe("pre");
  expect(decodeEntities("&lt;a&gt; &#39;&#x2014;&nbsp;&copy; &unknown; &")).toBe("<a> '— © &unknown; &");
});

test("a #heading link names the heading as GitHub does", () => {
  expect(headingSlug("Getting started!")).toBe("getting-started");
  expect(headingSlug("  API: `v2` & more ")).toBe("api-v2--more");
  const headings = [{ textContent: "Install" }, { textContent: "Getting started!" }];
  expect(headingFor("#getting-started", headings)).toBe(headings[1]!);
  expect(headingFor("#Install", headings)).toBe(headings[0]!);
  expect(headingFor("#none", headings)).toBeNull();
});
