// What the plugin's browser half knows outside any component: which of its
// dialogs is open — the ⋯ menu items and the palette commands (../client.tsx)
// open one, and ./ImportDialogs.tsx shows it — and what the app's state says
// the import may do here: the kinds of source a plugin reads for this
// folder (`importKinds`), whether Import from Aha! is switched on, whether
// the Specs tab — which draws the dialogs — is on, and the agents that can
// draft a feature.

import {
  agentModelsOf,
  agentsFromState,
  type AgentDescriptor,
  type AgentModels,
} from "../../../sdk/client";
import { AHA_IMPORT_KEY, PLUGIN_ID } from "../ids";

export type OpenDialog = { kind: "import" | "aha"; folder: string | null } | null;

export interface ImportState {
  open: OpenDialog;
  /** The kinds of source a plugin reads here: "jira", "wiki". */
  kinds: string[];
  /** Import from Aha! is switched on in Settings → Import specs. */
  aha: boolean;
  /** The Specs tab is on: its tree has the ⋯ menus, and it draws the dialogs. */
  specs: boolean;
  agents: AgentDescriptor[];
  agentModels: AgentModels;
}

const EMPTY: ImportState = { open: null, kinds: [], aha: false, specs: false, agents: [], agentModels: {} };

let state: ImportState = EMPTY;
const listeners = new Set<() => void>();

function set(patch: Partial<ImportState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

/** The plugin's own section of the settings, from the state payload. */
function section(payload: Record<string, unknown>): Record<string, unknown> {
  const all = payload.pluginSettings;
  const own = all && typeof all === "object" ? (all as Record<string, unknown>)[PLUGIN_ID] : null;
  return own && typeof own === "object" ? (own as Record<string, unknown>) : {};
}

/** Whether Import from Aha! is on, as the state payload says. */
export function ahaImportIn(payload: Record<string, unknown>): boolean {
  return section(payload)[AHA_IMPORT_KEY] === true;
}

/** Whether the Specs plugin is on, as the state payload's plugin rows say; on when it names none. */
export function specsOnIn(payload: Record<string, unknown>): boolean {
  if (!Array.isArray(payload.plugins)) return true;
  const row = (payload.plugins as unknown[]).find(
    (p): p is { id: string; active?: unknown } => !!p && typeof p === "object" && (p as { id?: unknown }).id === "specs",
  );
  return row?.active === true;
}

export const importStore = {
  state: (): ImportState => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** What `GET /api/state` says, at mount and after every change. */
  apply(payload: Record<string, unknown>): void {
    set({
      kinds: Array.isArray(payload.importKinds)
        ? payload.importKinds.filter((k): k is string => typeof k === "string")
        : [],
      aha: ahaImportIn(payload),
      specs: specsOnIn(payload),
      agents: agentsFromState(payload),
      agentModels: agentModelsOf(payload),
    });
  },
  open(kind: "import" | "aha", folder: string | null): void {
    set({ open: { kind, folder } });
  },
  close(): void {
    if (state.open !== null) set({ open: null });
  },
  /** Back to nothing known: the plugin is unmounted. */
  reset(): void {
    set(EMPTY);
  },
};
