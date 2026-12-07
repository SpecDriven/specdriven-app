// Tab and Shift+Tab on a list item in the Markdown editor's source pane
// (specs/editor/common-editor.feature.md "Tab indents a list item"): the
// edits that nest the selected items one level deeper, or bring them one
// level back out. Pure and DOM-free; src/frontend/SourceEditor.tsx binds the
// keys and applies the edits.
//
// An item nests under the item above it at its own level, so the first item
// of a list has nowhere to go; the items nested under a moved item move with
// it. Which item is under which is read the way the preview reads it
// (listParents in ./markdownSyntax.ts).

import { listLine, listParents } from "./markdownSyntax";
import type { ListLine } from "./markdownSyntax";

/** One replacement in the text, as CodeMirror takes them. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

interface Item {
  /** Where the item's line starts in the text. */
  at: number;
  line: ListLine;
  /** Whether the selection touches the line. */
  selected: boolean;
  /** The indent and the marker the line ends up with. */
  indent: number;
  marker: string;
}

/** Each item's list: the items at its level under its parent, of its kind, in a row. */
function groups(items: Item[], parents: number[]): number[][] {
  const out: number[][] = [];
  // The list still open under each parent (-1: the top).
  const open = new Map<number, number[]>();
  items.forEach((item, i) => {
    const parent = parents[i]!;
    const last = open.get(parent);
    if (last && items[last[0]!]!.line.ordered === item.line.ordered) last.push(i);
    else {
      const next = [i];
      open.set(parent, next);
      out.push(next);
    }
  });
  return out;
}

/** Moves the selected items of one run of list items, and renumbers the lists they left and joined. */
function shiftRun(items: Item[], dir: 1 | -1): void {
  const indents = () => items.map((item) => item.indent);
  const before = listParents(indents());
  const listsBefore = groups(items, before);
  // Moved by the user, and moved along as part of a moved item's own lists.
  const moved = new Set<number>();
  const carried = new Set<number>();
  items.forEach((item, t) => {
    if (!item.selected || carried.has(t)) return;
    const parents = listParents(indents());
    let to: number;
    if (dir > 0) {
      // Under the item above at this level: beside the items it already
      // holds, or where its own text starts.
      let above = t - 1;
      while (above >= 0 && parents[above] !== parents[t]) above--;
      if (above < 0) return;
      const held = parents[above + 1] === above ? items[above + 1]! : null;
      to = held ? held.indent : items[above]!.indent + items[above]!.marker.length + 1;
    } else {
      if (parents[t]! < 0) return;
      to = items[parents[t]!]!.indent;
    }
    const by = to - item.indent;
    if (by === 0) return;
    moved.add(t);
    item.indent = to;
    // Its own lists follow it in the run, each item under it or under one that is.
    const under = new Set([t]);
    for (let j = t + 1; j < items.length && under.has(parents[j]!); j++) {
      under.add(j);
      carried.add(j);
      items[j]!.indent = Math.max(0, items[j]!.indent + by);
    }
  });
  if (moved.size === 0) return;

  // Numbered lists that lost or gained an item count again from their
  // first number; a list that starts with an item new to that place, from
  // one. Every other list keeps the numbers it was written with.
  const firstBefore = new Set(listsBefore.map((list) => list[0]!));
  const left = new Set(listsBefore.filter((list) => list.some((i) => moved.has(i))).flat());
  for (const list of groups(items, listParents(indents()))) {
    if (!items[list[0]!]!.line.ordered || !list.some((i) => left.has(i))) continue;
    const first = list[0]!;
    let n = moved.has(first) || !firstBefore.has(first) ? 1 : parseInt(items[first]!.marker, 10);
    for (const i of list) {
      const item = items[i]!;
      item.marker = `${n++}${item.marker.slice(-1)}`;
    }
  }
}

/**
 * The edits that move the list items the selection touches one level in
 * (`dir` 1, Tab) or out (-1, Shift+Tab). An empty list when they are where
 * they can go no further; null when the selection touches no list item, and
 * the key is someone else's.
 */
export function listIndentChanges(text: string, from: number, to: number, dir: 1 | -1): TextChange[] | null {
  const lines: { at: number; text: string }[] = [];
  let at = 0;
  for (const line of text.split("\n")) {
    lines.push({ at, text: line });
    at += line.length + 1;
  }
  const lineAt = (pos: number) => {
    let n = lines.length - 1;
    while (n > 0 && lines[n]!.at > pos) n--;
    return n;
  };
  const first = lineAt(from);
  let last = lineAt(to);
  // A selection that ends at the start of a line does not take that line.
  if (last > first && lines[last]!.at === to) last--;

  const parsed = lines.map((l) => listLine(l.text));
  let any = false;
  for (let n = first; n <= last; n++) any ||= parsed[n] !== null;
  if (!any) return null;

  const changes: TextChange[] = [];
  // Each run of list items the selection reaches, whole: the items above
  // say where a selected one can go, the ones below may move with it.
  let n = first;
  while (n > 0 && parsed[n] && parsed[n - 1]) n--;
  while (n < lines.length && (n <= last || parsed[n])) {
    if (!parsed[n]) {
      n++;
      continue;
    }
    const items: Item[] = [];
    for (; n < lines.length && parsed[n]; n++) {
      const line = parsed[n]!;
      items.push({
        at: lines[n]!.at,
        line,
        selected: n >= first && n <= last,
        indent: line.indent,
        marker: line.marker,
      });
    }
    if (!items.some((item) => item.selected)) continue;
    shiftRun(items, dir);
    for (const item of items) {
      const { line } = item;
      const indented = item.indent !== line.indent;
      const renumbered = item.marker !== line.marker;
      if (!indented && !renumbered) continue;
      changes.push({
        from: indented ? item.at : item.at + line.lead,
        to: renumbered ? item.at + line.lead + line.marker.length : item.at + line.lead,
        insert: (indented ? " ".repeat(item.indent) : "") + (renumbered ? item.marker : ""),
      });
    }
  }
  return changes;
}
