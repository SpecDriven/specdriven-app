// A feature as a Confluence page body (specs/external-links/confluence-wiki
// .feature.md), in Confluence's storage format — XHTML with `ac:` macros:
// https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html
//
// The markdown is read with the same patterns the app's preview uses
// (src/frontend/markdownSyntax.ts — pure and DOM-free, like the testref and
// weblinks modules it builds on), so a feature reads the same in the wiki as
// in the app. The output is a string rather than React elements: React cannot
// write the `ac:` macros or the CDATA a code block needs.
//
// Everything taken from the feature is escaped; only the tags written here
// reach Confluence. Links and images go through the preview's safeUrl, so a
// `javascript:` url stays text.
//
// An image the app stores (specs/images.feature.md) is out of Confluence's
// reach by url, so the page refers to it as an attachment of its own name,
// and the publish route uploads the file (attachmentNames says which; the
// route renames one whose bytes have moved on with renameAttachments).

import {
  BLOCK_START,
  HR,
  INLINE,
  TABLE_DIVIDER,
  TASK_ITEM,
  imageTagAttrs,
  listLine,
  listRun,
  type ListNode,
  safeUrl,
  spanStyle,
  spanStyleDeclarations,
} from "../frontend/markdownSyntax";
import { renderTestInEditor } from "../frontend/testref";
import { webLinkEnd } from "../frontend/weblinks";
import { DEFAULT_CONFLUENCE_TEMPLATE, renderTemplate, type TemplateView } from "./confluenceTemplate";
import { storedImageName } from "./images";
import { parseTestRef, scenarioNumbers, type Feature, type Scenario } from "./parser";

/** Which scenarios a page holds: every one, or only the published. */
export type PublishScope = "all" | "published";

export function isPublishScope(value: unknown): value is PublishScope {
  return value === "all" || value === "published";
}

/** Text as XML character data or an attribute value. */
export function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" }[c]};`);
}

/** A code macro: the text in CDATA, a `]]>` inside it split across two sections. */
function codeMacro(code: string, language?: string): string {
  const lang = language && /^[\w#+.-]+$/.test(language) ? `<ac:parameter ac:name="language">${language}</ac:parameter>` : "";
  const cdata = code.replaceAll("]]>", "]]]]><![CDATA[>");
  return `<ac:structured-macro ac:name="code" ac:schema-version="1">${lang}<ac:plain-text-body><![CDATA[${cdata}]]></ac:plain-text-body></ac:structured-macro>`;
}

function link(href: string, text: string): string {
  return `<a href="${escapeXml(href)}">${text}</a>`;
}

/**
 * An image: one on the web is embedded by url; one the app stores
 * (`/api/images/<name>`) as the page's attachment of that name, which the
 * publish route uploads (under another name when the file's bytes have
 * changed since it was named). Any other relative path is nothing Confluence can
 * show, so its alt text stands in for it.
 */
function image(src: string | undefined, alt: string, snippet: string): string {
  const url = src === undefined ? null : safeUrl(src);
  if (!url) return escapeXml(snippet);
  const altAttr = alt ? ` ac:alt="${escapeXml(alt)}"` : "";
  if (/^https?:\/\//i.test(url)) return `<ac:image${altAttr}><ri:url ri:value="${escapeXml(url)}" /></ac:image>`;
  const stored = storedImageName(url);
  if (stored) return `<ac:image${altAttr}><ri:attachment ri:filename="${escapeXml(stored)}" /></ac:image>`;
  return `<em>${escapeXml(alt || "image")}</em>`;
}

/**
 * The stored images a page body refers to as attachments, each once, in
 * order of first use. Only `image` writes `ri:attachment` — the feature's
 * own text is escaped — so the body is the one place to look.
 */
export function attachmentNames(body: string): string[] {
  const names = new Set<string>();
  // A stored name is letters, digits, dashes and a dot, so none was escaped.
  for (const m of body.matchAll(/<ri:attachment ri:filename="([^"]+)" \/>/g)) names.add(m[1]!);
  return [...names];
}

/**
 * The body with its attachments renamed: `names` maps a stored image's name
 * to the one it is attached under (images.ts currentImageName — the name
 * its bytes go by, which differs once the file was edited in place). A name
 * not in the map stays.
 */
export function renameAttachments(body: string, names: ReadonlyMap<string, string>): string {
  return body.replace(/<ri:attachment ri:filename="([^"]+)" \/>/g, (tag, name: string) => {
    const attached = names.get(name);
    return attached === undefined || attached === name ? tag : `<ri:attachment ri:filename="${escapeXml(attached)}" />`;
  });
}

/** A `[test: … ]` reference as a link named after the test. */
function testLink(url: string, name?: string): string | null {
  const { label, href, title } = renderTestInEditor.render(url, name);
  return href ? `<a href="${escapeXml(href)}" title="${escapeXml(title)}">${escapeXml(label)}</a>` : null;
}

/**
 * Inline markdown as storage XHTML. `links` is false inside a link's own
 * text, where a bare url stays text — a link cannot hold another.
 */
export function renderInlineStorage(input: string, links = true): string {
  let out = "";
  let rest = input;
  while (rest.length > 0) {
    const m = INLINE.exec(rest);
    if (!m) {
      out += escapeXml(rest);
      break;
    }
    out += escapeXml(rest.slice(0, m.index));
    const g = m.groups!;
    let used = m[0].length;
    if (g.code !== undefined) {
      out += `<code>${escapeXml(g.code)}</code>`;
    } else if (g.angle !== undefined) {
      out += links ? link(g.angle, escapeXml(g.angle)) : escapeXml(m[0]);
    } else if (g.web !== undefined) {
      const len = webLinkEnd(g.web);
      used = len || g.web.length;
      const url = g.web.slice(0, used);
      out += links && len > 0 ? link(url, escapeXml(url)) : escapeXml(url);
    } else if (g.bold !== undefined) {
      out += `<strong>${renderInlineStorage(g.bold, links)}</strong>`;
    } else if (g.star !== undefined) {
      out += `<em>${renderInlineStorage(g.star, links)}</em>`;
    } else if (g.under !== undefined) {
      out += `<em>${renderInlineStorage(g.under, links)}</em>`;
    } else if (g.strike !== undefined) {
      out += `<del>${renderInlineStorage(g.strike, links)}</del>`;
    } else if (g.colored !== undefined) {
      // Confluence keeps text color and highlight the same way: a span's style.
      const decls = spanStyleDeclarations(spanStyle(g.style!));
      const inner = renderInlineStorage(g.colored, links);
      out += decls.length > 0 ? `<span style="${decls.map((d) => `${d};`).join(" ")}">${inner}</span>` : inner;
    } else if (g.src !== undefined) {
      out += image(g.src, g.alt ?? "", m[0]);
    } else if (g.tag !== undefined) {
      const a = imageTagAttrs(g.tag);
      out += image(a.src, a.alt ?? "", m[0]);
    } else if (g.test !== undefined) {
      out += testLink(g.test, g.testname) ?? escapeXml(m[0]);
    } else {
      const href = safeUrl(g.href!);
      out += href ? link(href, renderInlineStorage(g.text!, false)) : renderInlineStorage(g.text!, links);
    }
    rest = rest.slice(m.index + used);
  }
  return out;
}

/** A table row's cells, trimmed. */
function tableCells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((c) => c.trim());
}

/**
 * Block markdown as storage XHTML. `headingShift` pushes headings down a
 * level or more, so those inside a scenario sit under its heading.
 */
export function renderMarkdownStorage(src: string, headingShift = 0): string {
  return renderBlocks(src.replaceAll("\r\n", "\n").split("\n"), headingShift);
}

function renderBlocks(lines: string[], shift: number): string {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = line.match(/^```\s*([\w#+.-]*)/);
    if (fence) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) buf.push(lines[i++]!);
      i++; // closing fence (or end of input)
      out.push(codeMacro(buf.join("\n"), fence[1] || undefined));
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = Math.min(6, h[1]!.length + shift);
      out.push(`<h${level}>${renderInlineStorage(h[2]!)}</h${level}>`);
      i++;
      continue;
    }
    if (HR.test(line)) {
      out.push("<hr />");
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) buf.push(lines[i++]!.replace(/^\s*> ?/, ""));
      out.push(`<blockquote>${renderBlocks(buf, shift)}</blockquote>`);
      continue;
    }
    if (listLine(line)) {
      // A run of list items, nested by their indentation as the preview
      // nests them (listRun): an item's own lists go inside it.
      const run = listRun(lines, i, (l) => l);
      const renderList = (list: ListNode): string => {
        const tag = list.ordered ? "ol" : "ul";
        const items = list.items.map((item) => {
          const task = list.ordered ? null : item.line.content.match(TASK_ITEM);
          const text = task
            ? `${task[1] === " " ? "☐" : "☑"} ${renderInlineStorage(task[2]!)}`
            : renderInlineStorage(item.line.content);
          return `<li>${text}${item.lists.map(renderList).join("")}</li>`;
        });
        return `<${tag}>${items.join("")}</${tag}>`;
      };
      out.push(...run.lists.map(renderList));
      i = run.end;
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_DIVIDER.test(lines[i + 1]!)) {
      const headers = tableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim() !== "") rows.push(tableCells(lines[i++]!));
      const head = `<tr>${headers.map((c) => `<th>${renderInlineStorage(c)}</th>`).join("")}</tr>`;
      const body = rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineStorage(c)}</td>`).join("")}</tr>`);
      out.push(`<table><tbody>${head}${body.join("")}</tbody></table>`);
      continue;
    }
    // Paragraph: consecutive plain lines, soft breaks kept (scenario steps
    // are usually one per line without blank lines between them).
    const buf: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== "" && !BLOCK_START.test(lines[i]!)) buf.push(lines[i++]!);
    if (buf.length === 0) buf.push(lines[i++]!);
    out.push(`<p>${buf.map((l) => renderInlineStorage(l)).join("<br />")}</p>`);
  }
  return out.join("");
}

/** The scenarios a page in this scope holds, in the feature's order. */
export function scenariosInScope(feature: Feature, scope: PublishScope): Scenario[] {
  return scope === "published" ? feature.scenarios.filter((s) => s.status === "published") : feature.scenarios;
}

/**
 * A scenario's number as its heading's anchor (specs/external-links/
 * confluence-wiki.feature.md "Each scenario is numbered and can be linked
 * to"): an anchor macro named `S<n>`, and the number as a link to it, so a
 * reader clicks the number to put the scenario's deep link in the address
 * bar. Confluence writes the anchor's fragment itself — page-title-prefixed
 * on Server and Data Center, bare on Cloud — so the link names the anchor
 * rather than a fragment.
 */
function numberAnchor(n: number): string {
  const name = `S${n}`;
  return (
    `<ac:structured-macro ac:name="anchor" ac:schema-version="1"><ac:parameter ac:name="">${name}</ac:parameter></ac:structured-macro>` +
    `<ac:link ac:anchor="${name}"><ac:plain-text-link-body><![CDATA[${name}]]></ac:plain-text-link-body></ac:link>`
  );
}

/** What a page may show beyond the scenarios themselves. */
export interface RenderOptions {
  /**
   * Whether the scenarios are grouped into a green Positive and a red
   * Negative section (specs/ui/scenario-polarity.feature.md) — the "Positive and negative scenarios"
   * setting. Default false: the page is one run of scenarios.
   */
  polarity?: boolean;
  /**
   * The page's layout (./confluenceTemplate.ts): the data repo's own
   * template, or the built-in one when it keeps none. A template with a
   * problem (templateProblem) is the caller's to refuse.
   */
  template?: string;
}

// The colours of the two polarity groups (specs/ui/scenario-polarity
// .feature.md): Atlassian's own green and red, those of its status
// lozenges — so the colour, not a marker on every scenario, says which
// side a scenario is on.
const POLARITY = {
  positive: { polarity: "Positive", polarityColour: "rgb(0,135,90)" },
  negative: { polarity: "Negative", polarityColour: "rgb(222,53,11)" },
} as const;

// What a template may say of a scenario. Its number, a draft aside, is an
// anchor a reader can link to; its status and version are the app's
// bookkeeping, which the built-in template leaves off the page.
function scenarioView(s: Scenario, number: number | null): TemplateView {
  return {
    number: number === null ? "" : numberAnchor(number),
    name: escapeXml(s.name),
    body: s.body.trim() ? renderMarkdownStorage(s.body, 2) : "",
    status: escapeXml(s.status),
    version: String(s.version),
    hasTests: s.tests.length > 0,
    tests: s.tests.map((t) => {
      const ref = parseTestRef(t);
      return { test: testLink(ref.url, ref.name) ?? escapeXml(t) };
    }),
  };
}

/**
 * The feature's Jira tickets, each a link named by its number, in written
 * order and comma-separated; empty when it has none. A ticket whose url is
 * no web address is its number alone.
 */
function jiraTickets(feature: Feature): string {
  return (feature.links ?? [])
    .filter((l) => l.program.trim().toLowerCase() === "jira")
    .map((l) => {
      const href = safeUrl(l.url);
      return href ? link(href, escapeXml(l.ticket)) : escapeXml(l.ticket);
    })
    .join(", ");
}

/**
 * What a feature's page is made of, for its template to lay out: every
 * value escaped, or rendered as storage XHTML here, so the template decides
 * where things go and never what is safe. The scenarios are numbered over
 * the whole feature, so a page of the published ones alone keeps the
 * numbers — and the anchors — the app shows. With `polarity` on they come
 * as a Positive group and then a Negative one, in the feature's order
 * within each, a group with no scenario in scope left out; otherwise as one
 * group that names no polarity.
 */
export function featureView(feature: Feature, scope: PublishScope, polarity = false): TemplateView {
  const inScope = scenariosInScope(feature, scope);
  const numbers = scenarioNumbers(feature.scenarios);
  const view = (s: Scenario) => scenarioView(s, numbers[feature.scenarios.indexOf(s)] ?? null);
  const scenarios = inScope.map(view);
  const groups: TemplateView[] = [];
  if (!polarity) {
    if (scenarios.length > 0) groups.push({ polarity: "", polarityColour: "", scenarios });
  } else {
    for (const negative of [false, true]) {
      const held = inScope.filter((s) => !!s.negative === negative).map(view);
      if (held.length > 0) groups.push({ ...POLARITY[negative ? "negative" : "positive"], scenarios: held });
    }
  }
  return {
    jira: jiraTickets(feature),
    feature: escapeXml(feature.name.trim()),
    description: feature.description.trim() ? renderMarkdownStorage(feature.description, 1) : "",
    noScenarios: scope === "published" ? "No published scenarios yet." : "No scenarios yet.",
    scenarios,
    groups,
  };
}

/**
 * A feature as the body of its Confluence page, laid out by the page's
 * template: the built-in one — its Jira number, its description, then its scenarios, each
 * under its number and name with its steps and its tests — unless the data
 * repo keeps its own.
 */
export function renderFeatureStorage(
  feature: Feature,
  scope: PublishScope,
  { polarity = false, template = DEFAULT_CONFLUENCE_TEMPLATE }: RenderOptions = {},
): string {
  return renderTemplate(template, featureView(feature, scope, polarity));
}
