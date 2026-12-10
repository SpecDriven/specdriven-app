// How the app's search ranks and quotes (specs/app/search.feature.md), apart
// from what it reads: the fields a document is indexed by, the weight of a
// name over a body, and the snippet a hit shows. Pure, so the specs MCP
// server (src/mcp/specsServer.ts) searches by the same rules without
// reaching the storage core the app's own index reads through.

/** The fields a search document is indexed by. */
export const SEARCH_FIELDS = ["name", "text", "attrs"] as const;

/** A name outweighs attributes, attributes a body; prefixes and near spellings count. */
export const SEARCH_OPTIONS = { boost: { name: 3, attrs: 2 }, prefix: true, fuzzy: 0.2 };

const SNIPPET_LEN = 180;

/**
 * A ~180-char window of `text` around the first occurrence of any matched
 * term, whitespace-collapsed, ellipsized on cut edges, with the left edge
 * snapped forward to a word start. When no term occurs in the text (the
 * match was on the name field), the head of the text serves as context.
 */
export function makeSnippet(text: string, terms: string[]): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const lower = collapsed.toLowerCase();
  let hit = -1;
  for (const term of terms) {
    const at = lower.indexOf(term.toLowerCase());
    if (at !== -1 && (hit === -1 || at < hit)) hit = at;
  }
  if (hit === -1) {
    return collapsed.length <= SNIPPET_LEN ? collapsed : `${collapsed.slice(0, SNIPPET_LEN)}…`;
  }
  let start = Math.max(0, hit - Math.floor(SNIPPET_LEN / 3));
  if (start > 0) {
    const space = collapsed.indexOf(" ", start);
    if (space !== -1 && space < hit) start = space + 1;
  }
  const end = Math.min(collapsed.length, start + SNIPPET_LEN);
  const head = start > 0 ? "…" : "";
  const tail = end < collapsed.length ? "…" : "";
  return `${head}${collapsed.slice(start, end).trim()}${tail}`;
}

/**
 * The snippet around the first match in the text; a hit only its attributes
 * matched shows their line instead, so the result says why it is there.
 */
export function snippetOf(text: string, attrs: string | undefined, terms: string[]): string {
  const lower = text.toLowerCase();
  if (attrs && !terms.some((t) => lower.includes(t.toLowerCase()))) {
    const inAttrs = attrs.toLowerCase();
    if (terms.some((t) => inAttrs.includes(t.toLowerCase()))) return makeSnippet(attrs, terms);
  }
  return makeSnippet(text, terms);
}
