// Find in a CodeMirror editor (specs/editor/common-editor.feature.md "Find in
// the text"): the Markdown editor's Write and Source tabs
// (src/frontend/SourceEditor.tsx) and the Files tab's editor
// (src/frontend/files/CodeEditor.tsx). The bar lives outside the editor
// (FindBar.tsx) and hands down what to look for; the editor marks every
// match in view, the current one apart, and goes to it.

import { StateEffect, StateField } from "@codemirror/state";
import type { Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { findMatches, wrapIndex } from "./findText";
import type { Match } from "./findText";

/** What the bar asks for: the query, and how many steps from its first match. */
export interface FindRequest {
  query: string;
  index: number;
}

interface FindValue extends FindRequest {
  matches: Match[];
}

const NONE: FindValue = { query: "", index: 0, matches: [] };
const setFind = StateEffect.define<FindRequest | null>();

const findField = StateField.define<FindValue>({
  create: () => NONE,
  update(value, tr) {
    let request: FindRequest | null = value;
    let asked = false;
    for (const e of tr.effects) {
      if (!e.is(setFind)) continue;
      request = e.value;
      asked = true;
    }
    if (!request || !request.query) return asked ? NONE : value;
    if (!asked && !tr.docChanged) return value;
    // The matches move with the text: typed under an open bar, they follow.
    const matches =
      tr.docChanged || request.query !== value.query
        ? findMatches(tr.newDoc.toString(), request.query)
        : value.matches;
    return { query: request.query, index: request.index, matches };
  },
});

const mark = Decoration.mark({ class: "find-match" });
const currentMark = Decoration.mark({ class: "find-match find-match-current" });

/** The first match ending after `pos`: where the marks of a visible range begin. */
function firstAfter(matches: Match[], pos: number): number {
  let lo = 0;
  let hi = matches.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (matches[mid]!.to <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Only the matches in view are marked: a single letter in a long file has
// more matches than anyone will scroll past.
function build(view: EditorView): DecorationSet {
  const { matches, index } = view.state.field(findField);
  if (matches.length === 0) return Decoration.none;
  const current = wrapIndex(index, matches.length);
  const ranges: Range<Decoration>[] = [];
  let next = 0;
  for (const { from, to } of view.visibleRanges) {
    for (let i = Math.max(next, firstAfter(matches, from)); i < matches.length; i++) {
      const m = matches[i]!;
      if (m.from >= to) break;
      ranges.push((i === current ? currentMark : mark).range(m.from, m.to));
      next = i + 1;
    }
  }
  return Decoration.set(ranges);
}

const findMarks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.startState.field(findField) !== u.state.field(findField)
      )
        this.decorations = build(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

/** The extension an editor needs for {@link showFind} to mean anything. */
export const findExtension = [findField, findMarks];

/**
 * Mark the query's matches, or none for `null`. The current match is
 * selected and scrolled into view — the focus stays where it is, in the bar
 * — so closing the bar leaves the caret on what was found.
 */
export function showFind(view: EditorView, find: FindRequest | null): void {
  view.dispatch({ effects: setFind.of(find) });
  if (!find) return;
  const { matches, index } = view.state.field(findField);
  const m = matches[wrapIndex(index, matches.length)];
  if (!m) return;
  view.dispatch({
    selection: { anchor: m.from, head: m.to },
    effects: EditorView.scrollIntoView(m.from, { y: "nearest", yMargin: 48 }),
  });
}
