// Find in the text (specs/editor/common-editor.feature.md "Find in the
// text"): where a query occurs in a string. Pure, so the source pane
// (findSource.ts), the rendered preview (findDom.ts) and the bar's count
// (FindBar.tsx) all agree on what a match is.

export interface Match {
  from: number;
  to: number;
}

/**
 * The query as a pattern: the words as typed, whatever their case, with any
 * run of white space standing for any other — so a phrase is found across a
 * line break, as a browser's own Find finds it.
 */
export function findPattern(query: string): RegExp | null {
  if (!query) return null;
  const source = query
    .split(/(\s+)/)
    .map((part, i) => (i % 2 === 1 ? "\\s+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(source, "gi");
}

/** Every occurrence of the query, in order, none overlapping another. */
export function findMatches(text: string, query: string): Match[] {
  const re = findPattern(query);
  if (!re) return [];
  const out: Match[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0].length === 0) break;
    out.push({ from: m.index, to: m.index + m[0].length });
  }
  return out;
}

/**
 * The match a search starts on: the first at or after `offset` — the caret —
 * and the first of all when none follows it.
 */
export function firstFrom(matches: Match[], offset: number): number {
  const i = matches.findIndex((m) => m.from >= offset);
  return i < 0 ? 0 : i;
}

/**
 * The bar counts steps, forward and back, without knowing how many matches
 * there are; this is the match a count lands on, going round at either end.
 */
export function wrapIndex(index: number, count: number): number {
  return count > 0 ? ((index % count) + count) % count : 0;
}
