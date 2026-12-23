// A tool whose links are a plugin's (specs/app/plugins.feature.md "A plugin
// takes a tool's links as its own"): a link line `[Tool:ID](url)` is a ticket
// unless a plugin claims the tool. The plugin's browser half registers the
// tool's name with what the app shows for it: a chip in the feature's
// header, a field in the scenario editor. A scenario's card shows the
// claimed link by itself. The claim says what is shown and edited, never how
// a file is read. The host half claims the name too
// (src/plugins/host/services.ts LinkClaims), for what the server refuses.

import type { ComponentType } from "react";
import type { ExternalLink, Feature, Scenario } from "../../server/parser";
import { sameLinkProgram } from "../../server/programLinks";
import { Registry } from "./tabs";

/** What the chip in a feature's header is rendered with. */
export interface FeatureLinkChipProps {
  /** The feature's file, relative to the data folder. */
  file: string;
  feature: Feature;
  /** The feature's link under the plugin's tool, if it has one. */
  link: ExternalLink | undefined;
  /**
   * Save the feature with this link, or without one for null. Resolves to
   * null once saved — the app says so — or to why it was not.
   */
  saveLink(link: ExternalLink | null): Promise<string | null>;
}

/** What the field in the scenario editor is rendered with. */
export interface ScenarioLinkFieldProps {
  scenario: Scenario;
  /** The scenario's link under the plugin's tool, if it has one. */
  link: ExternalLink | undefined;
  /** The fields make this link, or null for none: the scenario follows, and autosave carries it. */
  onLink(link: ExternalLink | null): void;
  /**
   * What is typed is not a link yet, and why; null once it is, or is empty.
   * While it stands, Propose and Publish stop on it.
   */
  onProblem(problem: string | null): void;
  /** Why the last Propose or Publish was stopped by this field, for it to show. */
  error: string | null;
}

/** One tool a plugin claims. */
export interface LinkProgram {
  id: string;
  /** The tool as its link lines name it (`qTest`); case aside when read. */
  program: string;
  /** Where its chip and field sit among the plugins'; ties by id. */
  order: number;
  /** What a ticket entered under the tool's name is refused with. */
  refusal: string;
  /** The field's heading in the scenario editor. */
  label: string;
  /** The chip in a feature's header, its popover included. */
  FeatureChip?: ComponentType<FeatureLinkChipProps>;
  /** The field in the scenario editor; it keeps what is typed itself. */
  ScenarioField?: ComponentType<ScenarioLinkFieldProps>;
}

/** The claimed tools, in order. */
export const linkPrograms = new Registry<LinkProgram>((p) => p.order);

/** The claim on a tool's name, or undefined when its links are tickets. */
export function claimOnProgram(program: string, all: readonly LinkProgram[] = linkPrograms.list()): LinkProgram | undefined {
  return all.find((p) => sameLinkProgram(p.program, program));
}

declare module "../kernel" {
  interface Services {
    linkPrograms: Registry<LinkProgram>;
  }
}
