// Automates specs/jira-wiki-import.feature.md through the routes: the
// issues and pages read and handed to an agent plugin's one-shot turn for a
// title and scenarios, and the review step's create. Jira issues and
// Confluence pages are read by whatever reader a plugin registers
// (specs/app/plugins.feature.md "A plugin reads a kind of source for the
// import") — here stand-ins that answer as the Jira and the Confluence
// marketplace plugins do.
// The agent is a fake provider that records what it was asked.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agents } from "../src/plugins/host/agents";
import type { OneShotRequest, OneShotResult } from "../src/plugins/host/agents";
import { importReaders, pluginStates, syncPlugins } from "../src/plugins/host/loader";
import type { ImportReader } from "../src/plugins/host/services";
import { handleApi, reloader } from "../src/server/api";
import { createFeature } from "../src/server/features";
import { classifySource, CONFLUENCE_OFF, IMPORT_AGENT_MISSING, ImportError, JIRA_OFF, readSources, SOURCE_MAX } from "../src/plugins/builtin/import-specs/server/propose";
import { writeState } from "../src/server/state";
import { fakeProvider } from "./helpers/fakeAgent";

const site = "https://acme.test";

let root: string;
let home: string;
let data: string;
let asked: OneShotRequest[];
let answer: OneShotResult | Error;
let dispose: (() => void) | null;
/** The sites each stand-in reader holds a token for, and what the two were asked to read. */
let jiraSites: string[];
let wikiSites: string[];
let read: { url: string; base: string; key: string }[];
let dropJira: (() => void) | null;
let dropWiki: (() => void) | null;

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

/** A reader of wiki pages, the same way: a page has no key, and is called by its title. */
const wikiStandIn: ImportReader = {
  sites: async () => wikiSites.map((base) => ({ base })),
  async read(ref) {
    read.push(ref);
    if (ref.url.includes("/404/")) {
      throw Object.assign(new Error("Confluence reports no such page, or the token cannot see it."), { status: 404 });
    }
    return { url: ref.url, title: "Quote Policy", text: "### Quotes\n\nQuotes are _free_." };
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
  data = join(root, "data");
  await createFeature(data, "Seed");
  // A reader of each kind registered the way a plugin registers one — the
  // Jira and the Confluence plugins are not installed; the off cases take a
  // reader away.
  await writeState({ dataRepo: data }, root);
  // The routes are the Import specs plugin's: mounted, as a folder lists it.
  await syncPlugins({ plugins: { format: 2, enabled: ["specs", "import-specs"] } });
  jiraSites = [];
  wikiSites = [];
  read = [];
  dropJira = importReaders.add("jira", standIn);
  dropWiki = importReaders.add("wiki", wikiStandIn);
  asked = [];
  answer = success(proposal());
  dispose = registerAgent("claude", 10, "Claude");
});

afterEach(async () => {
  reloader.stop();
  dispose?.();
  dispose = null;
  jiraOff();
  confluenceOff();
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
  dropJira?.();
  dropJira = null;
};
/** No plugin reads Confluence: its plugin is off. */
const confluenceOff = () => {
  dropWiki?.();
  dropWiki = null;
};
const saveWikiToken = async () => void wikiSites.push(site);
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
    expect(noWiki.body.error).toBe(`No Confluence token for ${site} — add one in Settings → Confluence.`);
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
      { url: pageUrl(), base: site, key: "" },
    ]);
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

  test("with no agent named the import asks the one Settings → AI keeps for it, on its model", async () => {
    await saveToken();
    const codex = registerAgent("codex", 20, "Codex");
    try {
      // The default every use follows (specs/agents/ai-service.feature.md).
      await writeState(
        { dataRepo: data, confluenceEnabled: true, pluginSettings: { ai: { default: { connection: "agent:codex", model: "gpt-5.5" } } } },
        root,
      );
      const byDefault = await propose([issueUrl("ABC-1")]);
      expect(byDefault.body.agent).toBe("Codex");
      expect(asked[0]!.model).toBe("gpt-5.5");
      // The import's own pick comes before the default.
      await writeState(
        {
          dataRepo: data,
          confluenceEnabled: true,
          pluginSettings: {
            ai: {
              default: { connection: "agent:codex", model: "gpt-5.5" },
              uses: { "import.propose": { connection: "agent:claude", model: "claude-sonnet-5-5" } },
            },
          },
        },
        root,
      );
      const byUse = await propose([issueUrl("ABC-1")]);
      expect(byUse.body.agent).toBe("Claude");
      expect(asked[1]!.model).toBe("claude-sonnet-5-5");
      // The agent and model the dialog names still come first.
      const named = await propose([issueUrl("ABC-1")], { agent: "codex", model: "gpt-5.5-mini" });
      expect(named.body.agent).toBe("Codex");
      expect(asked[2]!.model).toBe("gpt-5.5-mini");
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
    await saveWikiToken();
    const gone = `${site}/spaces/ABC/pages/404/Gone`;
    const noPage = await propose([gone]);
    expect(noPage.status).toBe(404);
    expect(noPage.body.error).toBe(`${gone}: Confluence reports no such page, or the token cannot see it.`);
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
    const page = classifySource("https://wiki.acme.com/pages/55")!;
    const noWiki = await readSources([page], { jira: reader(["https://jira.acme.com"]) }).catch((e) => e);
    expect([noWiki.status, noWiki.message]).toEqual([403, CONFLUENCE_OFF]);
  });

  test("the sites an import can read from are the readers'", async () => {
    expect((await call("GET", "/api/import/sites")).body).toEqual({ jira: [], wiki: [] });
    await saveToken();
    expect((await call("GET", "/api/import/sites")).body).toEqual({ jira: [{ base: site }], wiki: [] });
    jiraOff();
    confluenceOff();
    expect((await call("GET", "/api/import/sites")).body).toEqual({});
  });
});

describe("the Jira and the Confluence plugins gate the import", () => {
  test("off by default, a fresh device refuses both sides", async () => {
    await saveToken();
    await saveWikiToken();
    jiraOff();
    confluenceOff();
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
    confluenceOff();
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
    confluenceOff();
    const page = await call("POST", "/api/import/create", {
      ...kept,
      sources: [{ kind: "wiki", url: pageUrl(), title: "Quote Policy" }],
    });
    expect(page).toEqual({ status: 403, body: { error: CONFLUENCE_OFF } });
  });
});

describe("the state names the kinds of source the plugins read", () => {
  const kinds = async () => (await call("GET", "/api/state")).body.importKinds;

  test("each kind while a plugin reads it, and no longer than that", async () => {
    expect(await kinds()).toEqual(["jira", "wiki"]);
    jiraOff();
    expect(await kinds()).toEqual(["wiki"]);
    confluenceOff();
    expect(await kinds()).toEqual([]);
    dropWiki = importReaders.add("wiki", wikiStandIn);
    expect(await kinds()).toEqual(["wiki"]);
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

// The import is a plugin of its own (src/plugins/builtin/import-specs): its
// routes exist only while a folder lists it, and it switches itself on in a
// folder from before it, once.
describe("the Import specs plugin", () => {
  const routes = [
    ["GET", "/api/import/sites"],
    ["POST", "/api/import/propose"],
    ["POST", "/api/import/create"],
    ["GET", "/api/aha/tokens"],
    ["POST", "/api/aha/import"],
  ] as const;
  const reach = (method: string, path: string) =>
    handleApi(new Request(`http://localhost${path}`, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" ? undefined : "{}" }));

  test("switched off, none of its routes is there", async () => {
    await syncPlugins({ plugins: { format: 2, enabled: ["specs"] } });
    for (const [method, path] of routes) expect(await reach(method, path)).toBeNull();
    await syncPlugins({ plugins: { format: 2, enabled: ["specs", "import-specs"] } });
    for (const [method, path] of routes) expect(await reach(method, path)).not.toBeNull();
  });

  test("a folder whose list is from before the plugin gets it on, and a later switch-off holds", async () => {
    const state: Record<string, unknown> = { dataRepo: data, plugins: { format: 2, repos: { [data]: { enabled: ["specs", "tests"] } } } };
    await syncPlugins(state, { dataDir: data });
    expect(pluginStates().filter((p) => p.enabled).map((p) => p.id)).toEqual(["specs", "tests", "import-specs", "excalidraw"]);
    expect(state.plugins).toEqual({
      format: 2,
      repos: { [data]: { enabled: ["specs", "tests", "import-specs", "excalidraw"], autoEnabled: ["import-specs", "excalidraw"] } },
    });
    expect(await reach("GET", "/api/import/sites")).not.toBeNull();

    // Off in Settings → Plugins: the folder remembers it went on once.
    const off: Record<string, unknown> = {
      dataRepo: data,
      plugins: { format: 2, repos: { [data]: { enabled: ["specs", "tests"], autoEnabled: ["import-specs", "excalidraw"] } } },
    };
    await syncPlugins(off, { dataDir: data });
    expect(pluginStates().find((p) => p.id === "import-specs")).toMatchObject({ enabled: false, active: false });
    expect(await reach("GET", "/api/import/sites")).toBeNull();
  });
});
