// The feature page's extension points (specs/app/plugins.feature.md "A
// plugin adds an action to a feature's ⋯ menu"): a plugin's browser half
// registers items for the open feature's ⋯ menu, and dialogs the Specs tab
// renders beside its own — whatever the pane shows, like the Confluence
// publish dialog. qTest's publishing (the `qtest` marketplace plugin,
// SpecDriven/plugins plugins/qtest) is the first to use them: its two menu items open its own dialogs, which write
// what the server answered back into the open feature through the host.

import type { ComponentType, ReactNode } from "react";
import type { Feature } from "../../server/parser";
import type { ConfluencePublishResult } from "../../frontend/confluencePublish";
import { Registry, type Confirm, type Prompt } from "./tabs";

/** The feature a ⋯ menu belongs to, and where the app runs. */
export interface FeatureActionContext {
  /** The feature's file, relative to the data folder (`specs/billing/invoice.feature.md`). */
  file: string;
  feature: Feature;
  /** Demo mode: nothing is written. */
  demo: boolean;
  /** The hosted app: no local machine, no device tokens. */
  hosted: boolean;
}

/** What the app lends a menu item while it runs. */
export interface FeatureActionApp {
  confirm: Confirm;
  prompt: Prompt;
}

/** One item a plugin adds to a feature's ⋯ menu. */
export interface FeatureAction {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Where it sits among the plugins' items, after the core's own; ties by id. */
  order: number;
  /** Whether to offer it for this feature; absent is always. */
  when?(ctx: FeatureActionContext): boolean;
  run(ctx: FeatureActionContext, app: FeatureActionApp): void | Promise<void>;
}

/** What a plugin's feature dialog is rendered with. */
export interface FeatureDialogProps {
  /** The feature open in the pane, or null while none is. */
  file: string | null;
  feature: Feature | null;
  demo: boolean;
  hosted: boolean;
  /**
   * A server answer that carries the feature as saved (`{ content, parsed }`):
   * the open page shows it, as saved. Ignored once another feature is open.
   */
  applyFeature(file: string, data: { content: string; parsed?: Feature }): void;
  /** A page the dialog published to Confluence: the feature links it, and the toast says so. */
  confluencePublished(data: ConfluencePublishResult): void;
  /**
   * A feature the dialog created (an import's): the tree opens the folder it
   * landed in — null for the top level — and the feature opens.
   */
  featureCreated(fileName: string, folder: string | null): void;
  /** The app's settings changed on the server (an import switched Aha! links on): read them again. */
  refreshSettings(): void;
  /** Leave for the Observability page, showing one component's entries. */
  openObservability(component: string): void;
  confirm: Confirm;
}

/** A dialog component a plugin renders beside the Specs tab's own. */
export interface FeatureDialog {
  id: string;
  order: number;
  Component: ComponentType<FeatureDialogProps>;
}

/** The registered ⋯ menu items, in order. */
export const featureActions = new Registry<FeatureAction>((a) => a.order);

/** The registered feature dialogs, in order. */
export const featureDialogs = new Registry<FeatureDialog>((d) => d.order);

/** The items offered for a feature, in order. */
export function visibleFeatureActions(all: readonly FeatureAction[], ctx: FeatureActionContext): FeatureAction[] {
  return all.filter((a) => (a.when ? a.when(ctx) : true));
}

declare module "../kernel" {
  interface Services {
    featureActions: Registry<FeatureAction>;
    featureDialogs: Registry<FeatureDialog>;
  }
}
