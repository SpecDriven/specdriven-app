// What a plugin puts in front of the window's title (specs/app/plugins
// .feature.md "A plugin puts text in front of the window title"): the
// Pomodoro's clock while a pomodoro runs, so a tab or a window in the Dock
// shows the time left while the person works elsewhere. App's title effect
// stays the title's only writer; it reads `useTitlePrefix` and puts the text
// first, "24:59 · Focus · SpecDriven — Checkout". The desktop shell keeps
// whatever stands before " · SpecDriven" (src/electron/windowTitle.ts).

import { useCallback, useSyncExternalStore } from "react";
import { Registry, useRegistry } from "./tabs";

export interface TitlePrefix {
  id: string;
  /** Where its text sits among the others'; ties by id. */
  order: number;
  /** The text to put first, or null for none right now. */
  read(): string | null;
  /** Called whenever `read` may answer differently. */
  subscribe(listener: () => void): () => void;
}

/** The registered prefixes, in order. */
export const titlePrefixes = new Registry<TitlePrefix>((p) => p.order);

/** The prefixes' texts joined with " · ", or null when none has any. */
export function titlePrefixText(all: readonly TitlePrefix[]): string | null {
  const parts = all.map((p) => p.read()).filter((t): t is string => typeof t === "string" && t !== "");
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The text in front of the title, re-rendering as any prefix changes. */
export function useTitlePrefix(): string | null {
  const list = useRegistry(titlePrefixes);
  const subscribe = useCallback(
    (listener: () => void) => {
      const offs = list.map((p) => p.subscribe(listener));
      return () => offs.forEach((off) => off());
    },
    [list],
  );
  const read = useCallback(() => titlePrefixText(list), [list]);
  return useSyncExternalStore(subscribe, read, () => null);
}

declare module "../kernel" {
  interface Services {
    titlePrefixes: Registry<TitlePrefix>;
  }
}
