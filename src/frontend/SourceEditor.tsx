import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import type { Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  keymap,
  placeholder as placeholderExt,
} from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { markdownStyle } from "./editorHighlight";
import { autocompletion, startCompletion } from "@codemirror/autocomplete";
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { atQuery, filterChoices } from "./entityFields";
import { listIndentChanges } from "./listIndent";
import type { FieldChoice } from "./entityFields";
import { termsPattern } from "./highlight";
import { styledSpans } from "./markdown";
import { spanStyleDeclarations } from "./markdownSyntax";
import { isOpenLinkClick, webLinkAt, webLinks } from "./weblinks";
import { spellCheckContentAttributes, useSpellCheck } from "./spellCheckPref";
import { findExtension, showFind } from "./find/findSource";
import type { FindRequest } from "./find/findSource";

// The Markdown editor's source pane (specs/editor/common-editor.feature.md):
// a CodeMirror 6 editor behind the Write tab. It takes the toolbar and
// shortcuts, keeps an undo history (⌘Z, ⇧⌘Z), and shows colored and
// highlighted text as it will read rather than as the span tags that carry it.

/**
 * What the toolbar needs from the pane: the text with the selection in it,
 * a way to put the selection back after an edit, and the history.
 */
export interface TextSurface {
  focus(): void;
  get(): { text: string; start: number; end: number };
  select(start: number, end: number): void;
  undo(): void;
  redo(): void;
}

interface SourceEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** A published body's source: read, never edited. */
  readOnly?: boolean;
  placeholder?: string;
  /** Search terms to mark in the text (specs/search.feature.md). */
  highlight?: string[] | null;
  /** Image files pasted into the editor (specs/images.feature.md). */
  onPasteFiles?: (files: File[]) => void;
  /** The formatting shortcuts (⌘B, ⌘I, ⌘K), handled by the toolbar's owner. */
  onShortcut?: (e: ReactKeyboardEvent<HTMLElement> | KeyboardEvent) => void;
  /**
   * The caret moved — for a toolbar that acts on what is under it
   * (src/frontend/MarkdownEditor.tsx: the link, table and diagram buttons).
   */
  onCaretMove?: (offset: number) => void;
  /**
   * The entity fields Tab completes after an `@`
   * (specs/editor/data-model-integration-in-editor.feature.md).
   */
  completions?: FieldChoice[];
  /**
   * A web link ⌘-clicked in the text (specs/editor/common-editor.feature.md
   * "web links are clickable").
   */
  onOpenLink?: (url: string) => void;
  /**
   * What the editor's find bar is looking for (specs/editor/common-editor
   * .feature.md "Find in the text"): its matches are marked, and the current
   * one is selected and scrolled into view.
   */
  find?: FindRequest | null;
}

/**
 * The editing keys, less the Mac's Ctrl-F (a character forward): Ctrl+F
 * opens the find bar on every platform, as ⌘F does.
 */
const editingKeymap = defaultKeymap.filter((b) => b.mac !== "Ctrl-f");

/** Marks every occurrence of the terms in the visible text. */
function highlightTerms(terms: string[]) {
  const re = termsPattern(terms);
  const mark = Decoration.mark({ class: "md-source-mark" });
  const build = (view: EditorView): DecorationSet => {
    if (!re) return Decoration.none;
    const ranges: { from: number; to: number }[] = [];
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.doc.sliceString(from, to);
      re.lastIndex = 0;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        if (m[0].length === 0) break;
        ranges.push({ from: from + m.index, to: from + m.index + m[0].length });
      }
    }
    return Decoration.set(ranges.map((r) => mark.range(r.from, r.to)));
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = build(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/**
 * Underlines the web links in the visible text, so a url reads as something
 * ⌘-click opens (specs/editor/common-editor.feature.md). Found line by line
 * with the finder the Preview tab uses, so both agree.
 */
const webLinkMarks = (() => {
  const mark = Decoration.mark({ class: "md-source-link" });
  const build = (view: EditorView): DecorationSet => {
    const ranges: { from: number; to: number }[] = [];
    const { doc } = view.state;
    for (const { from, to } of view.visibleRanges) {
      for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
        const line = doc.line(n);
        for (const link of webLinks(line.text))
          ranges.push({ from: line.from + link.start, to: line.from + link.end });
      }
    }
    return Decoration.set(ranges.map((r) => mark.range(r.from, r.to)));
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = build(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
})();

/**
 * Colored and highlighted text (specs/editor/common-editor.feature.md "Font
 * color", "Highlight") reads as it will: the text between a styled span's
 * tags is painted in its color and highlight, and the tags themselves are
 * hidden. They show, receding, while the caret is at either end of the span
 * or in a tag — never while it is in the text, where revealing them would
 * shift the word under a click (a double-click would then select the tag
 * that moved in under it). A hidden tag is atomic: the caret steps over it,
 * from the text's edge to the span's, where the tags then show and can be
 * edited like any other markup.
 */
const styledText = (() => {
  const tag = Decoration.mark({ class: "md-source-tag" });
  const hidden = Decoration.replace({});
  const build = (view: EditorView): { decorations: DecorationSet; hidden: DecorationSet } => {
    const ranges: Range<Decoration>[] = [];
    const atomic: Range<Decoration>[] = [];
    const { doc } = view.state;
    const sel = view.state.selection.main;
    for (const { from, to } of view.visibleRanges) {
      for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
        const line = doc.line(n);
        for (const span of styledSpans(line.text)) {
          const start = line.from + span.start;
          const end = line.from + span.end;
          const inner = line.from + span.inner;
          const innerEnd = line.from + span.innerEnd;
          const reveal = sel.empty
            ? (sel.from >= start && sel.from < inner) || (sel.from > innerEnd && sel.from <= end)
            : (sel.from < inner && sel.to > start) || (sel.from < end && sel.to > innerEnd);
          const tags = reveal ? tag : hidden;
          ranges.push(tags.range(start, inner));
          const style = spanStyleDeclarations(span.style).join("; ");
          if (style && innerEnd > inner) {
            ranges.push(
              Decoration.mark({ class: "md-source-styled", attributes: { style } }).range(inner, innerEnd),
            );
          }
          ranges.push(tags.range(innerEnd, end));
          if (!reveal) atomic.push(hidden.range(start, inner), hidden.range(innerEnd, end));
        }
      }
    }
    return { decorations: Decoration.set(ranges, true), hidden: Decoration.set(atomic, true) };
  };
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      hidden: DecorationSet;
      constructor(view: EditorView) {
        ({ decorations: this.decorations, hidden: this.hidden } = build(view));
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet)
          ({ decorations: this.decorations, hidden: this.hidden } = build(u.view));
      }
    },
    { decorations: (v) => v.decorations },
  );
  return [plugin, EditorView.atomicRanges.of((view) => view.plugin(plugin)?.hidden ?? Decoration.none)];
})();

/** The smallest replacement turning `from` into `to`, so the caret stays put. */
function minimalChange(from: string, to: string) {
  let start = 0;
  while (start < from.length && start < to.length && from[start] === to[start]) start++;
  let end = 0;
  while (
    end < from.length - start &&
    end < to.length - start &&
    from[from.length - 1 - end] === to[to.length - 1 - end]
  )
    end++;
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

export const SourceEditor = forwardRef<TextSurface, SourceEditorProps>(function SourceEditor(
  {
    value,
    onChange,
    readOnly = false,
    placeholder,
    highlight,
    onPasteFiles,
    onShortcut,
    onCaretMove,
    completions,
    onOpenLink,
    find = null,
  },
  ref,
) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // The callbacks change every render; the extensions read the latest ones.
  const latest = useRef({ onChange, onPasteFiles, onShortcut, onCaretMove, completions, onOpenLink });
  latest.current = { onChange, onPasteFiles, onShortcut, onCaretMove, completions, onOpenLink };
  const terms = highlight && highlight.length > 0 ? highlight : null;
  const termsKey = terms?.join(" ") ?? "";
  // Spell check (src/frontend/spellCheckPref.ts): CodeMirror turns the
  // browser's checker off on its editable element; the pane holds prose,
  // so it follows the Settings switch. A compartment, so a flip reaches an
  // editor that is already open.
  const spellCheck = useSpellCheck();
  const spellCheckConf = useRef(new Compartment());

  useImperativeHandle(ref, () => ({
    focus: () => view.current?.focus(),
    get: () => {
      const v = view.current;
      if (!v) return { text: value, start: 0, end: 0 };
      const { from, to } = v.state.selection.main;
      return { text: v.state.doc.toString(), start: from, end: to };
    },
    select: (start, end) => {
      const v = view.current;
      if (!v) return;
      const len = v.state.doc.length;
      v.dispatch({
        selection: { anchor: Math.min(start, len), head: Math.min(end, len) },
        scrollIntoView: true,
      });
    },
    undo: () => {
      const v = view.current;
      if (!v) return;
      undo(v);
      v.focus();
    },
    redo: () => {
      const v = view.current;
      if (!v) return;
      redo(v);
      v.focus();
    },
  }));

  // Entity-field completion (specs/editor/data-model-integration-in-editor
  // .feature.md): Tab at the end of an `@…` run opens CodeMirror's
  // completion list over the fields, which narrows as the user types and
  // takes Enter or the arrows. Any other Tab is left to whoever handles it
  // next (a list item's indent, below).
  const startFieldCompletion = (v: EditorView): boolean => {
    const { from, to } = v.state.selection.main;
    if (from !== to || !latest.current.completions?.length) return false;
    const line = v.state.doc.lineAt(to);
    if (!atQuery(line.text, to - line.from)) return false;
    return startCompletion(v);
  };
  // Lists (specs/editor/common-editor.feature.md "Tab indents a list
  // item"): with the caret on a list item, or a selection reaching some, Tab
  // nests them a level deeper and Shift+Tab brings them back out — one
  // edit, so one ⌘Z. The key is taken even when an item can go no further,
  // so it never moves focus out of a list; on any other line it is left alone.
  const shiftList = (dir: 1 | -1) => (v: EditorView): boolean => {
    const { from, to } = v.state.selection.main;
    const changes = listIndentChanges(v.state.doc.toString(), from, to, dir);
    if (!changes) return false;
    if (changes.length > 0) {
      v.dispatch({ changes, scrollIntoView: true, userEvent: dir > 0 ? "input.indent" : "delete.dedent" });
    }
    return true;
  };
  // The list is ranked here, not by CodeMirror's fuzzy matcher: fields
  // starting with what was typed come first. Each keystroke asks again
  // through `update` — the `@` run is short and the list small, so a fresh
  // answer costs nothing.
  const fieldResult = (state: EditorState, pos: number): CompletionResult | null => {
    const line = state.doc.lineAt(pos);
    const at = atQuery(line.text, pos - line.from);
    if (!at) return null;
    return {
      from: line.from + at.start,
      options: filterChoices(latest.current.completions ?? [], at.query).map((c) => ({
        label: c.label,
        detail: c.entity,
        info: c.file,
      })),
      filter: false,
      update: (_result, _from, _to, ctx) => fieldResult(ctx.state, ctx.pos),
    };
  };
  const fieldSource = (ctx: CompletionContext): CompletionResult | null =>
    fieldResult(ctx.state, ctx.pos);

  // One editor per set of search terms: the marks are baked into the
  // extensions, and a new set arrives only with a new hit, never by typing.
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const v = new EditorView({
      parent,
      state: EditorState.create({
        doc: value,
        extensions: [
          // ⌘B, ⌘I, ⌘K.
          EditorView.domEventHandlers({
            keydown: (e) => {
              if (!(e.metaKey || e.ctrlKey) || e.altKey) return false;
              latest.current.onShortcut?.(e);
              return e.defaultPrevented;
            },
          }),
          history(),
          drawSelection(),
          EditorView.lineWrapping,
          readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [],
          spellCheckConf.current.of(
            EditorView.contentAttributes.of(spellCheckContentAttributes(spellCheck)),
          ),
          markdown(),
          syntaxHighlighting(markdownStyle),
          styledText,
          placeholder ? placeholderExt(placeholder) : [],
          terms ? highlightTerms(terms) : [],
          webLinkMarks,
          findExtension,
          keymap.of([...editingKeymap, ...historyKeymap]),
          // Nothing else binds Tab, so these are reached at default
          // precedence: an `@` run's completion first, then a list item's indent.
          readOnly
            ? []
            : [
                autocompletion({ override: [fieldSource], activateOnTyping: false, icons: false }),
                keymap.of([
                  { key: "Tab", run: startFieldCompletion },
                  { key: "Tab", run: shiftList(1), shift: shiftList(-1) },
                ]),
              ],
          EditorView.updateListener.of((u) => {
            if (u.docChanged) latest.current.onChange(u.state.doc.toString());
            if (u.docChanged || u.selectionSet)
              latest.current.onCaretMove?.(u.state.selection.main.head);
          }),
          EditorView.domEventHandlers({
            // ⌘-click on a web link opens it. The press has already put the
            // caret where it landed, as a plain click does so the url can be
            // edited; the link is the one around it.
            click: (e, v) => {
              if (e.button !== 0 || !isOpenLinkClick(e)) return false;
              const { from, to } = v.state.selection.main;
              if (from !== to) return false;
              const line = v.state.doc.lineAt(to);
              const link = webLinkAt(line.text, to - line.from);
              if (!link) return false;
              e.preventDefault();
              latest.current.onOpenLink?.(link.url);
              return true;
            },
            paste: (e) => {
              const files = Array.from(e.clipboardData?.files ?? []).filter((f) =>
                f.type.startsWith("image/"),
              );
              if (files.length === 0) return false; // plain text pastes as usual
              e.preventDefault();
              latest.current.onPasteFiles?.(files);
              return true;
            },
          }),
        ],
      }),
    });
    view.current = v;
    // Land on the first mark a third of the way down the pane, as the
    // Preview tab does (specs/search.feature.md).
    let frame = 0;
    if (terms) {
      const re = termsPattern(terms);
      const m = re?.exec(v.state.doc.toString());
      if (m) {
        frame = requestAnimationFrame(() => {
          v.dispatch({
            effects: EditorView.scrollIntoView(m.index, {
              y: "start",
              yMargin: v.scrollDOM.clientHeight / 3,
            }),
          });
        });
      }
    }
    return () => {
      cancelAnimationFrame(frame);
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [termsKey, placeholder, readOnly]);

  // The find bar's query and step: the matches are marked and the current
  // one shown — when the bar asks, and in an editor made anew under an open
  // bar (a tab switched to), never because the text was typed in.
  const findQuery = find?.query ?? null;
  const findIndex = find?.index ?? 0;
  useEffect(() => {
    const v = view.current;
    if (v) showFind(v, findQuery === null ? null : { query: findQuery, index: findIndex });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findQuery, findIndex, termsKey, placeholder, readOnly]);

  useEffect(() => {
    view.current?.dispatch({
      effects: spellCheckConf.current.reconfigure(
        EditorView.contentAttributes.of(spellCheckContentAttributes(spellCheck)),
      ),
    });
  }, [spellCheck]);

  // Controlled value: an edit made elsewhere (the scenario table widget, the
  // toolbar) lands as the smallest change, so the caret keeps its place —
  // and as one step in the history, so ⌘Z takes it back whole.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    if (current === value) return;
    v.dispatch({ changes: minimalChange(current, value) });
  }, [value]);

  return (
    <div
      ref={host}
      className="md-source"
      // Esc closes the completion list; when it does, it stays in the editor
      // rather than closing the dialog around it (the app's Escape shortcut,
      // src/frontend/App.tsx).
      onKeyDown={(e) => {
        if (e.key === "Escape" && e.defaultPrevented) e.stopPropagation();
      }}
    />
  );
});
