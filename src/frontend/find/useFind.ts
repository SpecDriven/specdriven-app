// Find in the text (specs/editor/common-editor.feature.md "Find in the
// text"): the state behind an editor's find bar, and the one key that opens
// it. Every editor on screen registers here; ⌘F (Ctrl+F) goes to the one the
// focus is in, or to the first on the page when the focus is elsewhere, and
// a page has one bar open at a time.

import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { clearRanges, findRanges, paintRanges, revealRange } from "./findDom";
import { wrapIndex } from "./findText";

/**
 * What a bar is looking for. `index` counts the steps taken, forward and
 * back, from the match the query started on: the pane showing the matches
 * knows how many there are and goes round (findText.ts wrapIndex).
 */
export interface FindState {
  query: string;
  index: number;
}

interface FindTarget {
  root(): HTMLElement | null;
  /** The bar's own field has the focus. */
  typing(): boolean;
  isOpen(): boolean;
  open(): void;
  close(): void;
  step(dir: 1 | -1): void;
}

const targets = new Set<FindTarget>();

/**
 * The editor a key press is for. Behind an open dialog nothing is: only an
 * editor inside the dialog can be searched. An editor's own dialogs (its
 * table grid, its diagram pane) sit inside it in the tree, and cover it
 * just the same.
 */
function targetOf(doc: Document): FindTarget | null {
  const active = doc.activeElement;
  const dialogs = doc.querySelectorAll('[aria-modal="true"]');
  const dialog = active?.closest('[aria-modal="true"]') ?? dialogs[dialogs.length - 1] ?? null;
  const live: { target: FindTarget; root: HTMLElement }[] = [];
  for (const target of targets) {
    const root = target.root();
    if (!root || !root.isConnected) continue;
    if (dialog && !dialog.contains(root)) continue;
    // A pane kept mounted behind another tab is not on the page.
    if (typeof root.checkVisibility === "function" && !root.checkVisibility()) continue;
    live.push({ target, root });
  }
  const holding = live.find((t) => active && t.root.contains(active));
  if (holding) return holding.target;
  live.sort((a, b) => (a.root.compareDocumentPosition(b.root) & 4 ? -1 : 1));
  return live[0]?.target ?? null;
}

// After the editors' own handlers: a key one of them took, and so
// prevented, is not the bar's.
function onKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented || typeof e.key !== "string") return;
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === "f" && !e.shiftKey) {
    const target = targetOf(document);
    // A second press, from the bar itself, is left to the browser: its own
    // Find reaches what the editor's does not — the sidebar, the title.
    if (!target || target.typing()) return;
    e.preventDefault();
    target.open();
  } else if (key === "g") {
    // ⌘G and ⇧⌘G, from the text or the bar, while a bar is open.
    const target = [...targets].find((t) => t.isOpen());
    if (!target) return;
    e.preventDefault();
    target.step(e.shiftKey ? -1 : 1);
  }
}

function register(target: FindTarget): () => void {
  if (targets.size === 0) window.addEventListener("keydown", onKeyDown);
  targets.add(target);
  return () => {
    targets.delete(target);
    if (targets.size === 0) window.removeEventListener("keydown", onKeyDown);
  };
}

/** The selection inside `root`, when it is a word or a phrase on one line. */
function selectedText(root: HTMLElement | null): string {
  const selection = root?.ownerDocument.defaultView?.getSelection?.();
  if (!root || !selection || selection.isCollapsed) return "";
  if (!selection.anchorNode || !root.contains(selection.anchorNode)) return "";
  const text = selection.toString();
  return text.trim() && !text.includes("\n") && text.length <= 200 ? text : "";
}

export interface Find {
  /** Null while the bar is closed. */
  state: FindState | null;
  /** The bar's field, for the bar to attach. */
  input: RefObject<HTMLInputElement | null>;
  /** Counts the times the bar was asked for: each puts the focus in its field. */
  asked: number;
  /** Open the bar, on the selected text when there is some; open already, it takes the focus. */
  open(): void;
  close(): void;
  setQuery(query: string): void;
  step(dir: 1 | -1): void;
}

/**
 * An editor's find bar. `root` is the editor's element — the key goes to the
 * editor the focus is in — and `startAt` says which match a new query starts
 * on: the first at or after the caret, where the pane has one.
 */
export function useFind(
  root: RefObject<HTMLElement | null>,
  startAt: (query: string) => number,
): Find {
  const [state, setState] = useState<FindState | null>(null);
  const [asked, setAsked] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ state, startAt });
  latest.current = { state, startAt };

  const api = useMemo(() => {
    const close = () => setState(null);
    const step = (dir: 1 | -1) => setState((s) => (s ? { ...s, index: s.index + dir } : s));
    const setQuery = (query: string) => {
      const index = query ? latest.current.startAt(query) : 0;
      setState((s) => (s ? { query, index } : s));
    };
    const target: FindTarget = {
      root: () => root.current,
      typing: () => input.current !== null && input.current === input.current.ownerDocument.activeElement,
      isOpen: () => latest.current.state !== null,
      open: () => open(),
      close,
      step,
    };
    const open = () => {
      for (const other of targets) if (other !== target && other.isOpen()) other.close();
      const seed = selectedText(root.current);
      if (seed) setState({ query: seed, index: latest.current.startAt(seed) });
      else setState((s) => s ?? { query: "", index: 0 });
      // The bar takes the focus once it shows what was asked for (FindBar.tsx).
      setAsked((n) => n + 1);
    };
    return { open, close, setQuery, step, target };
  }, [root]);

  useEffect(() => register(api.target), [api]);

  return { state, input, asked, open: api.open, close: api.close, setQuery: api.setQuery, step: api.step };
}

/**
 * Find in rendered text: paints the query's matches under `pane` and brings
 * the current one into view, again whenever `content` — what the pane
 * renders — changes. Pass null for `find` while the pane is not the one
 * showing. Returns how many matches there are, for the bar.
 */
export function useFindInDom(
  pane: RefObject<HTMLElement | null>,
  find: FindState | null,
  content: unknown,
): number {
  const [count, setCount] = useState(0);
  const query = find?.query ?? "";
  const index = find?.index ?? 0;
  useEffect(() => {
    const el = pane.current;
    if (!el || !query) {
      setCount(0);
      return;
    }
    const ranges = findRanges(el, query);
    setCount(ranges.length);
    const current = wrapIndex(index, ranges.length);
    paintRanges(ranges, current);
    const range = ranges[current];
    if (range) revealRange(range, el);
    return clearRanges;
  }, [pane, query, index, content]);
  return count;
}
