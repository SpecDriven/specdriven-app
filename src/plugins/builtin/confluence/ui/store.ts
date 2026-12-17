// Which of the plugin's dialogs is open, outside any component: the ⋯ menu
// items (../client.tsx) open one, and ./ConfluenceDialogs.tsx shows it.

import type { FolderActionContext } from "../../../sdk/client";
import type { FolderFeature } from "./FolderPublishDialog";

/** The folder being published: as the tree names it, with its features — null until the server says which pages they link. */
export interface OpenFolder {
  kind: "folder";
  path: string;
  label: string;
  features: FolderFeature[] | null;
}

export type OpenDialog = { kind: "feature"; file: string } | OpenFolder | null;

let open: OpenDialog = null;
const listeners = new Set<() => void>();

function set(next: OpenDialog): void {
  if (next === open) return;
  open = next;
  for (const l of listeners) l();
}

/** What the server knows of a folder's features: the pages they link, and the parent each was last published under. */
async function folderFeatures(path: string): Promise<Map<string, FolderFeature>> {
  try {
    const res = await fetch(`/api/folders/${encodeURIComponent(path)}/confluence`);
    if (res.ok) {
      const data = (await res.json()) as { features: FolderFeature[] };
      return new Map(data.features.map((f) => [f.file, f]));
    }
  } catch {
    // Without the server's answer every feature reads as a new page; the
    // publish itself still finds the pages they link.
  }
  return new Map();
}

export const confluenceStore = {
  state: (): OpenDialog => open,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  openFeature(file: string): void {
    set({ kind: "feature", file });
  },
  /** The dialog opens on the folder's features at once, in the tree's order, and fills in when the server has said what they link. */
  async openFolder({ path, label, features }: Pick<FolderActionContext, "path" | "label" | "features">): Promise<void> {
    const loading: OpenFolder = { kind: "folder", path, label, features: null };
    set(loading);
    const known = await folderFeatures(path);
    // Closed, or another opened, while the server answered.
    if (open !== loading) return;
    set({ ...loading, features: features.map((f) => known.get(f.file) ?? { file: f.file, name: f.name }) });
  },
  close(): void {
    set(null);
  },
};
