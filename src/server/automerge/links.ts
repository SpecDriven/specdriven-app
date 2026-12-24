// How a list of links to other tools changes in the document
// (specs/external-links/project-management-jira-linear-etc.feature.md): link
// by link, never the whole list. A ticket and the test case a plugin links
// stand in one list, so two people — or a person and a plugin's publish —
// each changing one of them at the same time must both keep their change.
// The document's list is edited in place, so Automerge merges the two; the
// three-way merge of plain markdown (merge.ts) follows the same rule.

import * as A from "@automerge/automerge";
import {
  dedupeTicketLinks,
  linkKey,
  linksKey,
  oneLinkPerTool,
  sameLinkProgram,
  sameTicket,
  type ExternalLink,
} from "../parser";

/** A plain copy of a link held in the doc (Automerge hands out proxies). */
export function plainLink(link: ExternalLink): ExternalLink {
  return { program: link.program, ticket: link.ticket, url: link.url };
}

/** Which list a set of links is: a scenario holds one per tool, a feature any number. */
export type LinkHolderKind = "feature" | "scenario";

/** The links as a file can hold them: what only a merge can have doubled dropped. */
export function settledLinks(links: readonly ExternalLink[], kind: LinkHolderKind): ExternalLink[] {
  return kind === "scenario" ? oneLinkPerTool(links) : dedupeTicketLinks([...links]);
}

/**
 * For each link of `after`, the index in `before` of the link it is now, or
 * -1 for one that is new: the very same link, else the same ticket with
 * another url or id, else one of the same tool — a ticket replaced by another.
 */
function pairLinks(before: readonly ExternalLink[], after: readonly ExternalLink[]): number[] {
  const pairs = after.map(() => -1);
  const taken = new Set<number>();
  const pass = (same: (a: ExternalLink, b: ExternalLink) => boolean) => {
    after.forEach((link, i) => {
      if (pairs[i] !== -1) return;
      const at = before.findIndex((b, j) => !taken.has(j) && same(b, link));
      if (at === -1) return;
      pairs[i] = at;
      taken.add(at);
    });
  };
  pass((a, b) => linkKey(a) === linkKey(b));
  pass(sameTicket);
  pass((a, b) => sameLinkProgram(a.program, b.program));
  return pairs;
}

/**
 * Bring a doc map's links to `after`, touching only the ones that differ: a
 * link gone from it is deleted, a new one inserted, a changed one replaced
 * whole where it stands — so two peers changing the same link resolve to one
 * of theirs, never a mix, and changing another link disturbs neither.
 */
export function assignLinks(target: { externalLinks?: ExternalLink[] }, after: readonly ExternalLink[] = []): void {
  if (!target.externalLinks) {
    if (after.length > 0) target.externalLinks = after.map(plainLink);
    return;
  }
  const list = target.externalLinks;
  const before = [...list].map(plainLink);
  if (linksKey(before) === linksKey([...after])) return;
  const pairs = pairLinks(before, after);
  for (let i = before.length - 1; i >= 0; i--) {
    if (!pairs.includes(i)) A.deleteAt(list, i);
  }
  // Which link of `before` stands at each place of the list as it is edited.
  const standing = before.map((_, i) => i).filter((i) => pairs.includes(i));
  after.forEach((link, i) => {
    const was = pairs[i]!;
    const at = was === -1 ? -1 : standing.indexOf(was);
    if (at === i) {
      if (linkKey(before[was]) !== linkKey(link)) list[i] = plainLink(link);
      return;
    }
    if (at !== -1) {
      A.deleteAt(list, at);
      standing.splice(at, 1);
    }
    A.insertAt(list, i, plainLink(link));
    standing.splice(i, 0, was);
  });
}

/**
 * Merge two descendants of a common list, link by link: a link one side
 * changed, added or removed is that side's, ours when both changed the same
 * one, and the order is ours with their additions next to where they put them.
 */
export function mergeLinks(
  base: readonly ExternalLink[] = [],
  ours: readonly ExternalLink[] = [],
  theirs: readonly ExternalLink[] = [],
  kind: LinkHolderKind,
): ExternalLink[] | undefined {
  const done = (links: readonly ExternalLink[]) => (links.length > 0 ? links.map(plainLink) : undefined);
  const key = (links: readonly ExternalLink[]) => linksKey([...links]);
  if (key(theirs) === key(base) || key(theirs) === key(ours)) return done(ours);
  if (key(ours) === key(base)) return done(theirs);

  const ourPairs = pairLinks(base, ours);
  const theirPairs = pairLinks(base, theirs);
  const merged: ExternalLink[] = [];
  ours.forEach((link, i) => {
    const from = ourPairs[i]!;
    if (from === -1) return void merged.push(link); // we added it
    const unchanged = linkKey(link) === linkKey(base[from]);
    const at = theirPairs.indexOf(from);
    if (at === -1) {
      if (!unchanged) merged.push(link); // they removed what we changed: ours
      return;
    }
    merged.push(unchanged ? theirs[at]! : link);
  });
  theirs.forEach((link, i) => {
    if (theirPairs[i] !== -1) return;
    const taken = (l: ExternalLink) =>
      kind === "scenario" ? sameLinkProgram(l.program, link.program) : sameTicket(l, link);
    if (merged.some(taken)) return;
    const before = theirs[i - 1];
    const at = before === undefined ? 0 : merged.findIndex((l) => sameTicket(l, before)) + 1;
    merged.splice(before !== undefined && at === 0 ? merged.length : at, 0, link);
  });
  return done(settledLinks(merged, kind));
}
