// Dialogs a plugin opens on its own (specs/ui/ui.feature.md "Dialogs"): App
// keeps single-key shortcuts quiet while any dialog is open and lets ESC
// close the top one. App knows its own dialogs by name; a plugin's dialog
// says it is open through `useAppDialog` while it shows, and App asks this
// stack — whether any is open, and to close the one opened last.

import { useEffect, useRef, useSyncExternalStore } from "react";

interface Entry {
  close: () => void;
}

let stack: Entry[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const anyOpen = () => stack.length > 0;

/**
 * Tell App a dialog is open while `open` holds: its shortcuts stay quiet,
 * and ESC calls `close` — the latest one passed — unless a later dialog is
 * on top of it.
 */
export function useAppDialog(open: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const entry: Entry = { close: () => closeRef.current() };
    stack = [...stack, entry];
    notify();
    return () => {
      stack = stack.filter((e) => e !== entry);
      notify();
    };
  }, [open]);
}

/** Whether any plugin dialog is open, re-rendering as that changes. */
export function useAppDialogsOpen(): boolean {
  return useSyncExternalStore(subscribe, anyOpen, anyOpen);
}

/** Close the plugin dialog opened last; false when none is open. */
export function closeTopAppDialog(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.close();
  return true;
}
