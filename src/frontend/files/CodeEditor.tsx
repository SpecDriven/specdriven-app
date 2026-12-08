// The plain text editor of the Files tab (specs/app/code-repo-mode.feature
// .md "A file opens in a plain text editor"): CodeMirror with line numbers,
// undo, Tab indenting and ⌘S — no Markdown toolbar, no styled spans, no
// link marks (src/frontend/SourceEditor.tsx is the Markdown one). A file in
// a language codeLanguage.ts knows is highlighted as that language; every
// other file is plain text.

import { useEffect, useRef } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { findExtension, showFind } from "../find/findSource";
import type { FindRequest } from "../find/findSource";
import { languageOf, loadLanguage } from "./codeLanguage";
import type { GoTo } from "./filesStore";

/**
 * Show a place in the text (specs/app/code-search.feature.md "A result opens
 * the file at its line"): the match selected, its line in the middle of the
 * editor. A line past the end is the last line. The focus stays where it
 * is, so the result list keeps its arrow keys.
 */
function showPlace(view: EditorView, place: Pick<GoTo, "line" | "col" | "length">): void {
  const doc = view.state.doc;
  const line = doc.line(Math.max(1, Math.min(doc.lines, Math.floor(place.line) || 1)));
  const anchor = Math.min(line.from + Math.max(0, place.col - 1), line.to);
  const head = Math.min(anchor + Math.max(0, place.length), line.to);
  view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
}

/**
 * The editing keys, less the Mac's Ctrl-F (a character forward): Ctrl+F
 * opens the find bar on every platform, as ⌘F does.
 */
const editingKeymap = defaultKeymap.filter((b) => b.mac !== "Ctrl-f");

/** The smallest change that turns `from` into `to`, so the caret keeps its place. */
function minimalChange(from: string, to: string) {
  let start = 0;
  while (start < from.length && start < to.length && from[start] === to[start]) start++;
  let end = 0;
  while (end < from.length - start && end < to.length - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

export function CodeEditor({
  path,
  value,
  onChange,
  onSave,
  onCaretLine,
  caret,
  goto = null,
  onWentTo,
  find = null,
}: {
  /** The file's path: a new file is a new editor, with its own undo history. */
  path: string;
  value: string;
  onChange: (text: string) => void;
  /** ⌘S (Ctrl+S elsewhere). */
  onSave: () => void;
  /** The 1-based line the caret is on, as it moves. */
  onCaretLine?: (line: number) => void;
  /** Kept at the caret's offset in the text, for whoever needs it when asked. */
  caret?: { current: number };
  /** A place to show: a search result's line. */
  goto?: GoTo | null;
  /** The editor showed it. */
  onWentTo?: (seq: number) => void;
  /**
   * What the pane's find bar is looking for (specs/editor/common-editor
   * .feature.md "Find in the text"): marked, the current match shown.
   */
  find?: FindRequest | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ onChange, onSave, onCaretLine, onWentTo, goto, caret });
  latest.current = { onChange, onSave, onCaretLine, onWentTo, goto, caret };
  // The last request answered: the editor's own start and the request's
  // arrival both look, and a request is answered once.
  const went = useRef(0);
  const go = (v: EditorView, place: GoTo) => {
    if (went.current === place.seq) return;
    went.current = place.seq;
    showPlace(v, place);
    latest.current.onWentTo?.(place.seq);
  };

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    // Empty until the file's grammar has loaded; the text shows meanwhile.
    const grammar = new Compartment();
    const v = new EditorView({
      parent,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          drawSelection(),
          grammar.of([]),
          findExtension,
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                latest.current.onSave();
                return true;
              },
            },
            indentWithTab,
            ...editingKeymap,
            ...historyKeymap,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) latest.current.onChange(u.state.doc.toString());
            if (u.docChanged || u.selectionSet) {
              const head = u.state.selection.main.head;
              if (latest.current.caret) latest.current.caret.current = head;
              latest.current.onCaretLine?.(u.state.doc.lineAt(head).number);
            }
          }),
        ],
      }),
    });
    view.current = v;
    // A place asked for before the file was here: a result in another file.
    if (latest.current.goto) go(v, latest.current.goto);
    const language = languageOf(path, value);
    parent.dataset.language = language ?? "text";
    if (language) {
      void loadLanguage(language, path).then((extension) => {
        // The editor may be gone by now: another file, or the pane closed.
        if (view.current === v) v.dispatch({ effects: grammar.reconfigure(extension) });
      });
    }
    return () => {
      v.destroy();
      view.current = null;
    };
    // The text is synced below; a new file makes a new editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  // Controlled value: the file read again from disk lands as the smallest change.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    if (current !== value) v.dispatch({ changes: minimalChange(current, value) });
  }, [value]);

  // The find bar's query and step — when the bar asks, and in an editor
  // made anew under an open bar; never because the text was typed in.
  const findQuery = find?.query ?? null;
  const findIndex = find?.index ?? 0;
  useEffect(() => {
    const v = view.current;
    if (v) showFind(v, findQuery === null ? null : { query: findQuery, index: findIndex });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findQuery, findIndex, path]);

  // A place asked for in the file already showing.
  const gotoSeq = goto?.seq;
  useEffect(() => {
    if (view.current && goto) go(view.current, goto);
    // The request is its `seq`; the object changes with every store update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gotoSeq]);

  return <div ref={host} className="md-source code-source" data-path={path} />;
}
