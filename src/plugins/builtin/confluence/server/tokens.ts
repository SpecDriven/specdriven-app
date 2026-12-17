// Where Confluence personal access tokens live
// (specs/external-links/confluence-wiki.feature.md "A Confluence token is
// kept per wiki on this device"): one per wiki, on this device only — never
// in settings.yaml or the data repo. The app's per-site token store keeps
// them: a 0600 JSON file, `confluence-tokens.json`, under the app's home, or
// on the desktop an OS-encrypted `confluence-tokens.enc` (Electron
// safeStorage, handed to every plugin's kind by name) — the files
// Confluence kept when it was built in, so a token saved then still counts.

import { sameConfluenceBase, siteTokens, type SiteTokenKind } from "../../../sdk/host";

/** Confluence's kind of site: its store's name, its file, and when two urls are one wiki. */
export const CONFLUENCE_TOKENS: SiteTokenKind = {
  name: "confluence",
  file: "confluence-tokens.json",
  same: sameConfluenceBase,
};

const confluence = siteTokens(CONFLUENCE_TOKENS);

/** File backend, used by the web server and as the desktop fallback: ~/.specdriven/confluence-tokens.json ($SPECDRIVEN_HOME). */
export const createConfluenceFileBackend = confluence.fileBackend;

/** Swap the storage backend (tests); resets the cache. */
export const setConfluenceTokenBackend = confluence.setBackend;

/** The wikis with a token, and who each signs in as — never the token. */
export const listConfluenceTokens = confluence.list;

/** The token for a wiki, or null. */
export const confluenceToken = confluence.token;

/** Keep a token, replacing the one this wiki had. */
export const saveConfluenceToken = confluence.save;

/** Forget a wiki's token. */
export const clearConfluenceToken = confluence.clear;
