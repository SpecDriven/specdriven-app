// The markdown the app renders, as patterns: shared by the React preview
// (./markdown.tsx) and the Confluence page renderer
// (src/server/confluenceStorage.ts), so a feature reads the same in both.
// Pure and DOM-free.

import { TEST_REF_RE } from "./testref";
import { WEB_URL_RE } from "./weblinks";

/** Only these destinations are allowed for links and images. */
export function safeUrl(url: string): string | null {
  return /^(https?:|mailto:|#|\/|\.\/|\.\.\/)/i.test(url.trim()) ? url.trim() : null;
}

/** Every inline construct, one named group per kind; the first match wins. */
export const INLINE = new RegExp(
  [
    "(?<tick>`+)(?<code>.+?)\\k<tick>",
    "<(?<angle>https?://[^\\s<>]+)>",
    `(?<!\\w)(?<web>${WEB_URL_RE.source})`,
    "(?<bmark>\\*\\*|__)(?<bold>.+?)\\k<bmark>",
    "\\*(?<star>[^*]+?)\\*",
    "(?<!\\w)_(?<under>[^_]+?)_(?!\\w)",
    "~~(?<strike>.+?)~~",
    // Colored or highlighted text (specs/editor/common-editor.feature.md
    // "Font color", "Highlight"): the HTML every markdown tool reads, since
    // markdown has neither of its own. Only `color` and `background-color`
    // are read off the style; see spanStyle.
    `<span\\s+style\\s*=\\s*(?<cq>["'])(?<style>[^"'<>]*?)\\k<cq>\\s*>(?<colored>.*?)</span>`,
    "!\\[(?<alt>[^\\]]*)\\]\\((?<src>[^)]+)\\)",
    "<img\\s+(?<tag>[^<>]*)>",
    TEST_REF_RE.source.replace("(?<url>", "(?<test>").replace("(?<name>", "(?<testname>"),
    "\\[(?<text>[^\\]]+)\\]\\((?<href>[^)]+)\\)",
  ].join("|"),
);

/**
 * A text color as a style may carry it: a hex color, a named one, or an
 * rgb()/hsl() call — never anything that could close the attribute or the
 * declaration. Null for anything else, which then renders uncolored.
 */
export function safeColor(color: string): string | null {
  const c = color.trim();
  return /^(#[0-9a-f]{3,8}|[a-z]{3,24}|(rgb|hsl)a?\([\d\s.,%/]+\))$/i.test(c) ? c : null;
}

/** What a styled span may carry: a text color, a highlight behind it, or both. */
export interface SpanStyle {
  color?: string;
  background?: string;
}

/**
 * The color and the highlight a span's style sets — each only if it is a
 * color safeColor accepts; every other declaration is passed over, so a
 * style can set nothing but those two.
 */
export function spanStyle(style: string): SpanStyle {
  const out: SpanStyle = {};
  for (const decl of style.split(";")) {
    const at = decl.indexOf(":");
    if (at < 0) continue;
    const prop = decl.slice(0, at).trim().toLowerCase();
    const value = safeColor(decl.slice(at + 1));
    if (!value) continue;
    if (prop === "color") out.color = value;
    else if (prop === "background-color" || prop === "background") out.background = value;
  }
  return out;
}

/** The declarations of a span's style, `color: …; background-color: …`, whichever are set. */
export function spanStyleDeclarations(style: SpanStyle): string[] {
  const out: string[] = [];
  if (style.color) out.push(`color: ${style.color}`);
  if (style.background) out.push(`background-color: ${style.background}`);
  return out;
}

// ---- Block syntax ----

export const TASK_ITEM = /^\[([ xX])\]\s+(.*)$/;
export const HR = /^ {0,3}(-{3,}|\*{3,}|_{3,})\s*$/;
export const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
/** A line that starts a block other than a paragraph, ending the paragraph before it. */
export const BLOCK_START = /^(#{1,6}\s|```|\s*>|\s*[-*+]\s|\s*\d+[.)]\s)/;

// ---- Lists, nested by indentation ----
//
// A list item indented further than the item above it is that item's own
// list (specs/editor/common-editor.feature.md "Tab indents a list item"):
// two columns or more count, so both a child at its parent's text (`- ` then
// two spaces, `1. ` then three) and the two spaces per level an import
// writes nest. One reading for the preview, the Confluence renderer and the
// editor's Tab, so all three agree on which item is under which.

const LIST_LINE = /^([ \t]*)([-*+]|\d+[.)])(\s+)(.*)$/;

/** A list item's line, taken apart. */
export interface ListLine {
  /** The whitespace before the marker, in characters. */
  lead: number;
  /** The same in columns: a tab counts as four. */
  indent: number;
  ordered: boolean;
  /** The marker as written: `-`, `*`, `+`, `3.` or `3)`. */
  marker: string;
  content: string;
}

/** The line as a list item, or null for any other line (a rule included). */
export function listLine(text: string): ListLine | null {
  const m = LIST_LINE.exec(text);
  if (!m || HR.test(text)) return null;
  const lead = m[1]!;
  let indent = 0;
  for (const ch of lead) indent += ch === "\t" ? 4 : 1;
  return { lead: lead.length, indent, ordered: /\d/.test(m[2]!), marker: m[2]!, content: m[4]! };
}

/**
 * For a run of list items, by their indents: the item each one is nested
 * under, as its place in the run, or -1 at the top. An item nests under the
 * one above it when it sits two columns or more to its right; one further
 * left goes back out to the level it lines up with.
 */
export function listParents(indents: readonly number[]): number[] {
  const parents: number[] = [];
  // The open levels, outermost first: each one's indent, the item its
  // items are under, and the last item it took.
  const stack: { indent: number; parent: number; last: number }[] = [];
  indents.forEach((n, i) => {
    while (stack.length > 1 && n < stack[stack.length - 1]!.indent) stack.pop();
    const top = stack[stack.length - 1];
    if (!top) stack.push({ indent: n, parent: -1, last: i });
    else if (n >= top.indent + 2) stack.push({ indent: n, parent: top.last, last: i });
    else {
      // The same level; an outermost item further left than the first one
      // moves the level's edge out to itself.
      if (n < top.indent) top.indent = n;
      top.last = i;
    }
    parents.push(stack[stack.length - 1]!.parent);
  });
  return parents;
}

/** One list: its items in order, each with the lists nested under it. */
export interface ListNode {
  ordered: boolean;
  items: ListItemNode[];
}

export interface ListItemNode {
  /** The item's line, as its index among the lines given. */
  index: number;
  line: ListLine;
  lists: ListNode[];
}

/**
 * The lists in the run of list items starting at line `from`, and the line
 * after the run. Bullets and numbers at the same level are separate lists,
 * one after the other.
 */
export function listRun<T>(
  lines: readonly T[],
  from: number,
  text: (line: T) => string,
): { lists: ListNode[]; end: number } {
  const items: ListItemNode[] = [];
  let end = from;
  for (; end < lines.length; end++) {
    const line = listLine(text(lines[end]!));
    if (!line) break;
    items.push({ index: end, line, lists: [] });
  }
  const parents = listParents(items.map((item) => item.line.indent));
  const lists: ListNode[] = [];
  items.forEach((item, i) => {
    const into = parents[i]! < 0 ? lists : items[parents[i]!]!.lists;
    const last = into[into.length - 1];
    if (last && last.ordered === item.line.ordered) last.items.push(item);
    else into.push({ ordered: item.line.ordered, items: [item] });
  });
  return { lists, end };
}

// ---- The <img> tag: its attributes, read and written ----

/** `name="value"`, `name='value'` or `name=value`, as attributes are written. */
const ATTR = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+))/g;

const ENTITIES: Record<string, string> = {
  quot: '"',
  apos: "'",
  "#39": "'",
  lt: "<",
  gt: ">",
  amp: "&",
};

function decodeAttr(value: string): string {
  return value.replace(/&(quot|apos|#39|lt|gt|amp);/g, (_, e: string) => ENTITIES[e]!);
}

export function encodeAttr(value: string): string {
  return value.replace(/[&"<>]/g, (c) => `&${{ "&": "amp", '"': "quot", "<": "lt", ">": "gt" }[c]};`);
}

export interface ImageAttrs {
  src?: string;
  alt?: string;
  width?: string;
  height?: string;
}

/** The attributes honoured, off the inside of an `<img …>` tag. */
export function imageTagAttrs(tag: string): ImageAttrs {
  const a: Record<string, string> = {};
  for (const m of tag.matchAll(ATTR)) a[m[1]!.toLowerCase()] = decodeAttr(m[2] ?? m[3] ?? m[4] ?? "");
  return { src: a.src, alt: a.alt, width: a.width, height: a.height };
}
