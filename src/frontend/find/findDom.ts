// Find in rendered text (specs/editor/common-editor.feature.md "Find in the
// text"): the Preview tab, where the text is React's and must stay as React
// made it. The matches are DOM ranges over the text as it reads — a phrase
// is found across the bold, the link or the code it runs through — painted
// with the CSS Custom Highlight API, which colours ranges without adding a
// node. Where a browser has no such API the matches are still counted and
// scrolled to.

import { findPattern } from "./findText";

/** Elements that run inside a line of text; everything else ends a run. */
const INLINE = new Set([
  "A",
  "ABBR",
  "B",
  "CODE",
  "DEL",
  "EM",
  "I",
  "INS",
  "KBD",
  "MARK",
  "S",
  "SMALL",
  "SPAN",
  "STRONG",
  "SUB",
  "SUP",
  "U",
]);

/** Controls drawn over the text (a table's Edit, an image's handle) are not the text. */
const NOT_TEXT = "button, input, select, textarea, script, style, [aria-hidden='true']";

/** The block a text node reads in: its nearest ancestor that is not inline. */
function blockOf(node: Node, root: Node): Node {
  let el = node.parentNode;
  while (el && el !== root && INLINE.has((el as Element).tagName ?? "")) el = el.parentNode;
  return el ?? root;
}

/**
 * Every occurrence of the query in the text under `root`, in reading order.
 * A match may run through inline elements but never from one block into the
 * next: the end of a heading and the start of the paragraph under it are not
 * a word.
 */
export function findRanges(root: HTMLElement, query: string): Range[] {
  const re = findPattern(query);
  if (!re) return [];
  const doc = root.ownerDocument;
  // Elements and text: a <br> ends a run as a block does.
  const walker = doc.createTreeWalker(root, 0x1 | 0x4);
  const out: Range[] = [];
  let run: Text[] = [];
  let block: Node | null = null;
  const flush = () => {
    const nodes = run;
    run = [];
    if (nodes.length === 0) return;
    const text = nodes.map((n) => n.data).join("");
    re.lastIndex = 0;
    let at = 0; // the node holding the next match's start
    let before = 0; // the text before that node
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0].length === 0) break;
      const from = m.index;
      const to = from + m[0].length;
      while (before + nodes[at]!.data.length <= from) before += nodes[at++]!.data.length;
      let end = at;
      let beforeEnd = before;
      while (beforeEnd + nodes[end]!.data.length < to) beforeEnd += nodes[end++]!.data.length;
      const range = doc.createRange();
      range.setStart(nodes[at]!, from - before);
      range.setEnd(nodes[end]!, to - beforeEnd);
      out.push(range);
    }
  };
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 1) {
      if ((n as Element).tagName === "BR") flush();
      continue;
    }
    if (n.parentElement?.closest(NOT_TEXT)) continue;
    const b = blockOf(n, root);
    if (b !== block) {
      flush();
      block = b;
    }
    run.push(n as Text);
  }
  flush();
  return out;
}

const ALL = "sd-find";
const CURRENT = "sd-find-current";
const STYLE_ID = "sd-find-style";

interface HighlightSet {
  add(range: Range): void;
  priority: number;
}
interface HighlightApi {
  highlights: { set(name: string, value: HighlightSet): void; delete(name: string): void };
  Highlight: new () => HighlightSet;
}

function highlightApi(): HighlightApi | null {
  const g = globalThis as unknown as {
    CSS?: { highlights?: HighlightApi["highlights"] };
    Highlight?: HighlightApi["Highlight"];
  };
  return g.CSS?.highlights && g.Highlight ? { highlights: g.CSS.highlights, Highlight: g.Highlight } : null;
}

// The rules are added here rather than in index.css: the stylesheet's
// bundler does not know ::highlight() and warns on every build.
function ensureStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent =
    `::highlight(${ALL}) { background-color: var(--accent-mark); }\n` +
    `::highlight(${CURRENT}) { background-color: var(--accent); color: var(--on-accent); }`;
  doc.head.append(style);
}

/** Paint the matches, the current one apart. One set at a time: a page has one find bar. */
export function paintRanges(ranges: Range[], current: number): void {
  const api = highlightApi();
  if (!api) return;
  const first = ranges[0];
  if (first) ensureStyle(first.startContainer.ownerDocument!);
  const all = new api.Highlight();
  for (const r of ranges) all.add(r);
  api.highlights.set(ALL, all);
  const one = new api.Highlight();
  one.priority = 1;
  if (ranges[current]) one.add(ranges[current]);
  api.highlights.set(CURRENT, one);
}

export function clearRanges(): void {
  const api = highlightApi();
  api?.highlights.delete(ALL);
  api?.highlights.delete(CURRENT);
}

/**
 * Bring a match into view: a third of the way down its pane when the pane
 * scrolls, as a search hit lands (specs/app/search.feature.md), and then
 * into the window when the pane itself is partly off it. A match already
 * showing is left where it is.
 */
export function revealRange(range: Range, pane: HTMLElement): void {
  const r = range.getBoundingClientRect();
  // No layout (a test's DOM): nowhere to scroll to.
  if (r.width === 0 && r.height === 0) return;
  const p = pane.getBoundingClientRect();
  if (r.top < p.top || r.bottom > p.bottom) pane.scrollTop += r.top - p.top - pane.clientHeight / 3;
  const shown = range.getBoundingClientRect();
  const height = pane.ownerDocument.defaultView?.innerHeight ?? 0;
  if (shown.top < 0 || shown.bottom > height)
    range.startContainer.parentElement?.scrollIntoView({ block: "nearest" });
}
