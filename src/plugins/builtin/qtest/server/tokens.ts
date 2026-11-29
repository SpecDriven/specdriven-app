// Where qTest bearer tokens live (specs/external-links/qtest-test-cases
// .feature.md "One qTest token is kept on this device"): stored per site,
// though the Settings route keeps one only, on this device only — never in
// settings.yaml or the data repo. The app's per-site token store keeps
// them: a 0600 JSON file, `qtest-tokens.json`, under the app's home, or on
// the desktop an OS-encrypted `qtest-tokens.enc` (Electron safeStorage,
// handed to every plugin's kind by name) — the files qTest kept when it was
// built in, so a token saved then still counts.

import { sameQtestBase, siteTokens, type SiteTokenKind, type SiteTokenRecord } from "../../../sdk/host";

/** qTest's kind of site: its store's name, its file, and when two urls are one site. */
export const QTEST_TOKENS: SiteTokenKind = { name: "qtest", file: "qtest-tokens.json", same: sameQtestBase };

/**
 * A qTest site (normalizeQtestBase), the token for it, and — as `user` —
 * what the token reached when it was saved ("3 projects"), for Settings to
 * show.
 */
export type QtestTokenRecord = SiteTokenRecord;

export const QTEST_TOKEN_FILE = QTEST_TOKENS.file;

/**
 * The token alone, from what was pasted: qTest's API & SDK page shows it as
 * "Bearer <token>", so a leading "Bearer " (any case) comes off.
 */
export function bareQtestToken(pasted: string): string {
  return pasted.trim().replace(/^bearer\s+/i, "").trim();
}

const qtest = siteTokens(QTEST_TOKENS);

/** The default token file: ~/.specdriven/qtest-tokens.json ($SPECDRIVEN_HOME). */
export const qtestTokenPath = qtest.path;

/** File backend, used by the web server and as the desktop fallback. */
export const createQtestFileBackend = qtest.fileBackend;

/** Swap the storage backend (tests); resets the cache. */
export const setQtestTokenBackend = qtest.setBackend;

/** The sites with a token, and what each reaches — never the token. */
export const listQtestTokens = qtest.list;

/** The token for a site, or null. */
export const qtestToken = qtest.token;

/** Keep a token, replacing the one this site had. */
export const saveQtestToken = qtest.save;

/** Forget a site's token. */
export const clearQtestToken = qtest.clear;
