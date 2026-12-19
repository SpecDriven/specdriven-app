// Where Aha! API keys live (specs/external-links/aha-import.feature.md "An
// Aha! API key is kept per site on this device"): one per Aha! site, on
// this device only, never in settings.yaml or the data repo. The store is
// the app's per-site token service, under the kind's name `aha` — the file
// the keys were kept in while the import was the app's own
// (`aha-tokens.json`, or the desktop app's encrypted `aha-tokens.enc`), so
// a key saved then still counts.

import { sameAhaBase, siteTokens, type SiteTokenKind } from "../../../sdk/host";

export const AHA_TOKENS: SiteTokenKind = { name: "aha", file: "aha-tokens.json", same: sameAhaBase };

const aha = siteTokens(AHA_TOKENS);

/** The default token file: ~/.specdriven/aha-tokens.json ($SPECDRIVEN_HOME). */
export const ahaTokenPath = aha.path;

/** File backend: the web server's, and what tests point at a scratch file. */
export const createAhaFileBackend = aha.fileBackend;

/** Swap the storage backend (tests); resets the cache. */
export const setAhaTokenBackend = aha.setBackend;

/** The sites with a key, and who each signs in as — never the key. */
export const listAhaTokens = aha.list;

/** The key for a site, or null. */
export const ahaToken = aha.token;

/** Keep a key, replacing the one this site had. */
export const saveAhaToken = aha.save;

/** Forget a site's key. */
export const clearAhaToken = aha.clear;
