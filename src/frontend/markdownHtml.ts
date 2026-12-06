// The HTML a markdown file of a code repository carries (specs/app/
// project-plugin.feature.md "HTML in a markdown file is rendered"): a README
// centres its logo with `<p align="center">`, folds a section into
// `<details>`, lays badges out in a `<table>`. This module reads that HTML
// into a tree — tolerant of what people write: tags never closed, closed
// twice, or closed by the next one — and says which lines start an HTML
// block. It builds nothing for the screen: ./markdown.tsx renders the tree
// as React elements, tag by tag from a list of its own, so nothing the file
// says is ever handed to the browser as markup. Pure and DOM-free.

/** Tags with no content and no closing tag. */
const HTML_VOID = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

/** Tags left out with everything inside them: scripts, styles, embedded documents. */
const DROPPED = new Set([
  "script", "style", "template", "iframe", "object", "svg", "math", "noscript", "head", "title", "textarea",
  "select", "canvas", "audio", "video", "form", "button", "dialog",
]);

/** Tags a line starts an HTML block with, as CommonMark lists them. */
export const HTML_BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "caption", "center", "col", "colgroup", "dd", "details", "dialog",
  "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "li", "main", "menu", "nav", "ol", "p", "pre", "script", "section", "style", "summary", "table",
  "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);

/** The tags rendered as themselves; any other is left out and its content shown in its place. */
export const HTML_TAGS = new Set([
  ...["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "ul", "ol", "li", "dl", "dt", "dd", "hr", "br", "wbr"],
  ...["table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "details", "summary", "figure", "figcaption"],
  ...["em", "strong", "b", "i", "u", "s", "del", "ins", "code", "kbd", "samp", "var", "sub", "sup", "mark", "small", "span", "q", "cite", "abbr"],
]);

/** Tags shown as another: the old ones, and the sectioning ones the preview has no styles for. */
export const HTML_AS: Record<string, string> = {
  center: "div",
  section: "div",
  article: "div",
  header: "div",
  footer: "div",
  nav: "div",
  aside: "div",
  main: "div",
  address: "div",
  strike: "del",
  tt: "code",
  font: "span",
};

/** Every tag the tree holds: the rendered ones, a link and an image. Any other is passed over, its content kept. */
const KEPT = new Set([...HTML_TAGS, ...Object.keys(HTML_AS), "a", "img"]);

const NAME = "[a-zA-Z][a-zA-Z0-9-]*";
const ATTRS = `(?:\\s+[^\\s"'<>/=]+(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'<>\`=]+))?)*`;
/** A comment, or an opening or closing tag. */
const TAG = `<!--[\\s\\S]*?(?:-->|$)|<(?<close>/?)(?<name>${NAME})(?<attrs>${ATTRS})\\s*(?<self>/?)>`;
/** In a line of prose: a code span and an `<img>` are the markdown's own, and stay text. */
const PROSE = `(?<tick>\`+)[\\s\\S]+?\\k<tick>|<img\\s[^<>]*>|${TAG}`;

const BLOCK_OPEN = new RegExp(`^ {0,3}</?(?:${[...HTML_BLOCK_TAGS].join("|")})(?:\\s|/?>|$)`, "i");
const COMMENT_OPEN = /^ {0,3}<!--/;
/** A line that is one tag and nothing else — or the first line of a tag written over several. */
const LONE_TAG = new RegExp(`^ {0,3}(?:</?${NAME}${ATTRS}\\s*/?>\\s*$|<${NAME}\\s*$)`);

/**
 * Whether a line starts an HTML block: a block-level tag, a comment, or a
 * line that is a single tag. Only the first two end a paragraph they follow
 * (`interrupting`), as in CommonMark.
 */
export function htmlBlockStart(line: string, interrupting = false): boolean {
  return BLOCK_OPEN.test(line) || COMMENT_OPEN.test(line) || (!interrupting && LONE_TAG.test(line));
}

const ATTR = /([a-zA-Z_:][a-zA-Z0-9_:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/g;

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™",
  mdash: "—", ndash: "–", hellip: "…", middot: "·", bull: "•", laquo: "«", raquo: "»", times: "×", deg: "°",
  larr: "←", rarr: "→", uarr: "↑", darr: "↓", check: "✓", cross: "✗", hearts: "♥", star: "☆", starf: "★",
};

/** Text with its character references read: `&amp;`, `&#39;`, `&#x2014;`. An unknown one stays as written. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,10});/gi, (whole, ref: string) => {
    if (ref[0] !== "#") return ENTITIES[ref] ?? ENTITIES[ref.toLowerCase()] ?? whole;
    const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

/** A tag's attributes, names in lower case; one with no value is "". */
function htmlAttrs(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of source.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase();
    if (!(name in out)) out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

export interface HtmlElement<L> {
  kind: "element";
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode<L>[];
  /** The tag as written, and where it sits in the source. */
  raw: string;
  at: number;
}

export type HtmlNode<L> =
  | { kind: "text"; text: string; at: number }
  /** Markdown between two HTML blocks, inside an element still open: lines of the caller's. */
  | { kind: "markdown"; lines: L[] }
  | HtmlElement<L>;

/**
 * The tree of some HTML, built as it is fed: block by block, with the
 * markdown between two blocks placed inside whichever element is still open
 * — `<details>`, a blank line, a list, `</details>`.
 */
export class HtmlTree<L = never> {
  readonly root: HtmlNode<L>[] = [];
  /** Tags and comments read so far; 0 says the text held no HTML. */
  tags = 0;
  private stack: HtmlElement<L>[] = [];
  private dropping: string | null = null;

  /** Whether an element is still waiting for its closing tag. */
  get open(): boolean {
    return this.stack.length > 0 || this.dropping !== null;
  }

  /** Whether what follows is the element's own text whatever it looks like: inside `<pre>`, or a dropped tag. */
  get raw(): boolean {
    return this.dropping !== null || this.stack.some((e) => e.tag === "pre");
  }

  /** Read `html`, which starts at offset `at` of the source. In `prose`, code spans and images stay text. */
  feed(html: string, at: number, prose = false): void {
    const re = new RegExp(prose ? PROSE : TAG, "g");
    let textFrom = 0;
    const flush = (to: number) => {
      if (to > textFrom) this.append({ kind: "text", text: html.slice(textFrom, to), at: at + textFrom });
    };
    for (let m = re.exec(html); m; m = re.exec(html)) {
      const comment = m[0].startsWith("<!--");
      if (!comment && m.groups!.name === undefined) continue; // a code span or an image: text
      flush(m.index);
      textFrom = m.index + m[0].length;
      this.tags++;
      if (comment) continue;
      const g = m.groups!;
      this.tag(g.close === "/", g.name!.toLowerCase(), g.attrs ?? "", g.self === "/", m[0], at + m.index);
    }
    flush(html.length);
  }

  /** Markdown lines between two HTML blocks: content of the innermost open element. */
  markdown(lines: L[]): void {
    // A paragraph nobody closed ends here, as a browser ends it at the next block.
    while (this.stack.at(-1)?.tag === "p") this.stack.pop();
    this.append({ kind: "markdown", lines });
  }

  private append(node: HtmlNode<L>): void {
    if (this.dropping !== null) return;
    (this.stack.at(-1)?.children ?? this.root).push(node);
  }

  private tag(close: boolean, name: string, attrs: string, self: boolean, raw: string, at: number): void {
    if (this.dropping !== null) {
      if (close && name === this.dropping) this.dropping = null;
      return;
    }
    if (close) {
      // Closes the nearest element of that name, and whatever was left open inside it.
      const i = this.stack.findLastIndex((e) => e.tag === name);
      if (i >= 0) this.stack.length = i;
      return;
    }
    if (DROPPED.has(name)) {
      if (!self) this.dropping = name;
      return;
    }
    // `<picture>`, `List<String>` in prose: no element, and nothing waits for its end.
    if (!KEPT.has(name)) return;
    // Tags that end the one before them, as a browser reads them.
    const top = () => this.stack.at(-1)?.tag ?? "";
    if (name === "li" && top() === "li") this.stack.pop();
    else if (name === "tr") while (["td", "th", "tr"].includes(top())) this.stack.pop();
    else if ((name === "td" || name === "th") && (top() === "td" || top() === "th")) this.stack.pop();
    else if ((name === "dt" || name === "dd") && (top() === "dt" || top() === "dd")) this.stack.pop();
    else if (HTML_BLOCK_TAGS.has(name) && top() === "p") this.stack.pop();
    const el: HtmlElement<L> = { kind: "element", tag: name, attrs: htmlAttrs(attrs), children: [], raw, at };
    this.append(el);
    if (!HTML_VOID.has(name) && !self) this.stack.push(el);
  }
}
