// The specs MCP server (specs/agents/mcp-server-for-specs.feature.md): the
// spec folder a coding session was started in, served to any agent that
// speaks MCP — the Claude and Codex panes, a terminal session. Eight tools
// read it, three write feature files in the app's form, one checks a file
// written by hand, and one resource holds the folder's own rules. The
// folder is read as it stands at each call (src/mcp/specsStore.ts); what the
// tools answer is in src/mcp/specsTools.ts and src/mcp/specsWrite.ts.
//
// Node APIs only: the desktop app runs the bundle as node.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { z } from "zod";
import { version } from "../../package.json";
import { NODE_KINDS, type NodeKind, type SpecModel } from "./specsModel";
import { SpecsStore } from "./specsStore";
import {
  CONVENTIONS_URI,
  SPECS_MCP_SERVER,
  SPECS_READONLY_ENV,
  ToolError,
  featureRef,
  featureWhere,
  findScenarios,
  findTests,
  getFeature,
  getScenario,
  listFeatures,
  related,
  resolveFeature,
  resolveScenario,
  scenarioRef,
  searchSpecs,
  serverInstructions,
  suggestFeature,
  versionOf,
} from "./specsTools";
import { linkTest, newFeature, proposeScenario, refuseStatus, validateSpec, validationText } from "./specsWrite";

export interface SpecsMcpOptions {
  /** The spec folder; default the first argument, as an agent starts the server. */
  folder?: string | null;
  /** Whether the write tools are refused; default what the environment says. */
  readOnly?: boolean;
  /** The store, in place of one over `folder` (tests read its counters). */
  store?: SpecsStore;
}

/** The spec folder a command line names: the first argument that is not a flag. */
export function folderFromArgs(argv: readonly string[] = process.argv.slice(2)): string | null {
  return argv.find((a) => a !== "" && !a.startsWith("-")) ?? null;
}

/** Whether the environment marks the folder read-only. */
export function readOnlyFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[SPECS_READONLY_ENV] === "1";
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });

/** A tool's answer: its text, or the refusal as text with isError — never a thrown error. */
async function answer(fn: () => Promise<string>): Promise<ToolResult> {
  try {
    return text(await fn());
  } catch (e) {
    return { ...text(e instanceof ToolError ? e.message : ((e as Error).message ?? String(e))), isError: true };
  }
}

const reads = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const writes = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const status = z.enum(["proposed", "published", "implemented"]);
const feature = z.string().describe("The feature: its path (billing/collect-premium), its specdriven:// link, or its url in the app");
const scenario = z.string().describe("The scenario: its number in the feature (S3) or its name");
const folder = z.string().optional().describe("A folder of the spec tree, e.g. billing");

/** What a file was written to, for the answer of a write. */
const SYNC = "The app takes the change in as it takes any edit made on disk, and commits and pushes it on its next sync.";

/** The server, its tools registered; connect it to a transport to serve. */
export function createSpecsMcpServer(opts: SpecsMcpOptions = {}): McpServer {
  const store = opts.store ?? new SpecsStore(opts.folder === undefined ? folderFromArgs() : opts.folder);
  const readOnly = opts.readOnly ?? readOnlyFromEnv();
  const server = new McpServer(
    { name: SPECS_MCP_SERVER, version },
    { instructions: serverInstructions({ folder: store.dir, readOnly }) },
  );
  const read = <A>(fn: (model: SpecModel, args: A) => string) => (args: A) => answer(async () => fn(await store.model(), args));
  /** A write, or the refusal a read-only folder gives it. */
  const write = <A>(tool: string, fn: (model: SpecModel, args: A) => Promise<string>) => (args: A) =>
    answer(async () => {
      if (readOnly) throw new ToolError(`This spec folder is read-only: ${tool} changes nothing here. The other tools answer as in any folder.`);
      return fn(await store.model(), args);
    });

  server.registerResource(
    "conventions",
    CONVENTIONS_URI,
    {
      title: "The spec folder's conventions",
      description: "The feature file grammar and this folder's own rules: its AGENTS.md, its custom attribute keys, its members. Read it before writing a spec.",
      mimeType: "text/markdown",
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: await store.conventions() }] }),
  );

  server.registerTool(
    "search_specs",
    {
      title: "Search the specifications",
      description:
        "The scenarios and features whose text matches the words of a query, best first, each with a snippet, its link and its file and line — then what is connected to the matches: specs that share a test, a test file, a ticket, a flag or an attribute with one, or link to one, each with the reason. Matches words (prefixes and near spellings count), not meanings: rephrase when nothing matches.",
      inputSchema: {
        query: z.string().min(1).describe("Words to find in feature and scenario names and text"),
        status: status.optional().describe("Only scenarios of this status"),
        folder,
        limit: z.number().int().min(1).max(50).optional().describe("How many matches, and how many connected specs, at most; default 10"),
      },
      annotations: reads,
    },
    read(searchSpecs),
  );

  server.registerTool(
    "related",
    {
      title: "List what is connected to a spec, a test or a ticket",
      description:
        "Everything one edge away from a node of the spec folder's graph, grouped by kind. Name the node by a feature's or scenario's link or path, a test's url, name or file path, a ticket's key or url, a feature flag's name, a custom attribute (br:rule:on), a member, or a feature's or scenario's name. A test file answers with the scenarios that cite its tests. kinds keeps only some kinds; depth 2 adds what is two edges away, with the node that leads there.",
      inputSchema: {
        node: z.string().min(1).describe("What to start from, e.g. tests/collect.test.ts, BIL-42, new-checkout, or a specdriven:// link"),
        kinds: z.array(z.enum(NODE_KINDS as [string, ...string[]])).optional().describe("Only these kinds of neighbour"),
        depth: z.number().int().min(1).max(2).optional().describe("1 (default) or 2"),
      },
      annotations: reads,
    },
    read((model, args: { node: string; kinds?: string[]; depth?: number }) =>
      related(model, { node: args.node, ...(args.kinds ? { kinds: args.kinds as NodeKind[] } : {}), ...(args.depth ? { depth: args.depth } : {}) }),
    ),
  );

  server.registerTool(
    "list_features",
    {
      title: "List the features",
      description:
        "The folder tree of the specifications in the app's own order: each folder with its display name, each feature with its name, its link and how many of its scenarios are implemented, published and proposed. Pass folder for one part of the tree.",
      inputSchema: { folder },
      annotations: reads,
    },
    read(listFeatures),
  );

  server.registerTool(
    "get_feature",
    {
      title: "Read a feature",
      description:
        "A feature's name, tickets, flags, attributes, assignee and description, and its scenarios in file order with their bodies and test links. Only the latest version of each scenario unless versions is all.",
      inputSchema: {
        feature,
        versions: z.enum(["latest", "all"]).optional().describe("latest (default) or all"),
        status: status.optional().describe("Only scenarios of this status"),
      },
      annotations: reads,
    },
    read(getFeature),
  );

  server.registerTool(
    "get_scenario",
    {
      title: "Read one scenario and its versions",
      description:
        "Every version of one scenario, newest first, each with its status, body and test links, its ticket, flags, attributes and whether it is negative — and which version is the published one. Pass version for that version alone.",
      inputSchema: {
        feature,
        scenario,
        version: z.number().int().min(1).optional().describe("One version only"),
      },
      annotations: reads,
    },
    read(getScenario),
  );

  server.registerTool(
    "find_tests",
    {
      title: "Find the tests scenarios cite",
      description:
        "The automated tests the scenarios link to, each once with its name, its url with the line, and the scenarios that cite it. Find them by words of the test's name (query), by a test file's path (file), or list the tests of one scenario (feature and scenario). Only tests a scenario cites are known: no code repository is read.",
      inputSchema: {
        query: z.string().optional().describe("Words of a test's name"),
        file: z.string().optional().describe("A test file's path, e.g. tests/collect.test.ts"),
        feature: feature.optional(),
        scenario: scenario.optional(),
        limit: z.number().int().min(1).max(200).optional().describe("How many tests at most; default 50"),
      },
      annotations: reads,
    },
    read(findTests),
  );

  server.registerTool(
    "find_scenarios",
    {
      title: "Filter scenarios without a search text",
      description:
        "The scenarios every given filter holds for, grouped by feature: status, untested (no test link), folder, flag (name, or name:on), attribute (key, or key:name:value), negative, assigned (the member the feature is assigned to). At least one filter. status proposed with untested true is the work not yet covered by a test.",
      inputSchema: {
        status: status.optional(),
        untested: z.boolean().optional().describe("true: no test link; false: at least one"),
        folder,
        flag: z.string().optional().describe("A feature flag: its name, or name:on / name:off"),
        attribute: z.string().optional().describe("A custom attribute: its key, or key:name, or key:name:value"),
        negative: z.boolean().optional().describe("true: negative scenarios only"),
        assigned: z.string().optional().describe("A member's name"),
        limit: z.number().int().min(1).max(1000).optional().describe("How many scenarios at most; default 200"),
      },
      annotations: reads,
    },
    read(findScenarios),
  );

  server.registerTool(
    "suggest_feature",
    {
      title: "Find where new behaviour belongs",
      description:
        "Up to five features closest to a piece of behaviour you are about to specify, the best first, each with the scenarios that put it there and what it shares with them. Names a scenario that already says the same thing, so you add a version instead of a duplicate. When nothing is close, lists the folders a new feature could go in.",
      inputSchema: { text: z.string().min(1).describe("The behaviour, in a sentence or as the scenario's steps") },
      annotations: reads,
    },
    read(suggestFeature),
  );

  server.registerTool(
    "propose_scenario",
    {
      title: "Propose a scenario",
      description:
        "Add a [proposed] scenario to a feature, written in the app's canonical form: @v1 at the end of the file (or after another scenario), the next version right after a published scenario of the same name — which is left untouched — or a still-proposed scenario of that name reworded in place. Never publishes. The body is the scenario's steps as markdown, without a heading.",
      inputSchema: {
        feature,
        name: z.string().min(1).describe("The scenario's name: no number, version or status"),
        body: z.string().min(1).describe("The steps as markdown: - **Given** … - **When** … - **Then** …"),
        after: z.string().optional().describe("The scenario the new one follows: its number (S3) or name; default the end of the file"),
        negative: z.boolean().optional().describe("true for a scenario that guards a failure or an edge case"),
        ticket: z.string().optional().describe("The ticket tracking it, as its file line: [Jira:BIL-42](https://…)"),
        flags: z.array(z.string()).optional().describe("Feature flags gating it: new-checkout:on"),
        attributes: z.array(z.string()).optional().describe("Custom attributes: br:young-driver-surcharge:on"),
        status: z.string().optional().describe("Always proposed: any other status is refused"),
      },
      annotations: writes,
    },
    write("propose_scenario", async (model, args: { feature: string; name: string; body: string; after?: string; negative?: boolean; ticket?: string; flags?: string[]; attributes?: string[]; status?: string }) => {
      const f = resolveFeature(model, args.feature);
      const made = proposeScenario(f.text, args);
      await store.write(f.fileName, made.text);
      const now = (await store.model()).byFile.get(f.fileName)!;
      const entry = now.scenarios.find((s) => s.name === made.name && s.version === made.version)!;
      const said =
        made.outcome === "added"
          ? "Added"
          : made.outcome === "versioned"
            ? `Added as the next version: @v${made.version - 1} is published and was left as it is`
            : "Reworded in place: a scenario of this name was already proposed";
      return `${said}.\n${scenarioRef(await store.model(), entry)}\n${SYNC}`;
    }),
  );

  server.registerTool(
    "create_feature",
    {
      title: "Start a new feature",
      description:
        "Create a feature file: specs/<folder>/<slug of the name>.feature.md, the name as its heading and the description under it. A folder that does not exist yet is created. Refused when the file exists. Add its scenarios with propose_scenario.",
      inputSchema: {
        folder: z.string().optional().describe("The folder it goes in, e.g. billing; default the top of the spec tree"),
        name: z.string().min(1).describe("The feature's name"),
        description: z.string().optional().describe("Free markdown under the heading; no scenario headings"),
        status: z.string().optional().describe("Always proposed: any other status is refused"),
      },
      annotations: writes,
    },
    write("create_feature", async (model, args: { folder?: string; name: string; description?: string; status?: string }) => {
      refuseStatus(args.status);
      const made = newFeature(args);
      const there = model.byFile.get(made.fileName);
      if (there || (await store.text(made.fileName)) !== null) {
        throw new ToolError(
          `${made.fileName} exists already${there ? `: ${featureRef(model, there)}` : ""}\nAdd to it with propose_scenario, or pick another name.`,
        );
      }
      await store.write(made.fileName, made.text);
      const now = await store.model();
      return `Created ${made.name}.\n${featureWhere(now, now.byFile.get(made.fileName)!)}\n${SYNC}`;
    }),
  );

  server.registerTool(
    "link_test",
    {
      title: "Link a test to a scenario",
      description:
        "Add an automated test to a scenario as [test: <name> : <url>#L<line> ] at the end of its body — the newest version unless version says which. The same test linked again moves its line. Works on a published scenario too. The url is the test's file on GitHub with the line the test starts on; the name is the test function's, with no \":\" or \"]\".",
      inputSchema: {
        feature,
        scenario,
        version: z.number().int().min(1).optional().describe("The version to link; default the newest"),
        name: z.string().min(1).describe("The test's name, as its test(\"…\") title or method name"),
        url: z.string().min(1).describe("https://github.com/<org>/<repo>/blob/<branch>/<file>#L<line>"),
      },
      annotations: { ...writes, idempotentHint: true },
    },
    write("link_test", async (model, args: { feature: string; scenario: string; version?: number; name: string; url: string }) => {
      const f = resolveFeature(model, args.feature);
      const target = versionOf(resolveScenario(f, args.scenario), args.version);
      const linked = linkTest(f.text, target, args);
      if (linked.outcome !== "same") await store.write(f.fileName, linked.text);
      const now = await store.model();
      const entry = now.byFile.get(f.fileName)!.scenarios.find((s) => s.name === target.name && s.version === target.version)!;
      const said =
        linked.outcome === "added"
          ? "Linked"
          : linked.outcome === "moved"
            ? `Moved the link${linked.from ? ` from line ${linked.from}` : ""}: this test was linked already`
            : "Linked already, at this line: nothing changed";
      return `${said}.\n[test: ${linked.ref} ]\n${scenarioRef(now, entry)}${linked.outcome === "same" ? "" : `\n${SYNC}`}`;
    }),
  );

  server.registerTool(
    "validate_spec",
    {
      title: "Check a feature file before saving it",
      description:
        "The problems in a feature file written by hand, each with its line: a heading that reads as a scenario but will not parse and why, a code fence left open, two scenarios with one name and version, a status other than [proposed] that the file did not have before, a published body that differs from the committed one. Pass path to check the file on disk, or text to check a text before it is saved (with path, against that file's committed copy). Writes nothing.",
      inputSchema: {
        path: z.string().optional().describe("The feature file: its path (billing/collect-premium), link or url"),
        text: z.string().optional().describe("The file's whole text, to check before saving"),
      },
      annotations: reads,
    },
    (args: { path?: string; text?: string }) =>
      answer(async () => {
        if (args.path === undefined && args.text === undefined) throw new ToolError("Pass path (a feature file here) or text (a file's whole text), or both.");
        if (args.path === undefined) return validationText("the text", validateSpec(args.text!, null));
        const model = await store.model();
        // A path may name a file not written yet: then the text is all there is.
        let fileName: string;
        try {
          fileName = resolveFeature(model, args.path).fileName;
        } catch (e) {
          if (args.text === undefined) throw e;
          return validationText(args.path, validateSpec(args.text, null));
        }
        const onDisk = model.byFile.get(fileName)!.text;
        const before = (await store.committed(fileName)) ?? (args.text === undefined ? null : onDisk);
        return validationText(fileName, validateSpec(args.text ?? onDisk, before));
      }),
  );

  return server;
}

/** Serve until the other end closes: over stdio, unless another transport is given. */
export async function runSpecsMcpServer(opts: SpecsMcpOptions = {}, transport: Transport = new StdioServerTransport()): Promise<void> {
  await createSpecsMcpServer(opts).connect(transport);
}
