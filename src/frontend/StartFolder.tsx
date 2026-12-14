// The first-run screen's folder field (specs/ui/app-start.feature.md "one
// field opens a specification folder or a code repository"): one path field
// for both kinds of folder, with the folders opened before in a drop-down
// beside it. The server says which kind a path is (src/server/folderKind.ts);
// this file holds the view and the small decisions around it. App.tsx owns
// the state and the requests, so the markup can be checked on its own
// (tests/startFolder.test.tsx).

import { ChevronDown } from "lucide-react";
import { useState, type RefObject } from "react";
import { Menu, type MenuItem } from "./Menu";
import { repoDisplayName } from "./route";
import { FOLDER_KIND_LABEL, FolderKindIcon, type FolderEntry, type FolderKind } from "./SpecFolders";

/** What POST /api/folder-kind answers (src/server/folderKind.ts FolderKindResult). */
export interface FolderVerdict {
  kind: "url" | "spec" | "code" | "missing" | "not-a-folder";
  /** What to open: the input as typed, a leading `~` expanded. */
  open: string;
  /** The folder's absolute path. */
  path: string;
  /** The folder's own name. */
  name: string;
  buildTool?: string;
}

/** Takes the server's answer, or null when it is not one. */
export function parseFolderVerdict(value: unknown): FolderVerdict | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const kinds = ["url", "spec", "code", "missing", "not-a-folder"];
  if (typeof v.kind !== "string" || !kinds.includes(v.kind)) return null;
  if (typeof v.open !== "string" || typeof v.path !== "string" || typeof v.name !== "string") return null;
  return {
    kind: v.kind as FolderVerdict["kind"],
    open: v.open,
    path: v.path,
    name: v.name,
    ...(typeof v.buildTool === "string" ? { buildTool: v.buildTool } : {}),
  };
}

/**
 * What the screen does with a verdict:
 * - "spec": open `open` as a specification folder (a url is cloned first;
 *   a missing folder is asked about before it is made)
 * - "code": open `path` as a code repository — every folder that is not a
 *   specification folder; nothing is asked
 * - "refuse": the path names something that is not a folder
 */
export type StartFolderStep = "spec" | "code" | "refuse";

export function startFolderStep(verdict: FolderVerdict): StartFolderStep {
  switch (verdict.kind) {
    case "url":
    case "spec":
    case "missing":
      return "spec";
    case "code":
      return "code";
    case "not-a-folder":
      return "refuse";
  }
}

/**
 * The kind a typed path was opened as before, when the folder list knows it
 * as exactly one kind — then nothing needs detecting. Null when the list
 * has no such path, or has it as both.
 */
export function recentKindOf(recent: readonly FolderEntry[], path: string): FolderKind | null {
  const kinds = new Set(recent.filter((f) => f.path === path).map((f) => f.kind));
  return kinds.size === 1 ? [...kinds][0]! : null;
}

/**
 * Whether the first-run screen is on show. A window with no folder open
 * shows it — except a window that was opened for a folder
 * (specs/app/multiple-windows.feature.md "Opening a window") while it is
 * opening that folder: it shows the app's loading look and then the folder,
 * and never the question of where the work is. The screen comes up after
 * all when the folder did not open, so the reason has somewhere to be read.
 */
export function showsFirstRun(needsFolder: boolean, openingOwnFolder: boolean): boolean {
  return needsFolder && !openingOwnFolder;
}

/**
 * The folder field of the first-run screen, inside the screen's form: the
 * path, the recent folders behind a ▾ on the field, Browse… where there is
 * a native chooser, and the one button that opens the folder.
 */
export function StartFolderField({
  inputRef,
  recent,
  busy,
  error,
  onPickRecent,
  onEdit,
  onBrowse,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  /** The folders opened before, newest first. */
  recent: readonly FolderEntry[];
  busy: boolean;
  error: string | null;
  /** A recent folder was picked: the field is already filled with its path. */
  onPickRecent: (folder: FolderEntry) => void;
  /** The path was edited by hand: the kind a recent pick carried no longer holds. */
  onEdit: () => void;
  /** The native folder chooser, where there is one. */
  onBrowse?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const items = recent.slice(0, 10).map(
    (folder): MenuItem => ({
      id: `${folder.kind}:${folder.path}`,
      label: repoDisplayName(folder.path),
      description: folder.path,
      icon: <FolderKindIcon kind={folder.kind} size={13} />,
      title: `${FOLDER_KIND_LABEL[folder.kind]} — ${folder.path}`,
      onSelect: () => {
        const input = inputRef.current;
        if (input) {
          input.value = folder.path;
          input.focus();
        }
        onPickRecent(folder);
      },
    }),
  );
  return (
    <>
      <p>Enter the path to a specification folder or a code repository:</p>
      <div className="input-row">
        <div className={`start-folder${items.length > 0 ? " has-recent" : ""}`}>
          <input
            ref={inputRef}
            name="repo"
            placeholder="/path/to/folder"
            aria-label="Folder path"
            autoFocus
            onInput={onEdit}
          />
          {items.length > 0 && (
            <>
              <button
                type="button"
                className="ibtn start-recent-toggle"
                title="Recent folders"
                aria-label="Recent folders"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                disabled={busy}
                onClick={() => setMenuOpen((o) => !o)}
              >
                <ChevronDown size={14} aria-hidden="true" />
              </button>
              <Menu
                open={menuOpen}
                onClose={() => setMenuOpen(false)}
                label="Recent folders"
                className="start-recent-menu"
                containerSelector=".start-folder"
                items={items}
              />
            </>
          )}
        </div>
        {onBrowse && (
          <button type="button" className="browse" onClick={onBrowse}>
            Browse…
          </button>
        )}
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? "Opening…" : "Open this folder"}
      </button>
      <p className="hint">
        A folder specdriven.app keeps specifications in (its <code>.specdriven</code> folder holds them) opens as
        specifications; any other folder opens as a code repository.
      </p>
      {error && <p className="error">{error}</p>}
    </>
  );
}
