// The link a feature or a scenario holds under one tool's name, and the
// record a plugin keeps on a feature (specs/app/plugins.feature.md "A plugin
// takes a tool's links as its own"): what a plugin reads and writes through
// the SDK, so where the document keeps them stays the app's business and one
// build of a plugin runs on both sides of a format change. Pure — both
// halves of a plugin use it.

import {
  isExternalLink,
  sameLinkProgram,
  type ExternalLink,
  type Feature,
  type FeaturePluginRecord,
  type Scenario,
} from "./parser";

export { sameLinkProgram, type FeaturePluginRecord };

/** The link a feature or a scenario holds under a tool's name, if it has one. */
export function linkOfProgram(holder: Feature | Scenario, program: string): ExternalLink | undefined {
  return holder.links?.find((l) => sameLinkProgram(l.program, program));
}

/**
 * The feature or scenario with its link under a tool's name set, or cleared
 * for null; every other link stays, and a new one goes after them. Throws
 * for a link that is not one, or one under another name.
 */
export function withLinkOfProgram<T extends Feature | Scenario>(
  holder: T,
  program: string,
  link: ExternalLink | null,
): T {
  if (link && (!isExternalLink(link) || !sameLinkProgram(link.program, program))) {
    throw new Error(`Not a ${program} link: ${link.program}:${link.ticket}`);
  }
  const { links: before = [], ...rest } = holder;
  const at = before.findIndex((l) => sameLinkProgram(l.program, program));
  const others = before.filter((l) => !sameLinkProgram(l.program, program));
  const links = link ? others.toSpliced(at === -1 ? others.length : at, 0, link) : others;
  return (links.length > 0 ? { ...rest, links } : rest) as T;
}

/** The record a plugin keeps on a feature, or undefined when it has none. */
export function featurePluginRecord(feature: Feature, plugin: string): FeaturePluginRecord | undefined {
  const record = feature.pluginRecords?.[plugin];
  return record ? { ...record } : undefined;
}

/** A plugin's record as the document stores it — text by name; throws for one that is not. */
export function checkedPluginRecord(record: FeaturePluginRecord): FeaturePluginRecord {
  for (const [name, value] of Object.entries(record)) {
    if (typeof value !== "string") throw new Error(`A plugin's record holds text: "${name}" is not`);
  }
  return { ...record };
}
