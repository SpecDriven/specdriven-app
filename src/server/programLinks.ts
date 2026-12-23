// The link a feature or a scenario holds under one tool's name, and the
// record a plugin keeps on a feature (specs/app/plugins.feature.md "A plugin
// takes a tool's links as its own"): what a plugin reads and writes through
// the SDK, so where the document keeps them stays the app's business and one
// build of a plugin runs on both sides of a format change. Pure — both
// halves of a plugin use it.
//
// Today a scenario holds one ticket and one qTest link, and only qTest's
// module is recorded; these functions are where that shows.

import {
  isExternalLink,
  isQtestLink,
  type ExternalLink,
  type Feature,
  type QtestModule,
  type Scenario,
} from "./parser";

/** Whether two tool names are the same one: case and outer spaces aside. */
export function sameLinkProgram(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

const isQtestProgram = (program: string) => isQtestLink({ program, ticket: "", url: "" });

/** A feature, as told from a scenario: it has scenarios. */
const isFeature = (holder: Feature | Scenario): holder is Feature => "scenarios" in holder;

/** The link a feature or a scenario holds under a tool's name, if it has one. */
export function linkOfProgram(holder: Feature | Scenario, program: string): ExternalLink | undefined {
  if (isQtestProgram(program)) return holder.qtest;
  if (isFeature(holder)) return holder.links?.find((l) => sameLinkProgram(l.program, program));
  return holder.link && sameLinkProgram(holder.link.program, program) ? holder.link : undefined;
}

/**
 * The feature or scenario with its link under a tool's name set, or cleared
 * for null; every other link stays. Throws for a link that is not one, one
 * under another name, and for a scenario whose one ticket is another tool's.
 */
export function withLinkOfProgram<T extends Feature | Scenario>(
  holder: T,
  program: string,
  link: ExternalLink | null,
): T {
  if (link && (!isExternalLink(link) || !sameLinkProgram(link.program, program))) {
    throw new Error(`Not a ${program} link: ${link.program}:${link.ticket}`);
  }
  if (isQtestProgram(program)) {
    const { qtest: _before, ...rest } = holder;
    return (link ? { ...rest, qtest: link } : rest) as T;
  }
  if (isFeature(holder)) {
    const { links: before = [], ...rest } = holder;
    const at = before.findIndex((l) => sameLinkProgram(l.program, program));
    const others = before.filter((l) => !sameLinkProgram(l.program, program));
    const links = link ? others.toSpliced(at === -1 ? others.length : at, 0, link) : others;
    return (links.length > 0 ? { ...rest, links } : rest) as T;
  }
  const { link: ticket, ...rest } = holder;
  if (ticket && !sameLinkProgram(ticket.program, program)) {
    if (!link) return holder;
    throw new Error(`The scenario already links ${ticket.program}:${ticket.ticket}`);
  }
  return (link ? { ...rest, link } : rest) as T;
}

/** What a plugin keeps on a feature: a flat record, in the document only. */
export type FeaturePluginRecord = Record<string, string>;

/** The plugin whose record the document has a place for today. */
const RECORDED_PLUGIN = "qtest";

/** The record a plugin keeps on a feature, or undefined when it has none. */
export function featurePluginRecord(feature: Feature, plugin: string): FeaturePluginRecord | undefined {
  return plugin === RECORDED_PLUGIN && feature.qtestModule ? { ...feature.qtestModule } : undefined;
}

/** A plugin's record as the document stores it; throws for one it has no place for. */
export function recordedModule(plugin: string, record: FeaturePluginRecord): QtestModule {
  const { id, parentUrl } = record;
  if (plugin !== RECORDED_PLUGIN || typeof id !== "string" || typeof parentUrl !== "string") {
    throw new Error(`This version of the app keeps no such record for the plugin "${plugin}"`);
  }
  return { id, parentUrl };
}
