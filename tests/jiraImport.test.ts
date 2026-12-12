// Automates specs/jira-wiki-import.feature.md through the routes: the
// issues and pages read and handed to an agent plugin's one-shot turn for a
// title and scenarios, and the review step's create. Jira issues are read
// by whatever reader a plugin registers (specs/app/plugins.feature.md "A
// plugin reads a kind of source for the import") — here a stand-in that
// answers as the Jira plugin's does; the plugin itself is automated in
// jiraPlugin.test.ts. Confluence is a loopback stub answering as Server /
// Data Center does; the agent is a fake provider that records what it was
// asked.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agents } from "../src/plugins/host/agents";
import type { OneShotRequest, OneShotResult } from "../src/plugins/host/agents";
import { importReaders, syncPlugins } from "../src/plugins/host/loader";
import type { ImportReader } from "../src/plugins/host/services";
import { handleApi, reloader } from "../src/server/api";
import { createConfluenceFileBackend, setConfluenceTokenBackend } from "../src/server/confluenceTokens";
import { createFeature } from "../src/server/features";
import { classifySource } from "../src/server/importSources";
import { IMPORT_AGENT_MISSING, ImportError, JIRA_OFF, readSources, SOURCE_MAX } from "../src/server/jiraWikiImport";
import { writeState } from "../src/server/state";
import { fakeProvider } from "./helpers/fakeAgent";

const GOOD = "pat-good";

let server: ReturnType<typeof Bun.serve>;
let site: string;
let seen: { method: string; path: string; auth: string | null }[];

const problem = (status: number, message: string) => Response.json({ errorMessages: [message] }, { status });

function stub(): string {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization");
      seen.push({ method: req.method, path: url.pathname + url.search, auth });
      if (url.pathname === "/rest/api/user/current") {
        if (auth !== `Bearer ${GOOD}`) return problem(401, "Unauthorized");
        return Response.json({ type: "known", username: "dvydra", displayName: "David V" });
      }
      if (auth !== `Bearer ${GOOD}`) return problem(401, "Unauthorized");
      if (url.pathname === "/rest/api/content/55") {
        return Response.json({
          id: "55",
          title: "Quote Policy",
          space: { key: "ABC" },
          version: { number: 3 },
          ancestors: [],
          body: { export_view: { value: "<h1>Quotes</h1><p>Quotes are <em>free</em>.</p>" } },
          _links: { base: site, webui: "/spaces/ABC/pages/55/Quote+Policy" },
        });
      }
      return problem(404, "Not found");
    },
  });
  return `http://127.0.0.1:${server.port}`;
}

let root: string;
let home: string;
let data: string;
let asked: OneShotRequest[];
let answer: OneShotResult | Error;
let dispose: (() => void) | null;
/** The Jira sites the stand-in reader holds a token for, and what it was asked to read. */
let jiraSites: string[];
let read: { url: string; base: string; key: string }[];
let dropReader: (() => void) | null;

/** A reader of Jira issues as a plugin registers one: its sites, an issue as markdown, a refusal with its status. */
const standIn: ImportReader = {
  sites: async () => jiraSites.map((base) => ({ base })),
  async read(ref) {
    read.push(ref);
    if (ref.key === "ABC-404") {
      throw Object.assign(new Error("Jira reports no such issue, or the token cannot see it."), { status: 404 });
    }
    return {
      url: `${ref.base}/browse/${ref.key}`,
      title: ref.key,
      text: `Summary: ${ref.key} summary\n\nDescription:\nThe **description** of the issue.`,
    };
  },
};
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;
const realHosted = process.env.SPECDRIVEN_HOSTED;
const realDemo = process.env.DEMO_MODE;

const proposal = (over: Record<string, unknown> = {}) => ({
  title: "Quote Policy",
  scenarios: [
    { name: "Basic quote", body: "- Given: an account\n- Then: a quote", sources: ["ABC-1"] },
    { name: "Declined quote", body: "- Given: no account\n- Then: no quote", sources: ["Quote Policy"] },
  ],
  more: [] as string[],
  ...over,
});
const success = (structured: unknown): OneShotResult => ({ text: JSON.stringify(structured), structured, isError: false });

function registerAgent(id: string, rank: number, label = id) {
  const { provider } = fakeProvider({
    id,
    label,
    rank,
    missingMessage: `${label} CLI not found`,
    capabilities: { oneShot: true },
    oneShot: async (req) => {
      asked.push(req);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  return agents.register(provider);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-jira-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-jira-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  delete process.env.DEMO_MODE;
  setConfluenceTokenBackend(createConfluenceFileBackend(join(home, "confluence-tokens.json")));
  data = join(root, "data");
  await createFeature(data, "Seed");
  // Confluence on, and a reader of Jira issues registered the way a plugin
  // registers one — the Jira plugin itself is off; the off cases take the
  // reader away or set their own state.
  await writeState({ dataRepo: data, confluenceEnabled: true }, root);
  await syncPlugins({ jiraEnabled: false });
  jiraSites = [];
  read = [];
  dropReader = importReaders.add("jira", standIn);
  seen = [];
  asked = [];
  answer = success(proposal());
  site = stub();
  dispose = registerAgent("claude", 10, "Claude");
});

afterEach(async () => {
  reloader.stop();
  server.stop(true);
  dispose?.();
  dispose = null;
  dropReader?.();
  dropReader = null;
  setConfluenceTokenBackend(createConfluenceFileBackend());
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  for (const [name, value] of [
    ["SPECDRIVEN_ROOT", realRoot],
    ["SPECDRIVEN_HOME", realHome],
    ["SPECDRIVEN_HOSTED", realHosted],
    ["DEMO_MODE", realDemo],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = (await handleApi(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  ))!;
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

/** The stand-in reader holds a token for the site. */
const saveToken = async () => void jiraSites.push(site);
/** No plugin reads Jira: the Jira plugin is off. */
const jiraOff = () => {
  dropReader?.();
  dropReader = null;
};
const saveWikiToken = () => call("POST", "/api/confluence/tokens", { base: site, token: GOOD });
const issueUrl = (key: string) => `${site}/browse/${key}`;
const pageUrl = () => `${site}/spaces/ABC/pages/55/Quote+Policy`;
const propose = (sources: string[], extra: Record<string, unknown> = {}) =>
  call("POST", "/api/import/propose", { sources, ...extra });

describe("proposing a feature", () => {
  test("refuses more than five of a kind, an unknown url, and a site without a token", async () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => issueUrl(`ABC-${n}`));
    expect((await propose(six)).body.error).toMatch(/At most 5 Jira/);
    expect((await propose([])).status).toBe(400);
    const odd = await propose(["https://acme.aha.io/features/APP-1"]);
    expect(odd.status).toBe(400);
    expect(odd.body.error).toMatch(/Not a Jira issue or Confluence page url/);
    const noToken = await propose([issueUrl("ABC-1")]);
    expect(noToken.status).toBe(401);
    expect(noToken.body.error).toBe(`No Jira token for ${site} — add one in Settings → Jira.`);
    expect(read).toEqual([]);
    const noWiki = await propose([pageUrl()]);
    expect(noWiki.status).toBe(401);
    expect(noWiki.body.error).toMatch(/No Confluence token for/);
    expect(asked).toEqual([]);
  });

  test("needs an agent that answers one-shot turns", async () => {
    await saveToken();
    dispose?.();
    dispose = null;
    const res = await propose([issueUrl("ABC-1")]);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe(IMPORT_AGENT_MISSING);
  });

  test("reads the issues and the page as markdown into one turn, and answers the proposal", async () => {
    await saveToken();
    await saveWikiToken();
    const res = await propose([issueUrl("ABC-1"), issueUrl("ABC-2"), pageUrl()]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ...proposal(),
      agent: "Claude",
      sources: [
        { kind: "jira", url: issueUrl("ABC-1"), title: "ABC-1" },
        { kind: "jira", url: issueUrl("ABC-2"), title: "ABC-2" },
        { kind: "wiki", url: `${site}/spaces/ABC/pages/55/Quote+Policy`, title: "Quote Policy" },
      ],
    });
    expect(read).toEqual([
      { url: issueUrl("ABC-1"), base: site, key: "ABC-1" },
      { url: issueUrl("ABC-2"), base: site, key: "ABC-2" },
    ]);
    expect(seen.some((s) => s.path.startsWith("/rest/api/content/55?expand=body.export_view"))).toBe(true);
    expect(asked).toHaveLength(1);
    const { prompt, systemPrompt, schema, cwd } = asked[0]!;
    expect(cwd).toBe(data);
    expect(systemPrompt).toMatch(/Given/);
    expect(schema).toMatchObject({ required: ["title", "scenarios", "more"] });
    expect(prompt).toContain("### Source 1: Jira issue ABC-1");
    expect(prompt).toContain("Summary: ABC-1 summary");
    expect(prompt).toContain("Description:\nThe **description** of the issue.");
    expect(prompt).toContain("### Source 2: Jira issue ABC-2");
    expect(prompt).toContain("### Source 3: Confluence page “Quote Policy”");
    expect(prompt).toContain("### Quotes\n\nQuotes are _free_.");
  });

  test("asks the chosen agent, and passes the names already shown", async () => {
    await saveToken();
    const codex = registerAgent("codex", 20, "Codex");
    try {
      const res = await propose([issueUrl("ABC-1")], { agent: "codex", exclude: ["Basic quote", "Declined quote"] });
      expect(res.status).toBe(200);
      expect(res.body.agent).toBe("Codex");
      expect(asked[0]!.prompt).toContain("do not repeat them");
      expect(asked[0]!.prompt).toContain("- Basic quote\n- Declined quote");
      const byRank = await propose([issueUrl("ABC-1")]);
      expect(byRank.body.agent).toBe("Claude");
    } finally {
      codex();
    }
  });

  test("the model asked for reaches the agent; none leaves the agent's own; an odd name is refused", async () => {
    await saveToken();
    const res = await propose([issueUrl("ABC-1")], { model: " claude-sonnet-4-6 " });
    expect(res.status).toBe(200);
    expect(asked[0]!.model).toBe("claude-sonnet-4-6");
    await propose([issueUrl("ABC-1")], { model: "" });
    expect("model" in asked[1]!).toBe(false);
    const bad = await propose([issueUrl("ABC-1")], { model: "--dangerously-skip" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("Not a model name");
    expect(asked).toHaveLength(2);
  });

  test("a text-only JSON answer parses too; a failed turn or an odd answer says who could not", async () => {
    await saveToken();
    answer = { text: `Sure:\n${JSON.stringify(proposal({ more: ["Renewal"] }))}`, isError: false };
    const text = await propose([issueUrl("ABC-1")]);
    expect(text.status).toBe(200);
    expect(text.body.more).toEqual(["Renewal"]);
    answer = { text: "Not signed in", isError: true };
    const failed = await propose([issueUrl("ABC-1")]);
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe("Claude could not read the sources: Not signed in");
    answer = { text: "Forty-two.", isError: false };
    const odd = await propose([issueUrl("ABC-1")]);
    expect(odd.status).toBe(502);
    expect(odd.body.error).toBe("Claude did not answer with a title and scenarios");
    answer = new Error("spawn failed");
    expect((await propose([issueUrl("ABC-1")])).body.error).toBe("Claude could not read the sources: spawn failed");
  });

  test("what Jira or Confluence refuses says which url", async () => {
    await saveToken();
    const missing = await propose([issueUrl("ABC-404")]);
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe(`${issueUrl("ABC-404")}: Jira reports no such issue, or the token cannot see it.`);
    expect(asked).toEqual([]);
  });

  test("a reader's long text is cut, its site is checked first, and no reader means Jira is off", async () => {
    const ref = classifySource("https://jira.acme.com/browse/ABC-1")!;
    const reads: string[] = [];
    const reader = (bases: string[]): ImportReader => ({
      sites: async () => bases.map((base) => ({ base })),
      read: async ({ url, key }) => (reads.push(key), { url, title: key, text: "x".repeat(SOURCE_MAX + 50) }),
    });
    // The site is the reader's whatever the case of the url.
    const [text] = await readSources([ref], { jira: reader(["https://JIRA.acme.com"]) });
    expect([text!.kind, text!.title, text!.url]).toEqual(["jira", "ABC-1", "https://jira.acme.com/browse/ABC-1"]);
    expect(text!.text).toBe(`${"x".repeat(SOURCE_MAX)}…`);
    expect(reads).toEqual(["ABC-1"]);
    // A site the reader holds no token for is never read.
    const refused = await readSources([ref], { jira: reader(["https://other.acme.com"]) }).catch((e) => e);
    expect(refused).toBeInstanceOf(ImportError);
    expect([refused.status, refused.message]).toEqual([401, "No Jira token for https://jira.acme.com — add one in Settings → Jira."]);
    expect(reads).toEqual(["ABC-1"]);
    const off = await readSources([ref]).catch((e) => e);
    expect([off.status, off.message]).toEqual([403, JIRA_OFF]);
  });

  test("the sites an import can read from are the reader's", async () => {
    expect((await call("GET", "/api/import/sites")).body).toEqual({ jira: [] });
    await saveToken();
    expect((await call("GET", "/api/import/sites")).body).toEqual({ jira: [{ base: site }] });
    jiraOff();
    expect((await call("GET", "/api/import/sites")).body).toEqual({});
  });
});

describe("the Jira plugin and the Confluence switch gate the import", () => {
  const setSwitches = (over: Record<string, unknown>) => writeState({ dataRepo: data, ...over }, root);

  test("off by default, a fresh device refuses both sides", async () => {
    await saveToken();
    await saveWikiToken();
    jiraOff();
    await setSwitches({}); // no Jira plugin, no confluenceEnabled
    const jira = await propose([issueUrl("ABC-1")]);
    expect(jira.status).toBe(403);
    expect(jira.body.error).toMatch(/Jira is off/);
    const wiki = await propose([pageUrl()]);
    expect(wiki.status).toBe(403);
    expect(wiki.body.error).toMatch(/Confluence is off/);
    expect(asked).toEqual([]);
  });

  test("Jira off refuses a Jira url and a combined set; Confluence still works", async () => {
    await saveToken();
    await saveWikiToken();
    jiraOff();
    expect((await propose([issueUrl("ABC-1")])).status).toBe(403);
    expect((await propose([issueUrl("ABC-1"), pageUrl()])).status).toBe(403);
    const wiki = await propose([pageUrl()]);
    expect(wiki.status).toBe(200);
  });

  test("Confluence off refuses a page url and a combined set; Jira still works", async () => {
    await saveToken();
    await saveWikiToken();
    await setSwitches({ confluenceEnabled: false });
    expect((await propose([pageUrl()])).status).toBe(403);
    expect((await propose([issueUrl("ABC-1"), pageUrl()])).status).toBe(403);
    const jira = await propose([issueUrl("ABC-1")]);
    expect(jira.status).toBe(200);
  });

  test("create refuses the off side", async () => {
    jiraOff();
    const kept = {
      folder: "",
      title: "Quote Policy",
      scenarios: proposal().scenarios,
      sources: [{ kind: "jira", url: issueUrl("ABC-1"), title: "ABC-1" }],
    };
    const res = await call("POST", "/api/import/create", kept);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Jira is off/);
  });
});

describe("the Settings switches round-trip through the settings file", () => {
  const settings = (patch: Record<string, unknown>) => call("PUT", "/api/state", patch);

  test("Confluence is off until switched on, and off is stored as an absent key", async () => {
    const { normalizeConfluenceEnabled, readState } = await import("../src/server/state");
    expect(normalizeConfluenceEnabled(undefined)).toBe(false);
    expect(normalizeConfluenceEnabled("yes")).toBe(false);
    expect(normalizeConfluenceEnabled(true)).toBe(true);

    // A fresh device: write state with the key unset.
    await writeState({ dataRepo: data }, root);
    expect((await readState(root)).confluenceEnabled).toBeUndefined();

    const on = await settings({ confluenceEnabled: true });
    expect(on.status).toBe(200);
    expect(on.body.confluenceEnabled).toBe(true);
    expect((await readState(root)).confluenceEnabled).toBe(true);

    const off = await settings({ confluenceEnabled: false });
    expect(off.body.confluenceEnabled).toBe(false);
    expect((await readState(root)).confluenceEnabled).toBeUndefined();

    expect((await settings({ confluenceEnabled: 1 })).status).toBe(400);
  });

  test("the state names the kinds of source a plugin reads", async () => {
    expect((await settings({ confluenceEnabled: true })).body.importKinds).toEqual(["jira"]);
    jiraOff();
    expect((await settings({ confluenceEnabled: true })).body.importKinds).toEqual([]);
  });
});

describe("a split import takes only one kind", () => {
  test("a jira-only import rejects a Confluence url with 400 before any read", async () => {
    await saveToken();
    await saveWikiToken();
    const res = await propose([pageUrl()], { only: "jira" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/only Jira issues/);
    expect(asked).toEqual([]);
  });

  test("a wiki-only import rejects a Jira url with 400 before any read", async () => {
    await saveToken();
    await saveWikiToken();
    const res = await propose([issueUrl("ABC-1")], { only: "wiki" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/only Confluence pages/);
    expect(asked).toEqual([]);
  });

  test("a jira-only import proposes from Jira urls", async () => {
    await saveToken();
    const res = await propose([issueUrl("ABC-1")], { only: "jira" });
    expect(res.status).toBe(200);
  });
});

describe("creating the feature", () => {
  const create = (body: Record<string, unknown>) => call("POST", "/api/import/create", body);
  const kept = {
    title: "Quote Policy",
    scenarios: proposal().scenarios,
    sources: [
      { kind: "jira", url: "https://jira.acme.com/browse/ABC-1", title: "ABC-1" },
      { kind: "wiki", url: "https://wiki.acme.com/pages/55", title: "Quote Policy" },
    ],
  };

  test("writes the kept scenarios as proposed into the folder, naming the sources", async () => {
    const res = await create({ folder: "billing", ...kept });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ fileName: "specs/billing/quote-policy.feature.md", title: "Quote Policy", scenarios: 2 });
    const text = await readFile(join(data, "specs/billing/quote-policy.feature.md"), "utf8");
    expect(text).toContain("# Quote Policy\n\n[Jira:ABC-1](https://jira.acme.com/browse/ABC-1)\n\n_Imported from Jira [ABC-1](https://jira.acme.com/browse/ABC-1) and Confluence [Quote Policy](https://wiki.acme.com/pages/55)._");
    expect(text).toContain("## S1: Basic quote @v1 [proposed]\n\n- Given: an account\n- Then: a quote\n\n_From ABC-1._");
    expect(text).toContain("## S2: Declined quote @v1 [proposed]");
  });

  test("a feature already there is reported, not replaced; a title or scenarios are needed", async () => {
    await create({ folder: "", ...kept });
    const again = await create({ folder: "", ...kept });
    expect(again.status).toBe(409);
    expect(again.body).toEqual({
      error: "Already there as specs/quote-policy.feature.md — open it instead.",
      fileName: "specs/quote-policy.feature.md",
    });
    expect((await create({ ...kept, title: " " })).status).toBe(400);
    expect((await create({ ...kept, scenarios: [] })).status).toBe(400);
  });
});

describe("where there is no device", () => {
  test("the hosted app refuses the import altogether", async () => {
    process.env.SPECDRIVEN_HOSTED = "1";
    for (const [method, path] of [
      ["GET", "/api/import/sites"],
      ["POST", "/api/import/propose"],
      ["POST", "/api/import/create"],
    ] as const) {
      const res = await call(method, path, {});
      expect(res.status).toBe(403);
    }
    expect(seen).toEqual([]);
    expect(read).toEqual([]);
  });

  test("demo mode refuses the import", async () => {
    process.env.DEMO_MODE = "1";
    const res = await propose([issueUrl("ABC-1")]);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/demo mode/);
    expect((await call("POST", "/api/import/create", {})).status).toBe(403);
  });
});
