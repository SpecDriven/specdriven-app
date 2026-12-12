// A feature's Confluence page as a file (specs/external-links/confluence-wiki
// .feature.md "Publish a feature to a file"): for a wiki the app cannot reach
// through its API — no personal access tokens, a network that keeps it out —
// the page is written as one HTML file the user opens and copies into a
// Confluence page by hand.
//
// The file is made from the very body the wiki would get
// (./confluenceStorage.ts), so it reads the same: only Confluence's own
// `ac:` macros are rewritten as plain HTML — a code macro as a `<pre>`, an
// image as an `<img>`, a scenario's anchor as its number. Everything taken
// from the feature was escaped when the body was written, and a code block's
// text sits in CDATA the one pattern below takes whole, so the macros found
// here are the ones the renderer wrote — or ones the page's template wrote
// (./confluenceTemplate.ts): a table of contents, a panel. Those mean
// nothing to a browser, so they are taken out, what a panel holds kept.
//
// The file stands on its own: an image the app stores, which the wiki would
// get as an attachment, is embedded as a data url.
//
// This module imports nothing, so the dialogs can take the header's name
// from it without the server's storage coming along.

/** Text as HTML character data or an attribute value. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" }[c]};`);
}

/**
 * The response header that carries what the dialog says beside a saved file
 * — an image the data repo has not got — percent-encoded.
 */
export const PUBLISH_WARNING_HEADER = "x-specdriven-warning";

/** A page as a file: its name, and the HTML it holds. */
export interface PublishedFile {
  name: string;
  html: string;
}

// One pass over the body, the code macro first: what it holds is the
// feature's own text, unescaped, and must not be read as a macro.
const MACRO = new RegExp(
  [
    `<ac:structured-macro ac:name="code" ac:schema-version="1">(?:<ac:parameter ac:name="language">(?<lang>[^<]*)</ac:parameter>)?<ac:plain-text-body><!\\[CDATA\\[(?<code>[\\s\\S]*?)\\]\\]></ac:plain-text-body></ac:structured-macro>`,
    `<ac:image(?: ac:alt="(?<alt>[^"]*)")?><ri:(?<kind>url ri:value|attachment ri:filename)="(?<src>[^"]*)" /></ac:image>`,
    `<ac:structured-macro ac:name="anchor" ac:schema-version="1"><ac:parameter ac:name="">(?<anchor>[^<]*)</ac:parameter></ac:structured-macro><ac:link ac:anchor="[^"]*"><ac:plain-text-link-body><!\\[CDATA\\[[^\\]]*\\]\\]></ac:plain-text-link-body></ac:link>`,
  ].join("|"),
  "g",
);

// What is left once the renderer's own macros are HTML: the template's. A
// CDATA section first, whole, so what it holds is never read as a tag; then
// a macro's parameters, which are settings rather than text; then every
// other `ac:` and `ri:` tag, leaving what it wraps.
const ATTRS = `(?:[^>"']|"[^"]*"|'[^']*')*`;
const TEMPLATE_MACRO = new RegExp(
  [
    `<!\\[CDATA\\[(?<text>[\\s\\S]*?)\\]\\]>`,
    `<ac:parameter\\b${ATTRS}/>`,
    `<ac:parameter\\b${ATTRS}>[\\s\\S]*?</ac:parameter>`,
    `</?(?:ac|ri):${ATTRS}>`,
  ].join("|"),
  "g",
);

/**
 * A page body in Confluence's storage format as plain HTML. `imageUrl` says
 * where a stored image's bytes are — a data url — or null for one that is
 * not stored, which then shows as its alt text.
 */
export function storageToHtml(body: string, imageUrl: (name: string) => string | null = () => null): string {
  const html = body.replace(MACRO, (...args) => {
    const g = args.at(-1) as Record<string, string | undefined>;
    if (g.code !== undefined) {
      // The renderer split a `]]>` in the code over two CDATA sections.
      const code = g.code.replaceAll("]]]]><![CDATA[>", "]]>");
      const lang = g.lang ? ` class="language-${g.lang}"` : "";
      return `<pre><code${lang}>${escapeHtml(code)}</code></pre>`;
    }
    if (g.anchor !== undefined) return `<span id="${g.anchor}">${g.anchor}</span>`;
    // Attribute values are as the renderer escaped them, good in HTML too.
    const alt = g.alt ?? "";
    const src = g.kind === "url ri:value" ? g.src! : imageUrl(g.src!);
    return src === null ? `<em>${alt || "image"}</em>` : `<img src="${src}" alt="${alt}" />`;
  });
  // The feature's own text is escaped by now, a code block's included, so
  // any macro still here is the template's.
  return html.replace(TEMPLATE_MACRO, (...args) => {
    const text = (args.at(-1) as Record<string, string | undefined>).text;
    return text === undefined ? "" : escapeHtml(text);
  });
}

/** An image's bytes as a data url, for a file that carries its own images. */
export function dataUrl(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

/** The file a feature's page is saved as: its own file's name, as `.html`. */
export function publishFileName(featureFile: string): string {
  const stem = (featureFile.split("/").pop() ?? "").replace(/\.feature\.md$/i, "").replace(/\.md$/i, "");
  return `${stem || "feature"}.html`;
}

const STYLE = `
body { font: 15px/1.55 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #172b4d; margin: 0; background: #fff; }
.sd-howto { background: #f4f5f7; border-bottom: 1px solid #dfe1e6; padding: 14px 24px; font-size: 14px; }
.sd-howto p { margin: 0 0 8px; max-width: 760px; }
.sd-howto button { font: inherit; padding: 5px 12px; border: 1px solid #0052cc; border-radius: 4px; background: #0052cc; color: #fff; cursor: pointer; }
.sd-howto span { margin-left: 10px; color: #42526e; }
.sd-title, #page { max-width: 820px; margin: 0 auto; padding: 0 24px; }
.sd-title { margin-top: 28px; font-size: 28px; }
#page { padding-bottom: 48px; }
#page h1, #page h2, #page h3, #page h4 { margin: 1.4em 0 0.4em; line-height: 1.25; }
#page table { border-collapse: collapse; }
#page th, #page td { border: 1px solid #c1c7d0; padding: 6px 10px; text-align: left; vertical-align: top; }
#page th { background: #f4f5f7; }
#page pre { background: #f4f5f7; border: 1px solid #dfe1e6; border-radius: 3px; padding: 10px 12px; overflow-x: auto; }
#page code { font: 13px/1.45 SFMono-Regular, Menlo, Consolas, monospace; }
#page blockquote { margin: 1em 0; padding-left: 14px; border-left: 3px solid #dfe1e6; color: #42526e; }
#page img { max-width: 100%; }
@media print { .sd-howto { display: none; } }
`;

// The whole page selected and copied as the browser copies a selection:
// rich text, which the Confluence editor takes as headings, lists and
// tables. Nothing of the feature is written into the script.
const SCRIPT = `
document.getElementById("sd-copy").addEventListener("click", function () {
  var range = document.createRange();
  range.selectNodeContents(document.getElementById("page"));
  var selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  var copied = false;
  try { copied = document.execCommand("copy"); } catch (e) {}
  if (copied) selection.removeAllRanges();
  document.getElementById("sd-copied").textContent = copied
    ? "Copied. Paste it into the page in Confluence."
    : "The page is selected below: copy it, then paste it into the page in Confluence.";
});
`;

/**
 * The file: the page's title and body — as HTML, from storageToHtml — under
 * a strip that says how to bring it into Confluence, with a button that
 * copies the body alone. The strip is not part of what is copied, nor is
 * the title, which Confluence asks for in its own field.
 */
export function featureHtmlFile(title: string, body: string): string {
  const name = escapeHtml(title);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="generator" content="SpecDriven">
<title>${name}</title>
<style>${STYLE}</style>
</head>
<body>
<div class="sd-howto">
<p>To put this page in Confluence: create a page there titled <strong>${name}</strong>, copy the page below, and paste it into the editor.</p>
<button type="button" id="sd-copy">Copy page</button><span id="sd-copied" role="status"></span>
</div>
<h1 class="sd-title">${name}</h1>
<div id="page">
${body}
</div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
