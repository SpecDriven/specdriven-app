// Spec folders (specs/app/spec-folders.feature.md): the app keeps a list of
// the folders it has opened — "data directory" in the rest of the UI — and
// this file holds the switch dialog and the list's small pieces. Plain
// views: App.tsx owns the state and the requests, so the markup here can be
// checked on its own (tests/specFolders.test.tsx).

import { BookText, CodeXml, FolderOpen } from "lucide-react";
import type { KeyboardEvent, RefObject } from "react";
import { repoDisplayName } from "./route";

/**
 * "Switch spec folder": what the switch is doing right now. Saving comes
 * first — an open README, scenario, page or model belongs to the folder it
 * was typed in and lands there before anything else happens — then the
 * server opens the folder (a GitHub url is cloned on first use), then the
 * new folder's features and pages load.
 */
export type SwitchStep = "saving" | "opening" | "loading";

export const SWITCH_STEPS: ReadonlyArray<{ id: SwitchStep; label: string }> = [
  { id: "saving", label: "Saving open work in the current folder" },
  { id: "opening", label: "Opening the folder" },
  { id: "loading", label: "Loading features and pages" },
];

/**
 * The modal that covers the app while a spec folder switch runs
 * (specs/app/spec-folders.feature.md "Switch spec folder"). It has no
 * buttons and nothing closes it: the backdrop swallows clicks, ESC is
 * ignored, and the shortcut registry goes quiet while it is up (App.tsx
 * counts it among the open dialogs). It goes away when the switch finishes,
 * one way or the other.
 */
export function FolderSwitchDialog({
  folder,
  step,
  trapRef,
}: {
  folder: string;
  step: SwitchStep;
  trapRef?: RefObject<HTMLDivElement | null>;
}) {
  const at = SWITCH_STEPS.findIndex((s) => s.id === step);
  const current = SWITCH_STEPS[at]?.label ?? "";
  const swallow = (e: KeyboardEvent<HTMLDivElement>) => {
    // Nothing here to act on a key — and nothing behind it may either.
    e.stopPropagation();
    if (e.key === "Escape") e.preventDefault();
  };
  return (
    <div className="dialog-backdrop switch-backdrop" onKeyDown={swallow}>
      <div
        className="dialog switch-dialog"
        role="dialog"
        aria-modal="true"
        aria-busy="true"
        aria-label="Switching spec folder"
        aria-describedby="switch-step"
        tabIndex={-1}
        ref={trapRef}
      >
        <h3>Switching spec folder</h3>
        <p className="switch-target">
          <FolderOpen size={14} aria-hidden="true" />
          <strong>{repoDisplayName(folder)}</strong>
          <span className="switch-path" title={folder}>
            {folder}
          </span>
        </p>
        <ol className="switch-steps" aria-label="Progress">
          {SWITCH_STEPS.map((s, i) => {
            const state = i < at ? "done" : i === at ? "current" : "pending";
            return (
              <li key={s.id} className={`switch-step ${state}`} aria-current={i === at ? "step" : undefined}>
                <span className="switch-mark" aria-hidden="true" />
                {s.label}
                {state === "current" && <span className="switch-ellipsis">…</span>}
              </li>
            );
          })}
        </ol>
        <div
          className="switch-progress"
          role="progressbar"
          aria-label="Loading the folder"
          aria-valuetext={current}
        >
          <i />
        </div>
        <p id="switch-step" className="hint">
          Everything else waits until the folder has loaded.
        </p>
      </div>
    </div>
  );
}

/** The two kinds of folder the app opens (src/server/state.ts FolderKind). */
export type FolderKind = "spec" | "code";

/** One entry on the folder list: a path (or GitHub url) and its kind. */
export interface FolderEntry {
  path: string;
  kind: FolderKind;
}

export const FOLDER_KIND_LABEL: Record<FolderKind, string> = {
  spec: "Specification folder",
  code: "Code repository",
};

/** Takes the server's recentFolders field, dropping anything malformed. */
export function parseRecentFolders(value: unknown): FolderEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((e): FolderEntry[] =>
    e && typeof e === "object" && typeof e.path === "string" && (e.kind === "spec" || e.kind === "code")
      ? [{ path: e.path, kind: e.kind }]
      : [],
  );
}

/**
 * What kind of folder an entry is, as an icon (specs/app/spec-folders
 * .feature.md "The recent folders menu"): a book for a specification
 * folder, code brackets (</>) for a code repository. The kind is its
 * accessible name and tooltip.
 */
export function FolderKindIcon({ kind, size = 14 }: { kind: FolderKind; size?: number }) {
  const Icon = kind === "code" ? CodeXml : BookText;
  return (
    <span className={`folder-kind folder-kind-${kind}`} role="img" aria-label={FOLDER_KIND_LABEL[kind]} title={FOLDER_KIND_LABEL[kind]}>
      <Icon size={size} aria-hidden="true" />
    </span>
  );
}
