// The sources of an import (specs/jira-wiki-import.feature.md "The sources:
// up to five issues and five pages"): which urls are Jira issues and which
// Confluence pages, and how many of each one import may read. Shared by the
// host half (./propose.ts, ./routes.ts) and the dialog, which hints before
// anything is sent — so it imports nothing: each half hands in the url
// readers of its own SDK (`classifyWith`).

export const MAX_JIRA_SOURCES = 5;
export const MAX_WIKI_SOURCES = 5;
/** Scenarios proposed per turn; what the sources hold beyond that is named, not written. */
export const MAX_SCENARIOS = 15;

/** A Confluence page a url names (its id, or its space and title, beside the wiki). */
export interface PageRef {
  base: string;
  pageId?: string;
  spaceKey?: string;
  title?: string;
}

/** A url the dialog accepted: which service, and what it names there. */
export type SourceRef =
  | { kind: "jira"; url: string; base: string; key: string }
  | { kind: "wiki"; url: string; base: string; page: PageRef };

/** The url readers a half of the plugin has from its SDK. */
export interface UrlReaders {
  parseJiraIssueUrl(url: string): { base: string; key: string } | null;
  parseConfluencePageUrl(url: string): PageRef | null;
}

/** What a url names, or null when it is neither a Jira issue nor a Confluence page. */
export function classifyWith(readers: UrlReaders): (url: string) => SourceRef | null {
  return (url) => {
    const trimmed = url.trim();
    const issue = readers.parseJiraIssueUrl(trimmed);
    if (issue) return { kind: "jira", url: trimmed, base: issue.base, key: issue.key };
    const page = readers.parseConfluencePageUrl(trimmed);
    if (page) return { kind: "wiki", url: trimmed, base: page.base, page };
    return null;
  };
}

/** What is wrong with a set of sources as a whole, or null. */
export function sourcesProblem(refs: SourceRef[]): string | null {
  if (refs.length === 0) return "Add at least one Jira issue or Confluence page.";
  if (refs.filter((r) => r.kind === "jira").length > MAX_JIRA_SOURCES) {
    return `At most ${MAX_JIRA_SOURCES} Jira issues can be read at once.`;
  }
  if (refs.filter((r) => r.kind === "wiki").length > MAX_WIKI_SOURCES) {
    return `At most ${MAX_WIKI_SOURCES} Confluence pages can be read at once.`;
  }
  return null;
}

/** A site an import can read from: one its reader holds a token for on this device. */
export interface ImportSite {
  base: string;
}

/**
 * Whether the app reads a kind of source a plugin supplies — "jira" while
 * the Jira plugin is on, "wiki" while Confluence's is — from `GET /api/state`'s `importKinds`.
 */
export function importsKind(state: { importKinds?: unknown }, kind: string): boolean {
  return Array.isArray(state.importKinds) && state.importKinds.includes(kind);
}

/** The refusal for a Jira issue while nothing reads Jira: the Jira plugin is off, or not installed. */
export const JIRA_OFF = "Jira is off; turn on the Jira plugin in Settings → Plugins.";

/** The refusal for a wiki page while nothing reads Confluence: its plugin is off, or not installed. */
export const CONFLUENCE_OFF = "Confluence is off; turn on the Confluence plugin in Settings → Plugins.";
