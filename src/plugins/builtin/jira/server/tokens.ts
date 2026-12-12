// Where Jira personal access tokens live
// (specs/jira-integration/jira-plugin.feature.md "Tokens stay on this
// device"): one per site, on this device only — never in settings.yaml or
// the data repo. The app's per-site token store keeps them: a 0600 JSON
// file, `jira-tokens.json`, under the app's home, or on the desktop an
// OS-encrypted `jira-tokens.enc` (Electron safeStorage, handed to every
// plugin's kind by name) — the files Jira kept when it was built in, so a
// token saved then still counts ("Tokens saved before the move still
// count").

import { sameJiraBase, siteTokens, type SiteTokenKind } from "../../../sdk/host";

/** Jira's kind of site: its store's name, its file, and when two urls are one site. */
export const JIRA_TOKENS: SiteTokenKind = { name: "jira", file: "jira-tokens.json", same: sameJiraBase };

const jira = siteTokens(JIRA_TOKENS);

/** File backend, used by the web server and as the desktop fallback: ~/.specdriven/jira-tokens.json ($SPECDRIVEN_HOME). */
export const createJiraFileBackend = jira.fileBackend;

/** Swap the storage backend (tests); resets the cache. */
export const setJiraTokenBackend = jira.setBackend;

/** The sites with a token, and who each signs in as — never the token. */
export const listJiraTokens = jira.list;

/** The token for a site, or null. */
export const jiraToken = jira.token;

/** Keep a token, replacing the one this site had. */
export const saveJiraToken = jira.save;

/** Forget a site's token. */
export const clearJiraToken = jira.clear;
