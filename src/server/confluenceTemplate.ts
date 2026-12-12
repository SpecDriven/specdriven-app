// The layout of a feature's Confluence page, as a template
// (specs/external-links/confluence-wiki.feature.md "The page's layout is a
// template, edited in Settings"): Confluence's storage format — XHTML with
// `ac:` macros — with `{{placeholders}}` the app fills in. The built-in one
// below is the page the app has always written; a data repo may keep its own
// (./confluenceTemplateFile.ts), edited in Settings → Confluence.
//
// The language is a small part of Mustache:
//
//   {{name}}                 a value
//   {{#name}} … {{/name}}    once for each item of a list, or once when the
//                            value is not empty
//   {{^name}} … {{/name}}    when the list or the value is empty
//
// A name is looked up innermost first: a scenario's, then its group's, then
// the page's. There is no raw form: every value arrives escaped, or as
// markup the app rendered (./confluenceStorage.ts), so no template can let a
// feature's text through unescaped.
//
// A line break in the template, with the spaces and tabs around it, is
// layout: it is left out of the page, so a template is written a tag to a
// line and the page still reads as one run of markup. A `<![CDATA[ … ]]>`
// section is the exception — it is kept as written, and nothing in it is a
// placeholder.
//
// Pure, with no imports: Settings checks a template with the same code the
// server does.

/** Where a placeholder can be used: anywhere, or only inside the section that gives it. */
export type PlaceholderScope = "page" | "group" | "scenario" | "test";

/** What a placeholder holds: escaped text, markup the app rendered, a list to repeat over, or yes/no. */
export type PlaceholderKind = "text" | "markup" | "list" | "flag";

export interface TemplatePlaceholder {
  name: string;
  where: PlaceholderScope;
  kind: PlaceholderKind;
  /** What it holds, as Settings says it. */
  holds: string;
}

/** Every placeholder a template may use, in the order Settings lists them. */
export const TEMPLATE_PLACEHOLDERS: readonly TemplatePlaceholder[] = [
  { name: "jira", where: "page", kind: "markup", holds: "the feature's Jira tickets, each a link named by its number, ABC-123; empty when it has none" },
  { name: "feature", where: "page", kind: "text", holds: "the feature's name" },
  { name: "description", where: "page", kind: "markup", holds: "the feature's description" },
  { name: "scenarios", where: "page", kind: "list", holds: "each scenario being published, in the feature's order — inside a group, the group's" },
  { name: "noScenarios", where: "page", kind: "text", holds: "the note for a page with no scenario to show" },
  { name: "groups", where: "page", kind: "list", holds: "the scenarios as one group — or, with “Positive and negative scenarios” on, a Positive group and a Negative one" },
  { name: "polarity", where: "group", kind: "text", holds: "Positive or Negative; empty when the scenarios are not grouped" },
  { name: "polarityColour", where: "group", kind: "text", holds: "the group's colour: green for Positive, red for Negative" },
  { name: "number", where: "scenario", kind: "markup", holds: "the scenario's number, S1, as an anchor a reader can link to; empty for a draft" },
  { name: "name", where: "scenario", kind: "text", holds: "the scenario's name" },
  { name: "body", where: "scenario", kind: "markup", holds: "the scenario's steps" },
  { name: "status", where: "scenario", kind: "text", holds: "draft, proposed or published" },
  { name: "version", where: "scenario", kind: "text", holds: "the scenario's version number" },
  { name: "hasTests", where: "scenario", kind: "flag", holds: "whether the scenario links any test" },
  { name: "tests", where: "scenario", kind: "list", holds: "each test the scenario links" },
  { name: "test", where: "test", kind: "markup", holds: "a link to the test, named after it" },
];

const PLACEHOLDERS = new Map(TEMPLATE_PLACEHOLDERS.map((p) => [p.name, p]));

/** The section that gives each scope its placeholders. */
const SCOPE_SECTION: Record<Exclude<PlaceholderScope, "page">, string> = {
  group: "groups",
  scenario: "scenarios",
  test: "tests",
};

/**
 * The page the app writes when the data repo keeps no template of its own:
 * the feature's Jira number first, when it has one, then the description, a note when there is nothing to show, then the scenarios
 * — each under its number and name, with its steps and its tests — under a
 * coloured Positive or Negative heading when they are grouped.
 */
export const DEFAULT_CONFLUENCE_TEMPLATE = `{{#jira}}
<p><strong>Jira:</strong> {{jira}}</p>
{{/jira}}
{{description}}
{{^scenarios}}
<p><em>{{noScenarios}}</em></p>
{{/scenarios}}
{{#groups}}
{{#polarity}}
<h1><span style="color: {{polarityColour}};">{{polarity}}</span></h1>
{{/polarity}}
{{#scenarios}}
<h2>{{#number}}{{number}} · {{/number}}{{name}}</h2>
{{body}}
{{#hasTests}}
<p><strong>Tests</strong></p>
<ul>
{{#tests}}
<li>{{test}}</li>
{{/tests}}
</ul>
{{/hasTests}}
{{/scenarios}}
{{/groups}}`;

/** How long a template may be. */
export const MAX_TEMPLATE_CHARS = 50_000;

/** Line ends as one kind, and no space around the whole: two templates that read the same compare the same. */
export const tidyTemplate = (text: string): string => text.replace(/\r\n?/g, "\n").trim();

/** Whether a text is the built-in template, or nothing — which stands for it. */
export function isDefaultTemplate(text: string | null | undefined): boolean {
  const tidy = tidyTemplate(text ?? "");
  return tidy === "" || tidy === DEFAULT_CONFLUENCE_TEMPLATE;
}

/** What a placeholder is filled with: text or markup, yes/no, or a list of the views its section repeats over. */
export type TemplateValue = string | boolean | readonly TemplateView[];

/** The values a template is rendered with, by placeholder name. */
export interface TemplateView {
  readonly [name: string]: TemplateValue | undefined;
}

type Node =
  | { kind: "text"; text: string }
  | { kind: "value"; name: string }
  | { kind: "section"; name: string; inverted: boolean; nodes: Node[] };

/** A stretch of the template, by offset: `[start, end)`. */
type Range = readonly [start: number, end: number];

interface Problem {
  at: number;
  message: string;
}

interface Parsed {
  nodes: Node[];
  /** The first thing wrong with the placeholders, if anything. */
  problem: Problem | null;
  /**
   * The template with its placeholders blanked out, offset for offset: a
   * value as `x`s, a section's own tags as spaces. What is left is the
   * markup the template itself writes.
   */
  markup: string;
  /** Each section: its name, and the stretch between its tags. */
  sections: { name: string; inner: Range }[];
  /** Each value placeholder that holds markup. */
  markupValues: { name: string; at: number }[];
}

// A CDATA section whole (or to the end, when it is never closed), a
// placeholder, or a `{{` that starts none.
const TOKEN = /<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|\{\{[ \t]*([#^/]?)[ \t]*([A-Za-z][A-Za-z0-9]*)[ \t]*\}\}|\{\{/g;

/** A line break with the spaces and tabs around it: layout, not part of the page. */
const LAYOUT = /[ \t]*\n[ \t]*/g;

const tag = (name: string, sigil = "") => `{{${sigil}${name}}}`;

function parse(template: string): Parsed {
  const root: Node[] = [];
  const open: { name: string; inverted: boolean; nodes: Node[]; at: number; innerStart: number }[] = [];
  const sections: Parsed["sections"] = [];
  const markupValues: Parsed["markupValues"] = [];
  const masked: string[] = [];
  let problem: Problem | null = null;
  const fail = (at: number, message: string) => {
    problem ??= { at, message };
  };
  const nodes = () => open.at(-1)?.nodes ?? root;
  const text = (literal: string, verbatim = false) => {
    masked.push(literal);
    const kept = verbatim ? literal : literal.replace(LAYOUT, "");
    if (kept) nodes().push({ kind: "text", text: kept });
  };
  /** Whether the section that gives `scope` its placeholders is open. */
  const inScope = (scope: PlaceholderScope) =>
    scope === "page" || open.some((s) => !s.inverted && s.name === SCOPE_SECTION[scope]);

  let last = 0;
  for (const m of template.matchAll(TOKEN)) {
    const at = m.index;
    text(template.slice(last, at));
    last = at + m[0].length;
    if (m[0].startsWith("<![CDATA[")) {
      text(m[0], true);
      continue;
    }
    const name = m[2];
    if (name === undefined) {
      fail(at, "{{ starts no placeholder — a placeholder is a name in double braces, like {{name}}");
      text(m[0], true);
      continue;
    }
    const sigil = m[1]!;
    const known = PLACEHOLDERS.get(name);
    if (!known) fail(at, `${tag(name, sigil)} is not a placeholder`);
    if (sigil === "/") {
      masked.push(" ".repeat(m[0].length));
      const section = open.at(-1);
      if (!section) {
        fail(at, `${tag(name, "/")} closes nothing`);
      } else if (section.name !== name) {
        fail(at, `${tag(name, "/")} closes ${tag(section.name, section.inverted ? "^" : "#")}, which wants ${tag(section.name, "/")}`);
      } else {
        open.pop();
        sections.push({ name, inner: [section.innerStart, at] });
      }
      continue;
    }
    if (known && !inScope(known.where)) {
      const giver = SCOPE_SECTION[known.where as Exclude<PlaceholderScope, "page">];
      fail(at, `${tag(name, sigil)} belongs inside ${tag(giver, "#")} … ${tag(giver, "/")}`);
    }
    if (sigil === "") {
      masked.push("x".repeat(m[0].length));
      if (known?.kind === "markup") markupValues.push({ name, at });
      nodes().push({ kind: "value", name });
      continue;
    }
    masked.push(" ".repeat(m[0].length));
    const section: Node = { kind: "section", name, inverted: sigil === "^", nodes: [] };
    nodes().push(section);
    open.push({ name, inverted: section.inverted, nodes: section.nodes, at, innerStart: last });
  }
  text(template.slice(last));
  const unclosed = open.at(-1);
  if (unclosed) {
    fail(unclosed.at, `${tag(unclosed.name, unclosed.inverted ? "^" : "#")} is never closed — add ${tag(unclosed.name, "/")}`);
  }
  return { nodes: root, problem, markup: masked.join(""), sections, markupValues };
}

const empty = (value: TemplateValue | undefined) =>
  value === undefined || value === false || value === "" || (Array.isArray(value) && value.length === 0);

function renderNodes(nodes: readonly Node[], views: readonly TemplateView[]): string {
  const lookup = (name: string) => {
    for (let i = views.length - 1; i >= 0; i--) {
      const value = views[i]![name];
      if (value !== undefined) return value;
    }
    return undefined;
  };
  let out = "";
  for (const node of nodes) {
    if (node.kind === "text") {
      out += node.text;
      continue;
    }
    const value = lookup(node.name);
    if (node.kind === "value") {
      if (typeof value === "string") out += value;
      continue;
    }
    if (node.inverted) {
      if (empty(value)) out += renderNodes(node.nodes, views);
    } else if (typeof value === "object") {
      for (const item of value) out += renderNodes(node.nodes, [...views, item]);
    } else if (!empty(value)) {
      out += renderNodes(node.nodes, views);
    }
  }
  return out;
}

/**
 * A template filled in. It never throws: a placeholder the view has nothing
 * for is left out, and a template with a problem (templateProblem) is
 * rendered as far as it reads — callers check it first.
 */
export function renderTemplate(template: string, view: TemplateView): string {
  return renderNodes(parse(tidyTemplate(template)).nodes, [view]);
}

const OPEN_TAG = /<([A-Za-z][\w:.-]*)(?:\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*(\/?)>/y;
const CLOSE_TAG = /<\/([A-Za-z][\w:.-]*)\s*>/y;
const ENTITY = /&(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/y;
const BARE_AMP = /&(?!(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);)/;
/** Tags HTML leaves open, which the storage format wants closed in place: `<br />`. */
const STANDS_ALONE = /^(?:br|hr|img|col|input|meta|link)$/i;

/**
 * Whether a stretch of markup is whole: every tag it opens is closed in it,
 * in order, and every `<` and `&` is part of a tag, a comment, a CDATA
 * section or an entity — what Confluence asks of a page. `within` names the
 * section the stretch is the inside of, for the message. Also answers where
 * the tags are.
 */
function checkMarkup(markup: string, [from, to]: Range, within: string | null): { problem: Problem | null; tags: Range[] } {
  const tags: Range[] = [];
  const open: { name: string; at: number }[] = [];
  const done = (problem: Problem | null) => ({ problem, tags });
  const whole = within ? ` — the inside of ${tag(within, "#")} must hold whole tags` : "";
  let i = from;
  while (i < to) {
    const c = markup[i];
    if (c === "&") {
      ENTITY.lastIndex = i;
      const entity = ENTITY.exec(markup);
      if (!entity) return done({ at: i, message: "a bare & — write &amp;" });
      i += entity[0].length;
      continue;
    }
    if (c !== "<") {
      i++;
      continue;
    }
    if (markup.startsWith("<![CDATA[", i)) {
      const end = markup.indexOf("]]>", i);
      if (end < 0 || end + 3 > to) return done({ at: i, message: "<![CDATA[ is never closed — add ]]>" });
      i = end + 3;
      continue;
    }
    if (markup.startsWith("<!--", i)) {
      const end = markup.indexOf("-->", i);
      if (end < 0 || end + 3 > to) return done({ at: i, message: "<!-- is never closed — add -->" });
      i = end + 3;
      continue;
    }
    CLOSE_TAG.lastIndex = i;
    const close = CLOSE_TAG.exec(markup);
    if (close && i + close[0].length <= to) {
      const opened = open.pop();
      if (!opened) {
        return done({ at: i, message: within ? `</${close[1]}> closes a tag opened outside${whole}` : `</${close[1]}> closes nothing` });
      }
      if (opened.name !== close[1]) {
        if (STANDS_ALONE.test(opened.name)) {
          return done({ at: opened.at, message: `<${opened.name}> is never closed — write <${opened.name} />` });
        }
        return done({ at: i, message: `</${close[1]}> closes <${opened.name}>, which wants </${opened.name}>` });
      }
      tags.push([i, i + close[0].length]);
      i += close[0].length;
      continue;
    }
    OPEN_TAG.lastIndex = i;
    const opening = OPEN_TAG.exec(markup);
    if (!opening || i + opening[0].length > to) {
      return done({ at: i, message: "a < that starts no tag — write &lt;, or check the tag's attributes are quoted" });
    }
    const amp = BARE_AMP.exec(opening[0]);
    if (amp) return done({ at: i + amp.index, message: "a bare & — write &amp;" });
    if (opening[2] !== "/") open.push({ name: opening[1]!, at: i });
    tags.push([i, i + opening[0].length]);
    i += opening[0].length;
  }
  const unclosed = open.at(-1);
  if (unclosed) {
    const alone = STANDS_ALONE.test(unclosed.name) ? ` — write <${unclosed.name} />` : whole;
    return done({ at: unclosed.at, message: `<${unclosed.name}> is never closed${alone}` });
  }
  return done(null);
}

/**
 * Why a text cannot be the page's template, or null when it can: the first
 * thing wrong, with the line it is on. Nothing — an empty text — stands for
 * the built-in template, and is fine.
 */
export function templateProblem(text: string): string | null {
  // Line ends as one kind, but nothing trimmed: the line named is the line
  // the user sees.
  const template = text.replace(/\r\n?/g, "\n");
  if (tidyTemplate(template).length > MAX_TEMPLATE_CHARS) {
    return `The template is too long: ${tidyTemplate(template).length.toLocaleString("en-US")} characters, and at most ${MAX_TEMPLATE_CHARS.toLocaleString("en-US")} fit`;
  }
  const said = ({ at, message }: Problem) => `Line ${template.slice(0, at).split("\n").length}: ${message}`;
  const parsed = parse(template);
  if (parsed.problem) return said(parsed.problem);
  const { markup } = parsed;
  const page = checkMarkup(markup, [0, markup.length], null);
  if (page.problem) return said(page.problem);
  for (const section of parsed.sections) {
    const inside = checkMarkup(markup, section.inner, section.name);
    if (inside.problem) return said(inside.problem);
  }
  for (const value of parsed.markupValues) {
    if (page.tags.some(([start, end]) => value.at > start && value.at < end)) {
      return said({ at: value.at, message: `${tag(value.name)} holds markup, so it cannot sit inside a tag` });
    }
  }
  // The page's attachments are the images its feature shows: the publish
  // uploads those, and would look in vain for one the template names.
  const attachment = /<ri:attachment\b/.exec(markup);
  if (attachment) {
    return said({ at: attachment.index, message: "a template cannot show an attachment — show an image by its url, with <ri:url ri:value=\"…\" />" });
  }
  return null;
}
