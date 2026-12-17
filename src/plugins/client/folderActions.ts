// The Specs tree's extension point (specs/app/plugins.feature.md "A plugin
// adds an action to a folder's ⋯ menu"): a plugin's browser half registers
// items for a folder's ⋯ menu, beside those for a feature's
// (./featureActions.ts). An item opens a dialog of the plugin's own — one
// registered as a feature dialog, which the Specs tab renders whatever the
// pane shows. Confluence's "Publish to Confluence…" is the first to use it.

import type { ReactNode } from "react";
import type { FeatureActionApp } from "./featureActions";
import { Registry } from "./tabs";

/** A feature under the folder, as the tree lists it. */
export interface FolderActionFeature {
  /** Relative to the data folder (`specs/billing/invoice.feature.md`). */
  file: string;
  name: string;
}

/** The folder a ⋯ menu belongs to, and where the app runs. */
export interface FolderActionContext {
  /** The folder's path in the data folder (`specs/billing`). */
  path: string;
  /** The folder as the tree names it. */
  label: string;
  /** Every feature under it, its subfolders' included, in the tree's order. */
  features: FolderActionFeature[];
  /** Demo mode: nothing is written. */
  demo: boolean;
  /** The hosted app: no local machine, no device tokens. */
  hosted: boolean;
}

/** One item a plugin adds to a folder's ⋯ menu. */
export interface FolderAction {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Where it sits among the plugins' items; ties by id. */
  order: number;
  /** Whether to offer it for this folder; absent is always. */
  when?(ctx: FolderActionContext): boolean;
  run(ctx: FolderActionContext, app: FeatureActionApp): void | Promise<void>;
}

/** The registered ⋯ menu items, in order. */
export const folderActions = new Registry<FolderAction>((a) => a.order);

/** The items offered for a folder, in order. */
export function visibleFolderActions(all: readonly FolderAction[], ctx: FolderActionContext): FolderAction[] {
  return all.filter((a) => (a.when ? a.when(ctx) : true));
}

declare module "../kernel" {
  interface Services {
    folderActions: Registry<FolderAction>;
  }
}
