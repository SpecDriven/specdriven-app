// What qTest's browser half keeps between renders: which of its dialogs is
// open and for which feature, the sites this device holds a token for, the
// last parent module a feature was published under, and whether Confluence
// is on (for "Publish to Wiki & qTest…"). The state payload fills the
// settings, as it arrives at mount and on every change.

import { useSyncExternalStore } from "react";
import type { QtestSite } from "./QtestToken";

/** Which dialog is open: the test cases alone, or the page and then the test cases. */
export type QtestDialogKind = "qtest" | "wiki-qtest";

export interface QtestState {
  open: { kind: QtestDialogKind; file: string } | null;
  sites: QtestSite[];
  /** The parent module the last publish went under, on this device. */
  parentUrl: string;
  confluenceEnabled: boolean;
}

const INITIAL: QtestState = { open: null, sites: [], parentUrl: "", confluenceEnabled: false };

let state: QtestState = INITIAL;
const listeners = new Set<() => void>();

function set(patch: Partial<QtestState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export const qtestStore = {
  state: (): QtestState => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  openDialog(kind: QtestDialogKind, file: string): void {
    set({ open: { kind, file } });
  },
  closeDialog(): void {
    set({ open: null });
  },
  setSites(sites: QtestSite[]): void {
    set({ sites });
  },
  setParentUrl(parentUrl: string): void {
    set({ parentUrl });
  },
  /** What the state payload says: the plugin's own settings and Confluence's switch. */
  applySettings(payload: Record<string, unknown> | undefined): void {
    if (!payload) return;
    const mine = (payload.pluginSettings as Record<string, Record<string, unknown>> | undefined)?.qtest;
    const parentUrl = typeof mine?.qtestParentUrl === "string" ? mine.qtestParentUrl : state.parentUrl;
    set({ parentUrl, confluenceEnabled: payload.confluenceEnabled === true });
  },
  reset(): void {
    state = INITIAL;
    for (const l of listeners) l();
  },
};

export function useQtestStore(): QtestState {
  return useSyncExternalStore(qtestStore.subscribe, qtestStore.state, qtestStore.state);
}
