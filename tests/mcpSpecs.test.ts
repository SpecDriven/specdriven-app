// Automates specs/agents/mcp-server-for-specs.feature.md at the server's
// edge: the specs MCP server (src/mcp) over an in-memory transport, and over
// stdio as an agent would start it, on a small spec folder written for each
// test — two folders, three features, a published scenario with a proposed
// second version, and tests, a ticket, a flag and an attribute that more
// than one scenario names.

import { test, expect, beforeEach, afterEach, describe } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PAGE_TEXT_MAX } from "../src/mcp/confluenceTools";
import { buildModel, parseFeatureRef, referencesIn, type SpecModel } from "../src/mcp/specsModel";
import { createSpecsMcpServer, folderFromArgs, readOnlyFromEnv } from "../src/mcp/specsServer";
import { SpecsStore, isSpecFolder } from "../src/mcp/specsStore";
import { CONVENTIONS_URI, SPECS_MCP_SERVER, SPECS_READONLY_ENV, WRITE_TOOLS, serverInstructions } from "../src/mcp/specsTools";
import { AGENTS_TEMPLATE } from "../src/server/agentsFile";
import { parseFeature, scenarioHeadings, serializeFeature } from "../src/server/parser";

const COLLECT = "https://github.com/acme/billing/blob/main/tests/collect.test.ts";
const CLAIMS = "https://github.com/acme/claims/blob/main/src/test/java/ClaimTest.java";
const TICKET = "[Jira:BIL-42](https://acme.atlassian.net/browse/BIL-42)";

const COLLECT_PREMIUM = `# Collect premium

[ff:new-checkout:on]

**Assigned:** Ada Lovelace

Automatic payment collection for policies on autopay. What follows a missed
payment is in billing/dunning.feature.md.

## S1: Failed autopay starts the grace period @v1 [proposed]

- **Given** a policy on autopay whose card is declined
- **When** the collection job runs
- **Then** the policy enters a 30-day grace period

[test: a declined card starts the grace period : ${COLLECT}#L10 ]

## S2: A policy without autopay is not charged @v1 [proposed]

[negative]

[br:no-autopay:on]

- **Given** a policy that is not on autopay
- **Then** no charge is attempted

## S3: Retry schedule @v1 [published]

- **Given** a declined charge
- **Then** the charge is retried after 3 days

[test: retries follow the schedule : ${COLLECT}#L40 ]

## S4: Retry schedule @v2 [proposed]

- **Given** a declined charge on a "<network>" card
- **Then** the charge is retried after <days> days
`;

const DUNNING = `# Dunning

## S1: A reminder letter is sent @v1 [proposed]

- **Given** a policy in arrears
- **Then** a reminder letter is posted

[test: a reminder goes out on day five : ${COLLECT}#L80 ]
`;

const OPEN_A_CLAIM = `# Open a claim

## S1: A claim is opened from the app @v1 [proposed]

[ff:new-checkout:off]

${TICKET}

- **Given** a policyholder with an active policy
- **Then** a claim number is issued

[test: a claim gets a number : ${CLAIMS}#L12 ]

## S2: A claim on a lapsed policy is turned away @v1 [proposed]

[negative]

${TICKET}

- **Given** a policy whose cover has lapsed
- **Then** the claim is turned away with the lapse date
`;

let dir: string;

/** Write a file of the spec folder, making its folders. */
async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), text);
}

const fileText = (path: string) => readFile(join(dir, path), "utf8");

beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), "specdriven-mcp-specs-")), "specs-acme");
  await put("specs/folder-order.txt", "claims\nbilling\n");
  await put("specs/billing/display-name.txt", "Billing and payments\n");
  await put("specs/billing/feature-order.txt", "dunning.feature.md\ncollect-premium.feature.md\n");
  await put("specs/billing/collect-premium.feature.md", COLLECT_PREMIUM);
  await put("specs/billing/dunning.feature.md", DUNNING);
  await put("specs/claims/open-a-claim.feature.md", OPEN_A_CLAIM);
  await mkdir(join(dir, "specs/archive"), { recursive: true });
});

afterEach(async () => {
  await rm(dirname(dir), { recursive: true, force: true });
});

type ToolText = { content: { type: string; text?: string }[]; isError?: boolean };
const textOf = (r: ToolText) => r.content.map((c) => c.text ?? "").join("\n");

interface Session {
  client: Client;
  store: SpecsStore;
  /** A tool's answer as text; a refusal throws unless `refused` asks for it. */
  call: (name: string, args?: Record<string, unknown>) => Promise<string>;
  refused: (name: string, args?: Record<string, unknown>) => Promise<string>;
}

/** A client talking to a fresh server over the test's folder, in this process. */
async function connect(opts: { readOnly?: boolean; folder?: string | null } = {}): Promise<Session> {
  const store = new SpecsStore(opts.folder === undefined ? dir : opts.folder);
  const mcp = createSpecsMcpServer({ store, readOnly: opts.readOnly ?? false });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  const raw = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<ToolText>;
  return {
    client,
    store,
    call: async (name, args) => {
      const r = await raw(name, args);
      if (r.isError) throw new Error(`${name} refused: ${textOf(r)}`);
      return textOf(r);
    },
    refused: async (name, args) => {
      const r = await raw(name, args);
      expect(r.isError).toBe(true);
      return textOf(r);
    },
  };
}

const model = (): Promise<SpecModel> => new SpecsStore(dir).model();

// ------------------------------------------------- the server and its folder

describe("the folder the server reads", () => {
  test("the command line names the spec folder, and the environment a read-only one", () => {
    expect(folderFromArgs(["/data/specs-acme"])).toBe("/data/specs-acme");
    expect(folderFromArgs(["--verbose", "/data/specs-acme"])).toBe("/data/specs-acme");
    expect(folderFromArgs([])).toBeNull();
    expect(readOnlyFromEnv({ [SPECS_READONLY_ENV]: "1" })).toBe(true);
    expect(readOnlyFromEnv({})).toBe(false);
  });

  test("a spec folder holds a specs folder of its own, not a link to one", async () => {
    expect(await isSpecFolder(dir)).toBe(true);
    const code = join(dirname(dir), "code");
    await mkdir(code);
    expect(await isSpecFolder(code)).toBe(false);
    await symlink(join(dir, "specs"), join(code, "specs"));
    expect(await isSpecFolder(code)).toBe(false);
  });

  test("a folder that is no spec folder is said on the first call, not at start", async () => {
    const code = join(dirname(dir), "code");
    await mkdir(code);
    const { refused, client } = await connect({ folder: code });
    expect((await client.listTools()).tools.length).toBe(12);
    const said = await refused("list_features");
    expect(said).toContain(`${code} is not a spec folder`);
    expect(said).toContain("specs/");
    const unnamed = await connect({ folder: null });
    expect(await unnamed.refused("search_specs", { query: "autopay" })).toContain("No spec folder was named");
  });

  test("over stdio the server serves the folder its command names", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, "..", "src", "mcp", "specs.ts"), dir],
      env: process.env as Record<string, string>,
      stderr: "pipe",
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()?.name).toBe(SPECS_MCP_SERVER);
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
        "create_feature",
        "find_scenarios",
        "find_tests",
        "get_feature",
        "get_scenario",
        "link_test",
        "list_features",
        "propose_scenario",
        "related",
        "search_specs",
        "suggest_feature",
        "validate_spec",
      ]);
      const listed = (await client.callTool({ name: "list_features", arguments: {} })) as ToolText;
      expect(listed.isError).toBeFalsy();
      expect(textOf(listed)).toContain("Collect premium");
      // A file saved while the server runs counts on the next call.
      await put("specs/claims/close-a-claim.feature.md", "# Close a claim\n");
      expect(textOf((await client.callTool({ name: "list_features", arguments: {} })) as ToolText)).toContain("Close a claim");
    } finally {
      await client.close();
    }
  }, 20_000);
});

describe("the answers follow the files", () => {
  test("a feature file changed on disk is what the next call answers from", async () => {
    const { call } = await connect();
    expect(await call("get_feature", { feature: "billing/dunning" })).toContain("a reminder letter is posted");
    await put("specs/billing/dunning.feature.md", DUNNING.replace("a reminder letter is posted", "a text message is sent"));
    const after = await call("get_feature", { feature: "billing/dunning" });
    expect(after).toContain("a text message is sent");
    expect(after).not.toContain("a reminder letter is posted");
    // A file that goes away is gone from the answers.
    await rm(join(dir, "specs/billing/dunning.feature.md"));
    expect(await call("list_features")).not.toContain("Dunning");
  });

  test("an unchanged folder is not read again", async () => {
    const { call, store } = await connect();
    await call("list_features");
    const reads = store.reads;
    expect(reads).toBeGreaterThan(0);
    await call("search_specs", { query: "autopay" });
    await call("related", { node: "tests/collect.test.ts" });
    await call("get_feature", { feature: "billing/dunning" });
    expect(store.reads).toBe(reads);
    // One changed file is a rebuild; the same time and size again is none.
    const path = join(dir, "specs/billing/dunning.feature.md");
    await utimes(path, new Date(), new Date(Date.now() + 5000));
    await call("list_features");
    expect(store.reads).toBeGreaterThan(reads);
  });

  test("a heading with no status reads as a draft and takes no number", async () => {
    await put("specs/billing/dunning.feature.md", `${DUNNING}\n## A second letter @v1\n\n- a second letter\n`);
    const { call } = await connect();
    const feature = await call("get_feature", { feature: "billing/dunning" });
    expect(feature).toContain("## A second letter @v1 [draft]");
    expect(feature).toContain("## S1: A reminder letter is sent @v1 [proposed]");
  });
});

describe("every answer says where it came from", () => {
  test("a scenario is named by its heading, its link, its file and its line", async () => {
    const { call } = await connect();
    const found = await call("search_specs", { query: "grace period" });
    expect(found).toContain("S1: Failed autopay starts the grace period @v1 [proposed] — Collect premium");
    expect(found).toContain(
      "specdriven://specs-acme/features/billing/collect-premium/scenarios/failed-autopay-starts-the-grace-period/v1 · specs/billing/collect-premium.feature.md:10",
    );
    const feature = await call("get_feature", { feature: "billing/collect-premium" });
    expect(feature).toContain("specdriven://specs-acme/features/billing/collect-premium · specs/billing/collect-premium.feature.md");
    // The line is the heading's own.
    const lines = COLLECT_PREMIUM.split("\n");
    expect(lines[9]).toBe("## S1: Failed autopay starts the grace period @v1 [proposed]");
  });

  test("a long answer is cut and says how much of it is shown", async () => {
    const big = `# Big\n\n## S1: A long one @v1 [proposed]\n\n${"- a step that goes on and on\n".repeat(4000)}`;
    await put("specs/billing/big.feature.md", big);
    const { call } = await connect();
    const answer = await call("get_feature", { feature: "billing/big" });
    expect(answer).toContain(`[Truncated: ${PAGE_TEXT_MAX.toLocaleString("en-US")} of `);
    expect(answer.length).toBeLessThan(PAGE_TEXT_MAX + 200);
  });

  test("a call that cannot be answered is a refusal that says what to pass", async () => {
    const { refused } = await connect();
    expect(await refused("find_tests")).toContain("Pass query");
    expect(await refused("get_scenario", { feature: "billing/dunning", scenario: "S9" })).toContain("S1: A reminder letter is sent @v1 [proposed]");
    expect(await refused("get_scenario", { feature: "billing/collect-premium", scenario: "Retry schedule", version: 7 })).toContain(
      "@v1 [published], @v2 [proposed]",
    );
    expect(await refused("validate_spec")).toContain("Pass path");
  });
});

describe("the rules of the folder", () => {
  test("the instructions name the tools and say that publishing is a person's act", async () => {
    const { client } = await connect();
    const said = client.getInstructions() ?? "";
    for (const tool of ["search_specs", "related", "list_features", "get_feature", "get_scenario", "find_tests", "find_scenarios", "suggest_feature", "propose_scenario", "create_feature", "link_test", "validate_spec"]) {
      expect(said).toContain(tool);
    }
    expect(said).toContain(dir);
    expect(said).toContain("Cite a scenario by the specdriven:// link");
    expect(said).toContain("publishing is a person's act in the app");
    expect(said).toContain(`Read the resource ${CONVENTIONS_URI} before writing`);
    expect(serverInstructions({ folder: dir, readOnly: true })).toContain("This folder is read-only");
  });

  test("the conventions resource is the folder's AGENTS.md with its attribute keys and members", async () => {
    await put("agents.md", "# House rules\n\nEvery scenario names the role that acts.\n");
    await put("custom-attributes.txt", "# The team's attributes.\n[br:<rule>:on|off]\n  label: Business rule\n  scope: scenario\n");
    await put("project-settings.yaml", "members:\n  - name: Ada Lovelace\n  - name: Grace Hopper\n");
    const { client } = await connect();
    expect((await client.listResources()).resources.map((r) => r.uri)).toEqual([CONVENTIONS_URI]);
    const read = await client.readResource({ uri: CONVENTIONS_URI });
    const text = (read.contents[0] as { text: string }).text;
    expect(text).toStartWith("# House rules");
    expect(text).toContain("Every scenario names the role that acts.");
    expect(text).toContain("- `[br:<rule>:on|off]` — Business rule, on a scenario");
    expect(text).toContain("- Ada Lovelace\n- Grace Hopper");
  });

  test("a folder with no AGENTS.md is given the app's template as its conventions", async () => {
    const { client } = await connect();
    const read = await client.readResource({ uri: CONVENTIONS_URI });
    const text = (read.contents[0] as { text: string }).text;
    expect(text.trim()).toBe(AGENTS_TEMPLATE.trim());
    expect(text).toContain("## S<n>: <name> @v<version> [proposed]");
    // Reading it writes nothing into the folder.
    expect(await readdir(dir)).toEqual(["specs"]);
  });
});

// ------------------------------------------------------------------ the graph

describe("the spec folder as one graph", () => {
  test("the graph has a node for each thing a file names and one node for what scenarios share", async () => {
    const { graph } = await model();
    const of = (kind: string) => [...graph.nodes.values()].filter((n) => n.kind === kind).map((n) => n.label).sort();
    expect(of("folder")).toEqual(["specs", "specs/archive", "specs/billing (Billing and payments)", "specs/claims"]);
    expect(of("feature")).toEqual(["Collect premium", "Dunning", "Open a claim"]);
    expect(of("scenario")).toHaveLength(6);
    // "Retry schedule" is one scenario with two versions.
    expect(of("version")).toHaveLength(7);
    expect(of("version")).toContain("S3: Retry schedule @v1 [published]");
    expect(of("test")).toHaveLength(4);
    // Three tests of one file, cited from two features: one file node.
    expect(of("file")).toEqual(["src/test/java/ClaimTest.java", "tests/collect.test.ts"]);
    // One ticket on two scenarios, one flag on a feature and a scenario.
    expect(of("ticket")).toEqual(["Jira:BIL-42"]);
    expect(of("flag")).toEqual(["new-checkout"]);
    expect(of("attribute")).toEqual(["[br:no-autopay:on]"]);
    expect(of("member")).toEqual(["Ada Lovelace"]);

    const said = graph.edges.map((e) => `${graph.nodes.get(e.from)!.label} —${e.rel}→ ${graph.nodes.get(e.to)!.label}`);
    expect(said).toContain("specs —contains→ specs/claims");
    expect(said).toContain("specs/claims —contains→ Open a claim");
    expect(said).toContain("Collect premium —contains→ Retry schedule");
    expect(said).toContain("S4: Retry schedule @v2 [proposed] —version of→ Retry schedule");
    expect(said).toContain("Retry schedule —tested by→ retries follow the schedule");
    expect(said).toContain("retries follow the schedule —in file→ tests/collect.test.ts");
    expect(said).toContain("A claim is opened from the app —tracked by→ Jira:BIL-42");
    expect(said).toContain("A claim on a lapsed policy is turned away —tracked by→ Jira:BIL-42");
    expect(said).toContain("Collect premium —gated by→ new-checkout");
    expect(said).toContain("A claim is opened from the app —gated by→ new-checkout");
    expect(said).toContain("A policy without autopay is not charged —tagged→ [br:no-autopay:on]");
    expect(said).toContain("Collect premium —assigned to→ Ada Lovelace");
  });

  test("a spec that names another feature's file or link is tied to it", async () => {
    const { graph } = await model();
    const links = graph.edges.filter((e) => e.rel === "links to").map((e) => `${graph.nodes.get(e.from)!.label} → ${graph.nodes.get(e.to)!.label}`);
    expect(links).toEqual(["Collect premium → Dunning"]);
    const byFile = (await model()).byFile;
    const refs = (text: string) => referencesIn(text, { byFile });
    expect(refs("see specdriven://specs-acme/features/claims/open-a-claim/scenarios/a-claim-is-opened-from-the-app/v1.")).toEqual([
      { route: "claims/open-a-claim", scenario: "a-claim-is-opened-from-the-app", version: 1 },
    ]);
    expect(refs("[Dunning](/features/billing/dunning) and https://github.com/acme/specs/blob/main/specs/claims/open-a-claim.feature.md")).toEqual([
      { route: "billing/dunning" },
      { route: "claims/open-a-claim" },
    ]);
    // A path that names no feature here, and a path inside a word, tie nothing.
    expect(refs("src/features/billing/dunning and other/missing.feature.md")).toEqual([]);
  });

  test("a reference to a feature reads the same as a link, a url or a path", () => {
    const route = { route: "billing/collect-premium" };
    for (const ref of [
      "billing/collect-premium",
      "specs/billing/collect-premium.feature.md",
      "billing/collect-premium.feature.md",
      "specdriven://specs-acme/features/billing/collect-premium",
      "specdriven://features/billing/collect-premium",
      "http://localhost:3000/features/billing/collect-premium",
      "/features/billing/collect-premium?link",
    ]) {
      expect(parseFeatureRef(ref)).toEqual(route);
    }
    expect(parseFeatureRef("http://localhost:3000/features/billing/collect-premium/scenarios/retry-schedule/v2")).toEqual({
      ...route,
      scenario: "retry-schedule",
      version: 2,
    });
  });

  test("each scenario heading is found with its line, a fenced one left as text", () => {
    const text = "# F\n\n## S1: One @v1 [proposed]\n\n```\n## S2: Fenced @v1 [proposed]\n```\n\n## Two @v3\n";
    expect(scenarioHeadings(text)).toEqual([
      { line: 3, number: 1, name: "One", version: 1, status: "proposed", explicit: true },
      { line: 9, name: "Two", version: 3, status: "draft", explicit: false },
    ]);
  });

  test("the model is built from the text alone", () => {
    const built = buildModel({
      name: "specs-acme",
      files: [{ fileName: "specs/dunning.feature.md", text: DUNNING }],
      folders: new Map([["specs", { folderOrder: [], featureOrder: [] }]]),
    });
    expect(built.features.map((f) => f.name)).toEqual(["Dunning"]);
    expect(built.features[0]!.scenarios[0]).toMatchObject({ name: "A reminder letter is sent", number: 1, line: 3 });
  });
});

// ------------------------------------------------------------- the read tools

describe("search_specs", () => {
  test("search lists the word matches first, then what shares a test file with them, with the reason", async () => {
    const { call } = await connect();
    const found = await call("search_specs", { query: "autopay grace" });
    const [matches, connected] = found.split("Connected to the matches");
    expect(matches).toContain('Matches for "autopay grace"');
    // A name match ranks above a body match.
    expect(matches!.indexOf("1. S1: Failed autopay starts the grace period @v1 [proposed]")).toBeGreaterThan(-1);
    expect(matches).toContain("the policy enters a 30-day grace period");
    // The reminder shares no word with the query, only the test file.
    expect(matches).not.toContain("A reminder letter is sent");
    expect(connected).toContain("S1: A reminder letter is sent @v1 [proposed] — Dunning");
    expect(connected).toContain('shares the test file tests/collect.test.ts with "Failed autopay starts the grace period"');
    // A prefix and a near spelling match, as in the app's own search.
    expect(await call("search_specs", { query: "autop" })).toContain("Failed autopay starts the grace period");
    expect(await call("search_specs", { query: "autopey" })).toContain("Failed autopay starts the grace period");
  });

  test("status, folder and limit narrow the search", async () => {
    const { call } = await connect();
    const published = await call("search_specs", { query: "declined charge", status: "published" });
    expect(published).toContain("S3: Retry schedule @v1 [published]");
    expect(published).not.toContain("@v2 [proposed]");
    const claims = await call("search_specs", { query: "policy", folder: "claims" });
    expect(claims).toContain("Open a claim");
    expect(claims).not.toContain("Collect premium");
    const one = await call("search_specs", { query: "policy", limit: 1 });
    expect(one).toContain('Matches for "policy" (1 of ');
    expect(one).not.toContain("\n2. ");
  });

  test("a query with no word match says so and guesses nothing", async () => {
    const { call } = await connect();
    const none = await call("search_specs", { query: "zebra crossing" });
    expect(none).toStartWith('Nothing matches "zebra crossing".');
    expect(none).not.toContain("Connected");
    expect(none).not.toContain("specdriven://");
  });
});

describe("related", () => {
  test("related lists the scenarios that cite a test file, each with the test that ties it", async () => {
    const { call } = await connect();
    for (const node of ["tests/collect.test.ts", "collect.test.ts", COLLECT, `${COLLECT}#L999`]) {
      const answer = await call("related", { node });
      expect(answer).toContain("Scenarios (3)");
      expect(answer).toContain("S1: Failed autopay starts the grace period @v1 [proposed] — Collect premium");
      expect(answer).toContain('tested by "a declined card starts the grace period"');
      expect(answer).toContain("S4: Retry schedule @v2 [proposed] — Collect premium");
      expect(answer).toContain('tested by "retries follow the schedule"');
      expect(answer).toContain("S1: A reminder letter is sent @v1 [proposed] — Dunning");
      expect(answer).not.toContain("Open a claim");
    }
    // A test by its name, and by the url a scenario wrote.
    const byName = await call("related", { node: "a reminder goes out on day five" });
    expect(byName).toContain("Scenarios (1)");
    expect(byName).toContain("Test files (1)\n- tests/collect.test.ts");
    expect(await call("related", { node: `${COLLECT}#L80` })).toContain("S1: A reminder letter is sent @v1 [proposed] — Dunning");
  });

  test("related takes a ticket, a flag, an attribute, a member and a link", async () => {
    const { call } = await connect();
    for (const node of ["BIL-42", "Jira:BIL-42", "https://acme.atlassian.net/browse/BIL-42"]) {
      const ticket = await call("related", { node });
      expect(ticket).toContain("Scenarios (2)");
      expect(ticket).toContain("A claim on a lapsed policy is turned away");
    }
    const flag = await call("related", { node: "new-checkout" });
    expect(flag).toContain("Features (1)");
    expect(flag).toContain("Collect premium (feature)");
    expect(flag).toContain("S1: A claim is opened from the app @v1 [proposed] — Open a claim");
    expect(await call("related", { node: "br:no-autopay:on" })).toContain("A policy without autopay is not charged");
    expect(await call("related", { node: "br:no-autopay" })).toContain("A policy without autopay is not charged");
    expect(await call("related", { node: "Ada Lovelace" })).toContain("Collect premium (feature)");
    const scenario = await call("related", {
      node: "specdriven://specs-acme/features/billing/collect-premium/scenarios/retry-schedule",
    });
    expect(scenario).toContain("Versions (2)");
    expect(scenario).toContain("Tests (1)\n- retries follow the schedule — ");
    expect(scenario).toContain("Features (1)");
  });

  test("kinds narrows related and depth two adds what is two edges away", async () => {
    const { call } = await connect();
    const only = await call("related", { node: "Retry schedule", kinds: ["test"] });
    expect(only).toContain("Tests (1)");
    expect(only).not.toContain("Versions");
    expect(only).not.toContain("Features (");
    const near = await call("related", { node: "billing/dunning" });
    expect(near).not.toContain("Two edges away");
    expect(near).not.toContain("a reminder goes out on day five");
    const far = await call("related", { node: "billing/dunning", depth: 2 });
    const [, two] = far.split("Two edges away:");
    expect(two).toContain("Tests (1)\n- a reminder goes out on day five");
    expect(two).toContain('tests "A reminder letter is sent", which is in "Dunning"');
  });

  test("a name that is no node is refused with the nearest names", async () => {
    const { refused } = await connect();
    const said = await refused("related", { node: "reminder letter" });
    expect(said).toContain('"reminder letter" names nothing in this spec folder.');
    expect(said).toContain("- scenario: A reminder letter is sent");
    expect(await refused("related", { node: "qwertyuiop" })).toContain("search_specs finds specs by their words");
  });
});

describe("list_features", () => {
  test("list_features is the folder tree in the app's order with scenario counts", async () => {
    const { call } = await connect();
    const tree = await call("list_features");
    expect(tree).toStartWith("3 features under specs/ — 1 published, 6 proposed scenarios.");
    const order = ["specs/claims/", "Open a claim", "specs/billing/ — Billing and payments", "- Dunning", "- Collect premium", "specs/archive/"];
    const at = order.map((o) => tree.indexOf(o));
    expect(at.every((i) => i !== -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(tree).toContain("- Collect premium — 1 published, 3 proposed — specdriven://specs-acme/features/billing/collect-premium");
  });

  test("one folder's part of the tree, and an empty folder listed as empty", async () => {
    const { call, refused } = await connect();
    for (const folder of ["billing", "specs/billing"]) {
      const part = await call("list_features", { folder });
      expect(part).toStartWith("2 features under specs/billing/");
      expect(part).not.toContain("Open a claim");
    }
    expect(await call("list_features")).toContain("specs/archive/ (empty)");
    expect(await call("list_features", { folder: "archive" })).toContain("0 features under specs/archive/");
    expect(await refused("list_features", { folder: "nowhere" })).toContain("- specs/billing");
  });
});

describe("get_feature", () => {
  test("get_feature shows the latest version of each scenario and notes the older ones", async () => {
    const { call } = await connect();
    const feature = await call("get_feature", { feature: "billing/collect-premium" });
    expect(feature).toStartWith("# Collect premium\n");
    expect(feature).toContain("Flags: [ff:new-checkout:on]");
    expect(feature).toContain("Assigned: Ada Lovelace");
    expect(feature).toContain("Scenarios: 1 published, 3 proposed");
    expect(feature).toContain("Automatic payment collection for policies on autopay.");
    expect(feature).toContain("## S4: Retry schedule @v2 [proposed] (@v1 is published)");
    expect(feature).not.toContain("## S3: Retry schedule @v1 [published]");
    expect(feature).toContain("[negative]\n[br:no-autopay:on]");
    expect(feature).toContain(`[test: a declined card starts the grace period : ${COLLECT}#L10 ]`);
    // File order.
    expect(feature.indexOf("## S1:")).toBeLessThan(feature.indexOf("## S2:"));
    expect(feature.indexOf("## S2:")).toBeLessThan(feature.indexOf("## S4:"));
    const claim = await call("get_feature", { feature: "claims/open-a-claim" });
    expect(claim).toContain(TICKET);
  });

  test("get_feature takes a path, a link, the app's url or the feature's name", async () => {
    const { call } = await connect();
    for (const feature of [
      "billing/dunning",
      "specs/billing/dunning.feature.md",
      "specdriven://specs-acme/features/billing/dunning",
      "http://localhost:3000/features/billing/dunning",
      "Dunning",
    ]) {
      expect(await call("get_feature", { feature })).toStartWith("# Dunning\n");
    }
  });

  test("versions all and status change which scenarios get_feature shows", async () => {
    const { call } = await connect();
    const all = await call("get_feature", { feature: "billing/collect-premium", versions: "all" });
    expect(all).toContain("## S3: Retry schedule @v1 [published]");
    expect(all).toContain("## S4: Retry schedule @v2 [proposed]");
    expect(all).not.toContain("(@v1 is published)");
    const published = await call("get_feature", { feature: "billing/collect-premium", versions: "all", status: "published" });
    expect(published).toContain("## S3: Retry schedule @v1 [published]");
    expect(published).not.toContain("## S1:");
    expect(await call("get_feature", { feature: "billing/dunning", status: "published" })).toContain("No scenario here is published.");
  });

  test("a path that names no feature lists the features whose names are nearest", async () => {
    const { refused } = await connect();
    const said = await refused("get_feature", { feature: "billing/dunnning" });
    expect(said).toContain('No feature at "billing/dunnning".');
    expect(said).toContain("- Dunning — billing/dunning");
  });
});

describe("get_scenario", () => {
  test("get_scenario lists every version newest first and says which is published", async () => {
    const { call } = await connect();
    const scenario = await call("get_scenario", { feature: "billing/collect-premium", scenario: "Retry schedule" });
    expect(scenario).toStartWith("# Retry schedule — Collect premium\n\n2 versions, newest first. @v1 is the published one.");
    expect(scenario.indexOf("## S4: Retry schedule @v2 [proposed]")).toBeLessThan(scenario.indexOf("## S3: Retry schedule @v1 [published]"));
    expect(scenario).toContain("the charge is retried after 3 days");
    expect(scenario).toContain(`[test: retries follow the schedule : ${COLLECT}#L40 ]`);
    // The newer version cites no test of its own.
    expect(scenario).toContain("No test is linked.");
    const negative = await call("get_scenario", { feature: "claims/open-a-claim", scenario: "S2" });
    expect(negative).toContain("None is published yet.");
    expect(negative).toContain(`[negative]\n${TICKET}`);
  });

  test("get_scenario answers by number or name, and with one version when asked", async () => {
    const { call, client } = await connect();
    const feature = "billing/collect-premium";
    for (const scenario of ["S3", "S4", "Retry schedule", "retry schedule", "S4: Retry schedule @v2 [proposed]"]) {
      expect(await call("get_scenario", { feature, scenario })).toStartWith("# Retry schedule — Collect premium");
    }
    const one = await call("get_scenario", { feature, scenario: "Retry schedule", version: 1 });
    expect(one).toContain("## S3: Retry schedule @v1 [published]");
    expect(one).not.toContain("@v2 [proposed]\n");
    // An image is named by its link, as the body writes it: no picture is handed over.
    await put("specs/billing/dunning.feature.md", `${DUNNING}\n## S2: The letter's layout @v1 [proposed]\n\n![image](.images/letter.png)\n`);
    const pictured = (await client.callTool({ name: "get_scenario", arguments: { feature: "billing/dunning", scenario: "S2" } })) as ToolText;
    expect(pictured.content.map((c) => c.type)).toEqual(["text"]);
    expect(textOf(pictured)).toContain("![image](.images/letter.png)");
  });
});

describe("find_tests", () => {
  test("find_tests lists each test once with the scenarios that cite it", async () => {
    // A second scenario cites the same test, on another line.
    await put(
      "specs/claims/open-a-claim.feature.md",
      `${OPEN_A_CLAIM}\n[test: a reminder goes out on day five : ${COLLECT}#L81 ]\n`,
    );
    const { call } = await connect();
    const byName = await call("find_tests", { query: "reminder day five" });
    expect(byName).toStartWith('1 test matching "reminder day five"');
    expect(byName).toContain(`- a reminder goes out on day five — ${COLLECT}#L80`);
    expect(byName).toContain("S1: A reminder letter is sent @v1 [proposed] — Dunning");
    expect(byName).toContain("S2: A claim on a lapsed policy is turned away @v1 [proposed] — Open a claim");
    const byFile = await call("find_tests", { file: "tests/collect.test.ts" });
    expect(byFile).toStartWith("3 tests matching in tests/collect.test.ts");
    expect(byFile).not.toContain("a claim gets a number");
    expect(await call("find_tests", { query: "nonexistent thing" })).toContain("this server reads no code repository");
  });

  test("the tests of one scenario, and a scenario with none says so", async () => {
    const { call } = await connect();
    const some = await call("find_tests", { feature: "billing/collect-premium", scenario: "Retry schedule" });
    expect(some).toContain(`- retries follow the schedule — ${COLLECT}#L40 (cited by @v1)`);
    const none = await call("find_tests", { feature: "billing/collect-premium", scenario: "S2" });
    expect(none).toContain("S2: A policy without autopay is not charged @v1 [proposed] — Collect premium");
    expect(none).toContain("No test is linked to this scenario.");
  });
});

describe("find_scenarios", () => {
  test("find_scenarios lists the proposed scenarios with no test, by feature", async () => {
    const { call } = await connect();
    const queue = await call("find_scenarios", { status: "proposed", untested: true });
    expect(queue).toStartWith("3 scenarios in 2 features with status: proposed, untested: true:");
    expect(queue).toContain("Collect premium — specdriven://specs-acme/features/billing/collect-premium · specs/billing/collect-premium.feature.md");
    expect(queue).toContain("- S2: A policy without autopay is not charged @v1 [proposed] (line 18)");
    expect(queue).toContain("- S4: Retry schedule @v2 [proposed]");
    expect(queue).toContain("- S2: A claim on a lapsed policy is turned away @v1 [proposed]");
    expect(queue).not.toContain("Failed autopay");
    expect(queue).not.toContain("Dunning");
  });

  test("every filter given must hold, and a call with none is refused", async () => {
    const { call, refused } = await connect();
    expect(await call("find_scenarios", { negative: true })).toStartWith("2 scenarios in 2 features");
    expect(await call("find_scenarios", { negative: true, folder: "claims" })).toStartWith("1 scenario in 1 feature");
    expect(await call("find_scenarios", { attribute: "br" })).toContain("A policy without autopay is not charged");
    expect(await call("find_scenarios", { attribute: "br:no-autopay:off" })).toStartWith("No scenario has");
    // A flag on the feature holds for every scenario in it.
    expect(await call("find_scenarios", { flag: "new-checkout" })).toStartWith("5 scenarios in 2 features");
    expect(await call("find_scenarios", { flag: "new-checkout:off" })).toStartWith("1 scenario in 1 feature");
    expect(await call("find_scenarios", { assigned: "ada lovelace", status: "published" })).toContain("- S3: Retry schedule @v1 [published]");
    expect(await call("find_scenarios", { untested: false, folder: "billing" })).toStartWith("3 scenarios in 2 features");
    expect(await refused("find_scenarios")).toBe("Pass at least one filter: status, untested, folder, flag, attribute, negative, assigned.");
  });
});

describe("suggest_feature", () => {
  test("suggest_feature ranks the features a behaviour is closest to", async () => {
    const { call } = await connect();
    const where = await call("suggest_feature", { text: "When a claim is filed on a policy that lapsed, the policyholder is told the lapse date" });
    expect(where).toStartWith("Features this behaviour is closest to, the best first:");
    expect(where).toContain("1. Open a claim (feature)\n     specdriven://specs-acme/features/claims/open-a-claim");
    expect(where).toContain("- S2: A claim on a lapsed policy is turned away @v1 [proposed]");
  });

  test("a scenario that already says the same thing is named as such", async () => {
    const { call } = await connect();
    const where = await call("suggest_feature", { text: "A claim on a lapsed policy is turned away" });
    expect(where).toContain("- S2: A claim on a lapsed policy is turned away @v1 [proposed] (line 14)\n     This scenario already says much the same");
    expect(where).toContain("propose a new version of it rather than a second scenario");
  });

  test("when nothing is close the folders a new feature could go in are listed", async () => {
    const { call } = await connect();
    const none = await call("suggest_feature", { text: "Zebras cross the savannah at dusk" });
    expect(none).toStartWith("No feature here is close to that text.");
    expect(none).toContain("- specs/billing — Billing and payments");
    expect(none).toContain("- specs/claims");
    expect(none).not.toContain("specdriven://");
  });
});

// ------------------------------------------------------------ the write tools

describe("propose_scenario", () => {
  test("propose_scenario adds a proposed scenario at the end of the file in canonical form", async () => {
    const { call } = await connect();
    const body = "- **Given** a policy two reminders in arrears\n- **Then** the policy is cancelled";
    const said = await call("propose_scenario", { feature: "billing/dunning", name: "A second missed reminder cancels the policy", body });
    expect(said).toStartWith("Added.\nS2: A second missed reminder cancels the policy @v1 [proposed] — Dunning");
    expect(said).toContain("specs/billing/dunning.feature.md:10");
    expect(said).toContain("commits and pushes it on its next sync");
    const text = await fileText("specs/billing/dunning.feature.md");
    expect(text).toBe(`${DUNNING}\n## S2: A second missed reminder cancels the policy @v1 [proposed]\n\n${body}\n`);
    // The app's own serializer writes it back unchanged.
    expect(serializeFeature(parseFeature(text))).toBe(text);
    // The next call answers from it.
    expect(await call("get_scenario", { feature: "billing/dunning", scenario: "S2" })).toContain("the policy is cancelled");
  });

  test("a new scenario can follow another and carry a ticket, flags, attributes and the negative mark", async () => {
    const { call, refused } = await connect();
    const feature = "billing/collect-premium";
    await call("propose_scenario", {
      feature,
      name: "An expired card is not retried",
      body: "- **Given** a card past its expiry\n- **Then** no retry is scheduled",
      after: "S1",
      negative: true,
      ticket: "[Jira:BIL-77](https://acme.atlassian.net/browse/BIL-77)",
      flags: ["card-v2:off"],
      attributes: ["br:expired-card:on"],
    });
    const text = await fileText("specs/billing/collect-premium.feature.md");
    expect(text).toContain(
      "## S2: An expired card is not retried @v1 [proposed]\n\n[negative]\n\n[ff:card-v2:off]\n\n[br:expired-card:on]\n\n[Jira:BIL-77](https://acme.atlassian.net/browse/BIL-77)\n\n- **Given** a card past its expiry",
    );
    // Everything after it moved down one, and kept its body.
    expect(text).toContain("## S3: A policy without autopay is not charged @v1 [proposed]");
    expect(text).toContain("## S5: Retry schedule @v2 [proposed]");
    expect(parseFeature(text).scenarios.map((s) => s.name)).toEqual([
      "Failed autopay starts the grace period",
      "An expired card is not retried",
      "A policy without autopay is not charged",
      "Retry schedule",
      "Retry schedule",
    ]);
    const args = { feature, name: "Another", body: "- a step" };
    expect(await refused("propose_scenario", { ...args, after: "S42" })).toContain('No scenario "S42" to put it after.');
    expect(await refused("propose_scenario", { ...args, ticket: "BIL-77" })).toContain("is not a ticket link");
    expect(await refused("propose_scenario", { ...args, flags: ["no state"] })).toContain("is not a feature flag");
    expect(await refused("propose_scenario", { ...args, attributes: ["BR:x"] })).toContain("is not a custom attribute");
    expect(await fileText("specs/billing/collect-premium.feature.md")).toBe(text);
  });

  test("a name already proposed is reworded in place and keeps its test links", async () => {
    const { call } = await connect();
    const said = await call("propose_scenario", {
      feature: "billing/dunning",
      name: "A reminder letter is sent",
      body: "- **Given** a policy five days in arrears\n- **Then** a reminder letter is posted first class",
    });
    expect(said).toStartWith("Reworded in place: a scenario of this name was already proposed.\nS1: A reminder letter is sent @v1 [proposed] — Dunning");
    const text = await fileText("specs/billing/dunning.feature.md");
    expect(scenarioHeadings(text)).toHaveLength(1);
    expect(text).toContain("a reminder letter is posted first class");
    expect(text).not.toContain("a policy in arrears");
    expect(text).toContain(`[test: a reminder goes out on day five : ${COLLECT}#L80 ]`);
  });

  test("a name or a body that would break the file is refused and nothing is written", async () => {
    const { refused } = await connect();
    const feature = "billing/dunning";
    const body = "- a step";
    expect(await refused("propose_scenario", { feature, name: "S4: Numbered", body })).toContain("Leave the number out of the name");
    expect(await refused("propose_scenario", { feature, name: "Versioned @v2", body })).toContain("Leave the version and the status out of the name");
    expect(await refused("propose_scenario", { feature, name: "Fenced", body: "```\nnever closed" })).toContain(
      "The code fence opened on line 1 of the body is never closed.",
    );
    expect(await refused("propose_scenario", { feature, name: "Two", body: "- one\n\n## S9: Smuggled @v1 [published]\n\n- two" })).toContain(
      'The body holds a scenario heading ("Smuggled @v1")',
    );
    expect(await refused("propose_scenario", { feature: "billing/nowhere", name: "Lost", body })).toContain('No feature at "billing/nowhere".');
    expect(await fileText("specs/billing/dunning.feature.md")).toBe(DUNNING);
  });

  test("a published scenario gets the next version and keeps every character", async () => {
    // The second version published too: the third goes after it.
    await put("specs/billing/collect-premium.feature.md", COLLECT_PREMIUM.replace("@v2 [proposed]", "@v2 [published]"));
    const before = await fileText("specs/billing/collect-premium.feature.md");
    const { call } = await connect();
    const said = await call("propose_scenario", {
      feature: "billing/collect-premium",
      name: "Retry schedule",
      body: "- **Given** a declined charge\n- **Then** the charge is retried after 5 days",
    });
    expect(said).toStartWith("Added as the next version: @v2 is published and was left as it is.\nS5: Retry schedule @v3 [proposed] — Collect premium");
    const text = await fileText("specs/billing/collect-premium.feature.md");
    // Everything that was there is there still, to the character; the new version follows it.
    expect(text).toBe(`${before}\n## S5: Retry schedule @v3 [proposed]\n\n- **Given** a declined charge\n- **Then** the charge is retried after 5 days\n`);
    expect(parseFeature(text).scenarios.filter((s) => s.name === "Retry schedule").map((s) => `${s.version} ${s.status}`)).toEqual([
      "1 published",
      "2 published",
      "3 proposed",
    ]);
  });

  test("the next version goes right after the published one, not at the end", async () => {
    await put("specs/billing/dunning.feature.md", `${DUNNING.replace("[proposed]", "[published]")}\n## S2: A second letter @v1 [proposed]\n\n- a second letter\n`);
    const { call } = await connect();
    await call("propose_scenario", { feature: "billing/dunning", name: "A reminder letter is sent", body: "- a reminder by text message" });
    const text = await fileText("specs/billing/dunning.feature.md");
    expect(scenarioHeadings(text).map((h) => `S${h.number} ${h.name} @v${h.version} ${h.status}`)).toEqual([
      "S1 A reminder letter is sent @v1 published",
      "S2 A reminder letter is sent @v2 proposed",
      "S3 A second letter @v1 proposed",
    ]);
    expect(text).toContain("- **Then** a reminder letter is posted\n");
  });
});

describe("create_feature", () => {
  test("create_feature writes the file the name's slug gives, in a folder made on the way", async () => {
    const { call } = await connect();
    const said = await call("create_feature", {
      folder: "billing/Refunds & credits",
      name: "Refund an overpayment",
      description: "Money paid twice goes back.\n\n## Background\n\nNot a scenario: it has no version.",
    });
    expect(said).toStartWith("Created Refund an overpayment.\nspecdriven://specs-acme/features/billing/refunds-credits/refund-an-overpayment · specs/billing/refunds-credits/refund-an-overpayment.feature.md");
    expect(await fileText("specs/billing/refunds-credits/refund-an-overpayment.feature.md")).toBe(
      "# Refund an overpayment\n\nMoney paid twice goes back.\n\n## Background\n\nNot a scenario: it has no version.\n",
    );
    // A leading specs/ is taken, not doubled; no folder is the top of the tree.
    await call("create_feature", { folder: "specs/claims", name: "Close a claim" });
    expect(await fileText("specs/claims/close-a-claim.feature.md")).toBe("# Close a claim\n");
    await call("create_feature", { name: "Glossary" });
    expect(await fileText("specs/glossary.feature.md")).toBe("# Glossary\n");
    expect(await call("list_features")).toContain("Refund an overpayment — 0 published, 0 proposed");
  });

  test("a feature whose file exists is refused with its link, and so is a description with scenarios", async () => {
    const { refused } = await connect();
    const said = await refused("create_feature", { folder: "billing", name: "Collect Premium" });
    expect(said).toContain("specs/billing/collect-premium.feature.md exists already");
    expect(said).toContain("specdriven://specs-acme/features/billing/collect-premium");
    expect(await fileText("specs/billing/collect-premium.feature.md")).toBe(COLLECT_PREMIUM);
    expect(await refused("create_feature", { folder: "billing", name: "New", description: "## S1: Smuggled @v1 [published]\n\n- a step" })).toContain(
      "A description cannot hold scenario headings",
    );
    expect(await refused("create_feature", { folder: "billing", name: "!!!" })).toContain("at least a letter or a digit");
    expect((await readdir(join(dir, "specs/billing"))).sort()).toEqual(["collect-premium.feature.md", "display-name.txt", "dunning.feature.md", "feature-order.txt"]);
  });
});

describe("link_test", () => {
  const url = "https://github.com/acme/billing/blob/main/tests/autopay.test.ts";
  const target = { feature: "billing/collect-premium", scenario: "A policy without autopay is not charged" };

  test("link_test ends the scenario with the test's line", async () => {
    const { call } = await connect();
    const said = await call("link_test", { ...target, name: "no charge without autopay", url: `${url}#L7` });
    expect(said).toStartWith(`Linked.\n[test: no charge without autopay : ${url}#L7 ]\nS2: A policy without autopay is not charged @v1 [proposed] — Collect premium`);
    const text = await fileText("specs/billing/collect-premium.feature.md");
    expect(text).toContain(`- **Then** no charge is attempted\n\n[test: no charge without autopay : ${url}#L7 ]\n\n## S3: Retry schedule @v1 [published]`);
    expect(serializeFeature(parseFeature(text))).toBe(text);
    expect(await call("find_tests", { ...target })).toContain("no charge without autopay");
  });

  test("the same test linked again moves its line instead of adding a second link", async () => {
    const { call } = await connect();
    await call("link_test", { ...target, name: "no charge without autopay", url: `${url}#L7` });
    const moved = await call("link_test", { ...target, name: "no charge without autopay", url: `${url}#L19` });
    expect(moved).toStartWith("Moved the link from line 7: this test was linked already.");
    const text = await fileText("specs/billing/collect-premium.feature.md");
    expect(text).toContain(`[test: no charge without autopay : ${url}#L19 ]`);
    expect(text.match(/no charge without autopay/g)).toHaveLength(1);
    // The same line again changes nothing; another test of the file is a second link.
    expect(await call("link_test", { ...target, name: "no charge without autopay", url: `${url}#L19` })).toStartWith("Linked already, at this line: nothing changed.");
    expect(await fileText("specs/billing/collect-premium.feature.md")).toBe(text);
    await call("link_test", { ...target, name: "no retry without autopay", url: `${url}#L30` });
    expect(parseFeature(await fileText("specs/billing/collect-premium.feature.md")).scenarios[1]!.tests).toHaveLength(2);
  });

  test("a published scenario takes a test link and its body stays", async () => {
    const { call } = await connect();
    const said = await call("link_test", { feature: "billing/collect-premium", scenario: "Retry schedule", version: 1, name: "a third retry is the last", url: `${url}#L50` });
    expect(said).toContain("S3: Retry schedule @v1 [published] — Collect premium");
    const published = parseFeature(await fileText("specs/billing/collect-premium.feature.md")).scenarios[2]!;
    expect(published).toMatchObject({ name: "Retry schedule", version: 1, status: "published" });
    expect(published.body).toBe(parseFeature(COLLECT_PREMIUM).scenarios[2]!.body);
    expect(published.tests).toEqual([`retries follow the schedule : ${COLLECT}#L40`, `a third retry is the last : ${url}#L50`]);
    // Without a version, the newest one takes the link.
    await call("link_test", { feature: "billing/collect-premium", scenario: "Retry schedule", name: "amex retries on day five", url: `${url}#L60` });
    expect(parseFeature(await fileText("specs/billing/collect-premium.feature.md")).scenarios[3]!.tests).toEqual([`amex retries on day five : ${url}#L60`]);
  });

  test("a url with no line, a url off GitHub and a name with a colon are refused", async () => {
    const { refused } = await connect();
    expect(await refused("link_test", { ...target, name: "no charge", url })).toContain("has no line");
    expect(await refused("link_test", { ...target, name: "no charge", url: "https://gitlab.com/acme/billing/-/blob/main/t.ts#L7" })).toContain("is not a GitHub url");
    expect(await refused("link_test", { ...target, name: "autopay: no charge", url: `${url}#L7` })).toContain('no ":" and no "]"');
    expect(await refused("link_test", { ...target, name: "no charge", url: `${url}#L7`, version: 9 })).toContain("has no @v9");
    expect(await fileText("specs/billing/collect-premium.feature.md")).toBe(COLLECT_PREMIUM);
  });
});

describe("validate_spec", () => {
  const BROKEN = `# Dunning

## S1: A reminder letter is sent @v1 [proposed]

- a step

## Retry schedule [proposed]

- no version

## S3: Shouted @v1 [Proposed]

## S4: Trailing @v1 [proposed] (skipped)

  ## S5: Indented @v1 [proposed]

## S6: A reminder letter is sent @v1 [proposed]

## S7: No chip @v2

## S8: Self published @v1 [published]

\`\`\`
never closed
`;

  test("validate_spec lists each problem with its line and writes nothing", async () => {
    const { call } = await connect();
    const said = await call("validate_spec", { text: BROKEN });
    expect(said).toStartWith("8 problems in the text (4 scenarios read):");
    expect(said).toContain("- line 7: `## Retry schedule [proposed]` reads as a scenario heading but will not parse: it has no version: write @v1 before the status.");
    expect(said).toContain("- line 11: `## S3: Shouted @v1 [Proposed]` reads as a scenario heading but will not parse: the status is written in lower case: [proposed].");
    expect(said).toContain('- line 13: `## S4: Trailing @v1 [proposed] (skipped)` reads as a scenario heading but will not parse: "(skipped)" stands after the status: nothing may follow it.');
    expect(said).toContain("- line 15: `## S5: Indented @v1 [proposed]` reads as a scenario heading but will not parse: it is indented: a scenario heading starts at the first column.");
    expect(said).toContain('- line 17: Two scenarios are "A reminder letter is sent @v1": line 3 has the same name and version.');
    expect(said).toContain('- line 19: "No chip @v2" has no status: the app reads it as a draft and leaves it out of the file. Write [proposed].');
    expect(said).toContain('- line 21: "Self published @v1" is [published], which there is no earlier copy of the file to vouch for');
    expect(said).toContain("- line 23: This code fence is never closed");
    expect(said).toContain("Nothing was written.");
    // A text for a file that is not there yet is checked the same way.
    expect(await call("validate_spec", { path: "billing/new-one", text: BROKEN })).toStartWith("8 problems in billing/new-one");
    expect((await readdir(join(dir, "specs/billing"))).sort()).toEqual(["collect-premium.feature.md", "display-name.txt", "dunning.feature.md", "feature-order.txt"]);
    expect(await fileText("specs/billing/dunning.feature.md")).toBe(DUNNING);
  });

  test("a published body that differs from the committed one is a problem", async () => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
        cwd: dir,
        stdio: "pipe",
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "specs");
    const { call } = await connect();
    expect(await call("validate_spec", { path: "billing/collect-premium" })).toStartWith(
      "No problems in specs/billing/collect-premium.feature.md: 4 scenarios read. Nothing was written.",
    );
    // A hand edit to the published body, a self-published scenario, and a published one deleted.
    const edited = COLLECT_PREMIUM.replace("retried after 3 days", "retried after 4 days").replace("@v2 [proposed]", "@v2 [published]");
    await put("specs/billing/collect-premium.feature.md", edited);
    const said = await call("validate_spec", { path: "billing/collect-premium" });
    expect(said).toStartWith("2 problems in specs/billing/collect-premium.feature.md");
    expect(said).toContain(
      '- line 27: The body of the published scenario "Retry schedule @v1" differs from the committed one: a published body never changes. Put the new behaviour in "Retry schedule @v2" [proposed] after it.',
    );
    expect(said).toContain('- line 34: "Retry schedule @v2" is [published], which the file did not have before');
    // A text checked against the committed file, before it is saved.
    const gone = COLLECT_PREMIUM.slice(0, COLLECT_PREMIUM.indexOf("## S3:")).trimEnd() + "\n";
    expect(await call("validate_spec", { path: "billing/collect-premium", text: gone })).toContain(
      'The published scenario "Retry schedule @v1" is gone: a published scenario is not removed by hand.',
    );
    // A test link added to a published scenario is no change to its body.
    const linked = COLLECT_PREMIUM.replace(`${COLLECT}#L40 ]`, `${COLLECT}#L40 ]\n[test: a third retry is the last : ${COLLECT}#L55 ]`);
    expect(await call("validate_spec", { path: "billing/collect-premium", text: linked })).toStartWith("No problems");
  });

  test("a clean file answers with the number of scenarios it read, and notes what will not stay", async () => {
    const { call } = await connect();
    const clean = await call("validate_spec", { path: "billing/dunning" });
    expect(clean).toStartWith("No problems in specs/billing/dunning.feature.md: 1 scenario read. Nothing was written.");
    expect(clean).toContain("There is no committed copy of this file");
    const unnumbered = await call("validate_spec", { text: "# F\n\n## Beta @v1 [proposed]\n\n## Alpha @v1 [proposed]\n" });
    expect(unnumbered).toStartWith("No problems in the text: 2 scenarios read.");
    expect(unnumbered).toContain("No heading carries its number");
    const misnumbered = await call("validate_spec", { text: "# F\n\n## S2: Beta @v1 [proposed]\n\n## S1: Alpha @v1 [proposed]\n" });
    expect(misnumbered).toContain("The scenarios are not numbered 1 to 2 in file order (line 3)");
    expect(await call("validate_spec", { text: "No heading\n" })).toContain("- line 1: Not a feature file: it must start with the feature heading");
  });
});

describe("what no tool does", () => {
  test("no tool publishes, deletes, moves or renames", async () => {
    const { client } = await connect();
    const tools = (await client.listTools()).tools;
    expect(tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name).sort()).toEqual([...WRITE_TOOLS].sort());
    for (const t of tools) {
      expect(t.name).not.toMatch(/publish|delete|remove|move|rename/);
      expect(t.annotations?.destructiveHint).toBe(false);
    }
  });

  test("a call that asks for another status is refused", async () => {
    const { call, refused } = await connect();
    const args = { feature: "billing/dunning", name: "A final notice", body: "- a final notice is posted" };
    for (const status of ["published", "[published]", "draft"]) {
      expect(await refused("propose_scenario", { ...args, status })).toContain("A tool writes [proposed] scenarios only");
    }
    expect(await refused("create_feature", { name: "Notices", status: "published" })).toContain("publishing is a person's act in the app");
    expect(await fileText("specs/billing/dunning.feature.md")).toBe(DUNNING);
    // Saying proposed is saying nothing.
    await call("propose_scenario", { ...args, status: "proposed" });
    expect(await fileText("specs/billing/dunning.feature.md")).toContain("## S2: A final notice @v1 [proposed]");
    // A file with a published scenario comes back published, and only that one.
    await call("propose_scenario", { feature: "billing/collect-premium", name: "A fourth", body: "- a step" });
    expect(scenarioHeadings(await fileText("specs/billing/collect-premium.feature.md")).filter((h) => h.status === "published").map((h) => h.name)).toEqual(["Retry schedule"]);
  });
});

describe("a read-only spec folder", () => {
  test("a read-only folder refuses the three write tools and changes no file", async () => {
    const { refused } = await connect({ readOnly: true });
    const url = "https://github.com/acme/billing/blob/main/tests/autopay.test.ts#L7";
    expect(await refused("propose_scenario", { feature: "billing/dunning", name: "A final notice", body: "- a step" })).toBe(
      "This spec folder is read-only: propose_scenario changes nothing here. The other tools answer as in any folder.",
    );
    expect(await refused("create_feature", { folder: "billing", name: "Refunds" })).toContain("This spec folder is read-only: create_feature");
    expect(await refused("link_test", { feature: "billing/dunning", scenario: "S1", name: "a test", url })).toContain("This spec folder is read-only: link_test");
    expect(await fileText("specs/billing/dunning.feature.md")).toBe(DUNNING);
    expect((await readdir(join(dir, "specs/billing"))).sort()).toEqual(["collect-premium.feature.md", "display-name.txt", "dunning.feature.md", "feature-order.txt"]);
  });

  test("a read-only folder answers the other tools as any folder does", async () => {
    const { call, client } = await connect({ readOnly: true });
    expect(await call("search_specs", { query: "autopay" })).toContain("Failed autopay starts the grace period");
    expect(await call("list_features")).toContain("Dunning");
    expect(await call("validate_spec", { path: "billing/dunning" })).toStartWith("No problems");
    expect(client.getInstructions()).toContain("This folder is read-only: propose_scenario, create_feature and link_test are refused.");
    expect(basename(dir)).toBe("specs-acme");
  });
});

// ------------------------------------------------- the same, with no server
//
// The tools are plain functions of the folder's model and of a file's text
// (src/mcp/specsModel.ts, specsTools.ts, specsWrite.ts): the server only
// reads the folder, calls them and writes what they return.
// (Imported here, not at the top: the specs link to this file's tests by line.)
import {
  NODE_KINDS,
  featureAt,
  featureId,
  featureLink,
  featureRoute,
  featuresIn,
  flagId,
  folderId,
  memberId,
  otherEnd,
  scenarioId,
  scenarioLink,
  scenarioTitle,
  testFilePath,
  testFileUrl,
} from "../src/mcp/specsModel";
import { runSpecsMcpServer } from "../src/mcp/specsServer";
import {
  ToolError,
  featureRef,
  featureWhere,
  findScenarios,
  findTests,
  getFeature,
  getScenario,
  resolveFeature,
  resolveScenario,
  scenarioRef,
  suggestFeature,
  versionOf,
} from "../src/mcp/specsTools";
import { linkTest, newFeature, proposeScenario, refuseStatus, validateSpec, validationText } from "../src/mcp/specsWrite";
import { isFenceLine } from "../src/server/parser";
import { SEARCH_FIELDS, SEARCH_OPTIONS, snippetOf } from "../src/server/searchText";

describe("the tools without a server", () => {
  test("a feature's route, its links and its node are read off its file's path", async () => {
    const m = await model();
    const collect = featureAt(m, "billing/collect-premium")!;
    expect(collect.name).toBe("Collect premium");
    expect(featureAt(m, "billing/nowhere")).toBeUndefined();
    expect(featureRoute(collect.fileName)).toBe("billing/collect-premium");
    expect(featureRoute("notes/plain.feature.md")).toBe("notes/plain");
    expect(featureLink(m, collect)).toBe("specdriven://specs-acme/features/billing/collect-premium");
    expect(featureLink({ name: "my specs" }, collect)).toBe("specdriven://my%20specs/features/billing/collect-premium");
    expect(featureWhere(m, collect)).toBe("specdriven://specs-acme/features/billing/collect-premium · specs/billing/collect-premium.feature.md");
    expect(featureRef(m, collect, "  ")).toBe(`  Collect premium (feature)\n    ${featureWhere(m, collect)}`);

    const retry = resolveScenario(collect, "retry-schedule");
    expect(retry.versions.map(scenarioTitle)).toEqual(["S3: Retry schedule @v1 [published]", "S4: Retry schedule @v2 [proposed]"]);
    expect(scenarioLink(m, retry.versions[1]!)).toBe("specdriven://specs-acme/features/billing/collect-premium/scenarios/retry-schedule/v2");
    expect(scenarioRef(m, retry.versions[0]!)).toBe(
      "S3: Retry schedule @v1 [published] — Collect premium\n  specdriven://specs-acme/features/billing/collect-premium/scenarios/retry-schedule/v1 · specs/billing/collect-premium.feature.md:27",
    );
    expect(versionOf(retry, undefined).version).toBe(2);
    expect(versionOf(retry, 1).status).toBe("published");
    expect(() => versionOf(retry, 3)).toThrow(ToolError);

    // The nodes these stand for are in the graph under the ids the helpers give.
    const { nodes } = m.graph;
    expect(nodes.get(featureId(collect))).toMatchObject({ kind: "feature", label: "Collect premium" });
    expect(nodes.get(scenarioId(retry))).toMatchObject({ kind: "scenario", label: "Retry schedule" });
    expect(nodes.get(folderId("specs/billing"))!.kind).toBe("folder");
    expect(nodes.get(flagId("New-Checkout"))!.label).toBe("new-checkout");
    expect(nodes.get(memberId("ADA LOVELACE"))!.label).toBe("Ada Lovelace");
    expect(new Set([...nodes.values()].map((n) => n.kind))).toEqual(new Set(NODE_KINDS));
  });

  test("a test's file is its url without the line, and an edge has two ends", async () => {
    expect(testFileUrl(`${COLLECT}#L40`)).toBe(COLLECT);
    expect(testFilePath(`${COLLECT}#L40`)).toBe("tests/collect.test.ts");
    expect(testFilePath("https://github.com/acme/app/blob/main/src/test/My%20Test.java#L3")).toBe("src/test/My Test.java");
    expect(testFilePath("https://example.com/elsewhere")).toBe("https://example.com/elsewhere");

    const m = await model();
    const file = [...m.graph.nodes.values()].find((n) => n.kind === "file" && n.label === "tests/collect.test.ts")!;
    const edges = m.graph.around.get(file.id)!;
    // Three tests are in the file; each edge leads from the file to one of them and back.
    expect(edges.map((e) => m.graph.nodes.get(otherEnd(e, file.id))!.label).sort()).toEqual([
      "a declined card starts the grace period",
      "a reminder goes out on day five",
      "retries follow the schedule",
    ]);
    expect(edges.every((e) => otherEnd(e, otherEnd(e, file.id)) === file.id)).toBe(true);
  });

  test("a folder's features come in the order its file gives, the rest by name", async () => {
    await put("specs/billing/arrears.feature.md", "# Arrears\n");
    await put("specs/billing/write-off.feature.md", "# Write off\n");
    const m = await model();
    // dunning and collect-premium are listed in feature-order.txt; the other two are not.
    expect(featuresIn(m, "specs/billing").map((f) => f.name)).toEqual(["Dunning", "Collect premium", "Arrears", "Write off"]);
    expect(featuresIn(m, "specs/archive")).toEqual([]);
  });

  test("a feature is named by its path, its link or its one name, and a name two features share is refused", async () => {
    await put("specs/claims/dunning.feature.md", "# Dunning\n");
    const m = await model();
    expect(resolveFeature(m, "specs/billing/dunning.feature.md").fileName).toBe("specs/billing/dunning.feature.md");
    expect(resolveFeature(m, "specdriven://specs-acme/features/claims/dunning").fileName).toBe("specs/claims/dunning.feature.md");
    expect(resolveFeature(m, "collect premium").fileName).toBe("specs/billing/collect-premium.feature.md");
    expect(() => resolveFeature(m, "Dunning")).toThrow('2 features are named "Dunning" — pass the path of one:\n- billing/dunning\n- claims/dunning');
    expect(() => resolveFeature(m, " ")).toThrow("Pass feature");
  });

  test("the read tools answer from the model alone", async () => {
    const m = await model();
    expect(getFeature(m, { feature: "billing/dunning" })).toBe(
      [
        "# Dunning",
        "specdriven://specs-acme/features/billing/dunning · specs/billing/dunning.feature.md",
        "Scenarios: 0 published, 1 proposed",
        "## S1: A reminder letter is sent @v1 [proposed]",
        "specdriven://specs-acme/features/billing/dunning/scenarios/a-reminder-letter-is-sent/v1 · specs/billing/dunning.feature.md:3",
        "- **Given** a policy in arrears\n- **Then** a reminder letter is posted",
        `[test: a reminder goes out on day five : ${COLLECT}#L80 ]`,
      ].join("\n\n"),
    );
    expect(getScenario(m, { feature: "billing/dunning", scenario: "S1", version: 1 })).toStartWith(
      "# A reminder letter is sent — Dunning\n\n@v1 of 1 version. None is published yet.\n\n## S1: A reminder letter is sent @v1 [proposed]",
    );
    expect(findTests(m, { file: "ClaimTest.java" })).toContain(`- a claim gets a number — ${CLAIMS}#L12`);
    expect(() => findTests(m, { feature: "billing/dunning" })).toThrow("Pass feature and scenario together");
    expect(findScenarios(m, { status: "published" })).toStartWith("1 scenario in 1 feature with status: published:");
    expect(() => findScenarios(m, {})).toThrow(ToolError);
    expect(suggestFeature(m, { text: "a reminder letter for a policy in arrears" })).toContain("1. Dunning (feature)");
    expect(() => suggestFeature(m, { text: "  " })).toThrow(ToolError);
  });

  test("the write tools return the new text and touch no file", async () => {
    const proposed = proposeScenario(DUNNING, { name: "A final notice", body: "- a final notice is posted" });
    expect(proposed).toMatchObject({ name: "A final notice", version: 1, outcome: "added" });
    expect(proposed.text).toBe(`${DUNNING}\n## S2: A final notice @v1 [proposed]\n\n- a final notice is posted\n`);
    expect(proposeScenario(proposed.text, { name: "A final notice", body: "- a final notice is sent by post" }).outcome).toBe("reworded");
    const published = DUNNING.replace("[proposed]", "[published]");
    expect(proposeScenario(published, { name: "A reminder letter is sent", body: "- a text message" })).toMatchObject({ version: 2, outcome: "versioned" });
    expect(() => proposeScenario(DUNNING, { name: "A final notice", body: "  " })).toThrow(ToolError);

    const url = "https://github.com/acme/billing/blob/main/tests/dunning.test.ts";
    const at = { name: "A reminder letter is sent", version: 1 };
    const linked = linkTest(DUNNING, at, { name: "a second reminder", url: `${url}#L5` });
    expect(linked).toMatchObject({ outcome: "added", ref: `a second reminder : ${url}#L5` });
    expect(linked.text).toBe(`${DUNNING.trimEnd()}\n[test: a second reminder : ${url}#L5 ]\n`);
    expect(linkTest(linked.text, at, { name: "a second reminder", url: `${url}#L9` })).toMatchObject({ outcome: "moved", from: 5 });
    expect(linkTest(linked.text, at, { name: "a second reminder", url: `${url}#L5` })).toMatchObject({ outcome: "same", text: linked.text });
    expect(() => linkTest(DUNNING, { name: "No such scenario", version: 1 }, { name: "t", url: `${url}#L5` })).toThrow(ToolError);

    expect(newFeature({ folder: "Billing/Late fees", name: "  Charge a late fee ", description: "\nAfter the grace period.\n\n" })).toEqual({
      fileName: "specs/billing/late-fees/charge-a-late-fee.feature.md",
      name: "Charge a late fee",
      text: "# Charge a late fee\n\nAfter the grace period.\n",
    });
    expect(() => newFeature({ name: "Fenced", description: "```\nnever closed" })).toThrow("The code fence opened on line 1 of the description is never closed.");

    expect(() => refuseStatus("published")).toThrow("A tool writes [proposed] scenarios only, not [published]");
    expect(() => refuseStatus("[Draft]")).toThrow(ToolError);
    expect(refuseStatus(undefined)).toBeUndefined();
    expect(refuseStatus(" [proposed] ")).toBeUndefined();
    // The files of the folder are as they were.
    expect(await fileText("specs/billing/dunning.feature.md")).toBe(DUNNING);
  });

  test("a text is checked against the one before it, and the answer is the same list as text", () => {
    const clean = validateSpec(DUNNING, DUNNING);
    expect(clean).toEqual({ problems: [], notes: [], scenarios: 1 });
    expect(validationText("specs/billing/dunning.feature.md", clean)).toBe(
      "No problems in specs/billing/dunning.feature.md: 1 scenario read. Nothing was written.",
    );
    const published = DUNNING.replace("[proposed]", "[published]");
    const changed = validateSpec(published.replace("is posted", "is emailed"), published);
    expect(changed.problems).toHaveLength(1);
    expect(changed.problems[0]).toMatchObject({ line: 3 });
    expect(changed.problems[0]!.message).toContain("differs from the committed one");
    expect(validationText("the text", changed)).toStartWith("1 problem in the text (1 scenario read):\n- line 3: The body of the published scenario");
    // Published before, published now, body the same: nothing to say.
    expect(validateSpec(published, published).problems).toEqual([]);
    // No earlier copy: a published heading has nothing to vouch for it.
    expect(validateSpec(published, null).problems[0]!.message).toContain("is [published], which there is no earlier copy of the file to vouch for");
  });

  test("the search rules are the app's own, and a code fence is read as the parser reads it", () => {
    expect([...SEARCH_FIELDS]).toEqual(["name", "text", "attrs"]);
    expect(SEARCH_OPTIONS).toEqual({ boost: { name: 3, attrs: 2 }, prefix: true, fuzzy: 0.2 });
    // A hit in the text quotes the text; one only the attributes matched quotes them.
    expect(snippetOf("the policy enters a grace period", "[br:no-autopay:on]", ["grace"])).toBe("the policy enters a grace period");
    expect(snippetOf("the policy enters a grace period", "[br:no-autopay:on]", ["autopay"])).toBe("[br:no-autopay:on]");
    expect(snippetOf("the policy enters a grace period", undefined, ["autopay"])).toBe("the policy enters a grace period");

    expect(isFenceLine("```")).toBe(true);
    expect(isFenceLine("```ts")).toBe(true);
    expect(isFenceLine("~~~")).toBe(true);
    expect(isFenceLine("`code` in a line")).toBe(false);
    expect(isFenceLine("## S1: A heading @v1 [proposed]")).toBe(false);
  });

  test("the server runs over whichever transport it is given", async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await runSpecsMcpServer({ folder: dir, readOnly: true }, serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    expect(client.getServerVersion()?.name).toBe(SPECS_MCP_SERVER);
    const listed = (await client.callTool({ name: "list_features", arguments: {} })) as ToolText;
    expect(textOf(listed)).toContain("Collect premium");
    const refused = (await client.callTool({ name: "create_feature", arguments: { name: "Refunds" } })) as ToolText;
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("This spec folder is read-only");
    await client.close();
  });
});
