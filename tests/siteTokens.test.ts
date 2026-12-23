// The per-site token stores as the app calls them: the Promise functions of
// one kind (src/server/siteTokens.ts) — Jira's, and Aha!'s, named here the way the
// jira and the import-specs plugins name them — run on the app's own runtime.
// The service underneath is tested in tests/persistence/siteTokens.test.ts.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sameAhaBase } from "../src/server/ahaUrl";
import { sameJiraBase } from "../src/server/jiraUrl";
import { setSiteTokenBackendFactory, siteTokens } from "../src/server/siteTokens";
import type { SiteTokenBackend, SiteTokenRecord } from "../src/server/siteTokenModel";

const jira = siteTokens({ name: "jira", file: "jira-tokens.json", same: sameJiraBase });
const {
  clear: clearJiraToken,
  fileBackend: createJiraFileBackend,
  token: jiraToken,
  list: listJiraTokens,
  save: saveJiraToken,
  setBackend: setJiraTokenBackend,
} = jira;
const {
  fileBackend: createAhaFileBackend,
  token: ahaToken,
  save: saveAhaToken,
  setBackend: setAhaTokenBackend,
} = siteTokens({ name: "aha", file: "aha-tokens.json", same: sameAhaBase });
type JiraTokenBackend = SiteTokenBackend;
type JiraTokenRecord = SiteTokenRecord;

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "specdriven-site-tokens-"));
  setJiraTokenBackend(createJiraFileBackend(join(home, "jira-tokens.json")));
  setAhaTokenBackend(createAhaFileBackend(join(home, "aha-tokens.json")));
});

afterEach(async () => {
  setJiraTokenBackend(createJiraFileBackend());
  setAhaTokenBackend(createAhaFileBackend());
  await rm(home, { recursive: true, force: true });
});

const ACME: JiraTokenRecord = { base: "https://jira.acme.test", token: "acme-token", user: "Ada" };
const OTHER: JiraTokenRecord = { base: "https://jira.other.test", token: "other-token", user: "Grace" };

test("the list of sites names who each token signs in as and never carries a token", async () => {
  await saveJiraToken(ACME);
  await saveJiraToken(OTHER);
  const listed = await listJiraTokens();
  expect(listed).toEqual([
    { base: ACME.base, user: "Ada" },
    { base: OTHER.base, user: "Grace" },
  ]);
  expect(JSON.stringify(listed)).not.toContain("token");
  expect(await jiraToken(`${ACME.base}/`)).toEqual(ACME);

  await clearJiraToken(ACME.base);
  expect(await jiraToken(ACME.base)).toBe(null);
  expect(await listJiraTokens()).toEqual([{ base: OTHER.base, user: "Grace" }]);
});

test("tokens for several sites saved at once are all kept", async () => {
  const sites = Array.from({ length: 6 }, (_, i) => ({ base: `https://jira-${i}.acme.test`, token: `t${i}`, user: "" }));
  await Promise.all(sites.map((site) => saveJiraToken(site)));
  expect((await listJiraTokens()).map((s) => s.base).sort()).toEqual(sites.map((s) => s.base));
  const onDisk = JSON.parse(await readFile(join(home, "jira-tokens.json"), "utf8")) as JiraTokenRecord[];
  expect(onDisk.map((r) => r.token).sort()).toEqual(sites.map((s) => s.token));
});

test("one kind's tokens are not another's", async () => {
  await saveJiraToken(ACME);
  expect(await ahaToken(ACME.base)).toBe(null);
  await saveAhaToken({ base: "https://acme.aha.io", token: "aha-key", user: "Ada" });
  expect((await listJiraTokens()).map((s) => s.base)).toEqual([ACME.base]);
});

test("a backend that refuses rejects with its own error, and what was saved before stays", async () => {
  const refusal = new Error("keychain is locked");
  const locked: JiraTokenBackend = {
    load: async () => [ACME],
    save: async () => {
      throw refusal;
    },
    clear: async () => {
      throw refusal;
    },
  };
  setJiraTokenBackend(locked);
  expect(await saveJiraToken(OTHER).catch((e) => e)).toBe(refusal);
  expect(await clearJiraToken(ACME.base).catch((e) => e)).toBe(refusal);
  expect(await listJiraTokens()).toEqual([{ base: ACME.base, user: "Ada" }]);
});

test("a plugin's kind is kept by the desktop's factory, named after the kind", async () => {
  // What the desktop app hands every kind it cannot name up front (qTest's).
  const kept: SiteTokenRecord[] = [];
  const named: string[] = [];
  const backend: SiteTokenBackend = {
    load: async () => kept,
    save: async (records) => {
      kept.splice(0, kept.length, ...records);
    },
    clear: async () => {
      kept.splice(0);
    },
  };
  const acme = siteTokens({ name: "acme-plugin", file: "acme-plugin-tokens.json", same: (a, b) => a === b });
  setSiteTokenBackendFactory((kind) => {
    named.push(`${kind.name}-tokens.enc`);
    return backend;
  });
  try {
    await acme.save({ base: "https://acme.test", token: "t", user: "Ada" });
    expect(kept).toEqual([{ base: "https://acme.test", token: "t", user: "Ada" }]);
    expect(await acme.list()).toEqual([{ base: "https://acme.test", user: "Ada" }]);
    // Other kinds already in use in this process (qTest's) move over too; this one was named once.
    expect(named.filter((n) => n === "acme-plugin-tokens.enc")).toHaveLength(1);
  } finally {
    setSiteTokenBackendFactory(null);
  }
});

