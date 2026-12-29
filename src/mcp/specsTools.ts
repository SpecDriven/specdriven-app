// What the specs MCP server answers
// (specs/agents/mcp-server-for-specs.feature.md), apart from the wire and
// the disk: each read tool as a function from the folder's model
// (src/mcp/specsModel.ts) and the call's arguments to the text handed back.
// Pure and free of the MCP SDK, so the core (src/server/agentMcp.ts) shares
// the names without loading it.

import { formatAttribute, formatExternalLink, formatFeatureFlags, formatTestRef, isPublishedStatus, slugify, type ScenarioStatus } from "../server/parser";
import { snippetOf } from "../server/searchText";
import { SPECS_FOLDER } from "../server/walk";
import { ToolError, truncate } from "./toolText";
import {
  featureAt,
  featureId,
  featureLink,
  featureRoute,
  featuresIn,
  flagId,
  folderId,
  folderPath,
  latest,
  memberId,
  otherEnd,
  parseFeatureRef,
  scenarioId,
  scenarioLink,
  scenarioTitle,
  subfolders,
  testFilePath,
  testFileUrl,
  type EdgeRel,
  type FeatureEntry,
  type GraphEdge,
  type GraphNode,
  type NodeKind,
  type ScenarioEntry,
  type ScenarioGroup,
  type SpecModel,
} from "./specsModel";

export { ToolError } from "./toolText";

/** The server's name: its tools reach the agent as `mcp__specdriven-specs__<tool>`. */
export const SPECS_MCP_SERVER = "specdriven-specs";

/** Set to `1` for a spec folder the write tools must leave alone. */
export const SPECS_READONLY_ENV = "SPECDRIVEN_SPECS_READONLY";

/** The resource an agent reads before it writes: the folder's own rules. */
export const CONVENTIONS_URI = "specdriven://conventions";

/** The tools that change a file. */
export const WRITE_TOOLS = ["propose_scenario", "create_feature", "link_test"] as const;

/** How many rows a list shows when the call does not say. */
const DEFAULT_LIMIT = 10;

const quote = (text: string) => `"${text}"`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ----------------------------------------------------------- where it is

/** Where a feature is: its link and its file. */
export function featureWhere(model: SpecModel, f: FeatureEntry): string {
  return `${featureLink(model, f)} · ${f.fileName}`;
}

/** Where a scenario version is: its link, its file and the line of its heading. */
function scenarioWhere(model: SpecModel, s: ScenarioEntry): string {
  return `${scenarioLink(model, s)} · ${s.feature.fileName}${s.line === null ? "" : `:${s.line}`}`;
}

/** A scenario version as every answer names it: heading, feature, link, file and line. */
export function scenarioRef(model: SpecModel, s: ScenarioEntry, indent = ""): string {
  return `${indent}${scenarioTitle(s)} — ${s.feature.name}\n${indent}  ${scenarioWhere(model, s)}`;
}

/** A feature as every answer names it. */
export function featureRef(model: SpecModel, f: FeatureEntry, indent = ""): string {
  return `${indent}${f.name} (feature)\n${indent}  ${featureWhere(model, f)}`;
}

const counts = (scenarios: readonly ScenarioEntry[]) => {
  const published = scenarios.filter((s) => s.status === "published").length;
  const proposed = scenarios.filter((s) => s.status === "proposed").length;
  const implemented = scenarios.filter((s) => s.status === "implemented").length;
  return `${implemented ? `${implemented} implemented, ` : ""}${published} published, ${proposed} proposed`;
};

// ------------------------------------------------------ naming a feature

/** Features whose names are nearest a text, best first. */
function nearestFeatures(model: SpecModel, text: string, limit = 5): FeatureEntry[] {
  const byName = model.index
    .search(text, { fields: ["name"], filter: (r) => String(r.id).startsWith("feature:") })
    .map((r) => model.byFile.get(String(r.id).slice("feature:".length))!)
    .filter(Boolean);
  const last = slugify(text.split("/").pop() ?? "");
  const byPath = last ? model.features.filter((f) => featureRoute(f.fileName).includes(last)) : [];
  return [...new Set([...byName, ...byPath])].slice(0, limit);
}

function nearestText(model: SpecModel, text: string): string {
  const near = nearestFeatures(model, text);
  if (near.length === 0) return "list_features shows the features there are.";
  return `Nearest:\n${near.map((f) => `- ${f.name} — ${featureRoute(f.fileName)}`).join("\n")}`;
}

/**
 * The feature a call names: by its path with or without `specs/` and
 * `.feature.md`, by its `specdriven://` link or its url in the app, or by
 * its name when only one feature has it.
 */
export function resolveFeature(model: SpecModel, ref: string): FeatureEntry {
  const text = ref.trim();
  if (!text) throw new ToolError("Pass feature: the feature's path (billing/collect-premium), its specdriven:// link, or its url in the app.");
  const raw = text.replace(/^\/+|\/+$/g, "").replace(/\.feature(\.md)?$/, "");
  const found =
    featureAt(model, parseFeatureRef(text).route) ??
    featureAt(model, raw.startsWith(`${SPECS_FOLDER}/`) ? raw.slice(SPECS_FOLDER.length + 1) : raw);
  if (found) return found;
  const named = model.features.filter((f) => f.name.toLowerCase() === text.toLowerCase());
  if (named.length === 1) return named[0]!;
  if (named.length > 1) {
    throw new ToolError(
      `${named.length} features are named ${quote(text)} — pass the path of one:\n${named.map((f) => `- ${featureRoute(f.fileName)}`).join("\n")}`,
    );
  }
  throw new ToolError(`No feature at ${quote(text)}. ${nearestText(model, text)}`);
}

/** The scenario a call names in a feature: `S3`, its name, or its slug in a link. */
export function resolveScenario(feature: FeatureEntry, ref: string): ScenarioGroup {
  const text = ref.trim();
  const numbered = text.match(/^S([1-9]\d*)$/i);
  if (numbered) {
    const at = feature.scenarios.find((s) => s.number === Number(numbered[1]));
    if (at) return feature.groups.find((g) => g.name === at.name)!;
  }
  const name = text.replace(/^S[1-9]\d*:\s+/i, "").replace(/\s+@v[1-9]\d*(\s+\[\w+\])?$/, "");
  const found =
    feature.groups.find((g) => g.name === name) ??
    feature.groups.find((g) => g.name.toLowerCase() === name.toLowerCase()) ??
    feature.groups.find((g) => slugify(g.name) === slugify(name));
  if (found) return found;
  const list = feature.scenarios.slice(0, 40).map((s) => `- ${scenarioTitle(s)}`);
  throw new ToolError(
    `${feature.name} has no scenario ${quote(text)}.${list.length ? ` Its scenarios:\n${list.join("\n")}` : " It has no scenarios yet."}`,
  );
}

/** One version of a scenario, or the refusal that lists the versions there are. */
export function versionOf(group: ScenarioGroup, version: number | undefined): ScenarioEntry {
  if (version === undefined) return latest(group);
  const found = group.versions.find((s) => s.version === version);
  if (found) return found;
  throw new ToolError(
    `${quote(group.name)} has no @v${version}. Its versions: ${group.versions.map((s) => `@v${s.version} [${s.status}]`).join(", ")}.`,
  );
}

// ------------------------------------------------------------ the blocks

/** The metadata lines a scenario carries, as its file writes them. */
function scenarioMeta(s: ScenarioEntry): string[] {
  const lines: string[] = [];
  if (s.negative) lines.push("[negative]");
  if (s.flags.length) lines.push(formatFeatureFlags(s.flags));
  if (s.attributes.length) lines.push(s.attributes.map(formatAttribute).join(" "));
  for (const link of s.links) lines.push(formatExternalLink(link));
  return lines;
}

/** One version in full: heading, where it is, metadata, body, tests. */
function scenarioBlock(model: SpecModel, s: ScenarioEntry, note = ""): string {
  const parts = [`## ${scenarioTitle(s)}${note}`, scenarioWhere(model, s)];
  const meta = scenarioMeta(s);
  if (meta.length) parts.push(meta.join("\n"));
  if (s.body) parts.push(s.body);
  parts.push(s.tests.length ? s.tests.map((t) => `[test: ${formatTestRef(t)} ]`).join("\n") : "No test is linked.");
  return parts.join("\n\n");
}

/** What the older versions of a scenario are, for the note beside the newest. */
function olderNote(group: ScenarioGroup, shown: ScenarioEntry): string {
  const older = group.versions.filter((s) => s !== shown);
  if (older.length === 0) return "";
  return ` (${older.map((s) => `@v${s.version} is ${s.status}`).join(", ")})`;
}

// ---------------------------------------------------------- list_features

export function listFeatures(model: SpecModel, args: { folder?: string }): string {
  const root = folderPath(args.folder ?? "");
  if (!model.folders.has(root)) {
    const known = [...model.folders.keys()].filter((p) => p !== SPECS_FOLDER).sort();
    throw new ToolError(`No folder ${quote(args.folder ?? "")}.${known.length ? ` Folders:\n${known.map((p) => `- ${p}`).join("\n")}` : ""}`);
  }
  const lines: string[] = [];
  const walk = (folder: string, depth: number) => {
    const pad = "  ".repeat(depth);
    const meta = model.folders.get(folder);
    const features = featuresIn(model, folder);
    const folders = subfolders(model, folder);
    const empty = features.length === 0 && folders.length === 0;
    lines.push(`${pad}${folder}/${meta?.displayName ? ` — ${meta.displayName}` : ""}${empty ? " (empty)" : ""}`);
    for (const f of features) {
      lines.push(`${pad}  - ${f.name} — ${counts(f.scenarios)} — ${featureLink(model, f)}`);
    }
    for (const sub of folders) walk(sub, depth + 1);
  };
  walk(root, 0);
  const within = model.features.filter((f) => f.folder === root || f.folder.startsWith(`${root}/`));
  const head = `${plural(within.length, "feature")} under ${root}/ — ${counts(within.flatMap((f) => f.scenarios))} scenarios.`;
  return truncate(`${head}\n\n${lines.join("\n")}`);
}

// ------------------------------------------------------------ get_feature

export function getFeature(
  model: SpecModel,
  args: { feature: string; versions?: "latest" | "all"; status?: ScenarioStatus },
): string {
  const f = resolveFeature(model, args.feature);
  const head = [`# ${f.name}`, featureWhere(model, f)];
  const p = f.parsed;
  const meta: string[] = [];
  if (p.links?.length) meta.push(`Tickets: ${p.links.map(formatExternalLink).join(" ")}`);
  if (p.flags?.length) meta.push(`Flags: ${formatFeatureFlags(p.flags)}`);
  if (p.attributes?.length) meta.push(`Attributes: ${p.attributes.map(formatAttribute).join(" ")}`);
  if (p.assigned) meta.push(`Assigned: ${p.assigned}`);
  meta.push(`Scenarios: ${counts(f.scenarios)}`);
  head.push(meta.join("\n"));
  if (p.description) head.push(p.description);

  const all = args.versions === "all";
  const blocks: string[] = [];
  for (const s of f.scenarios) {
    const group = f.groups.find((g) => g.name === s.name)!;
    if (!all && s !== latest(group)) continue;
    if (args.status && s.status !== args.status) continue;
    blocks.push(scenarioBlock(model, s, all ? "" : olderNote(group, s)));
  }
  if (blocks.length === 0) {
    blocks.push(f.scenarios.length === 0 ? "This feature has no scenarios yet." : `No scenario here is ${args.status}.`);
  }
  return truncate([...head, ...blocks].join("\n\n"));
}

// ----------------------------------------------------------- get_scenario

export function getScenario(
  model: SpecModel,
  args: { feature: string; scenario: string; version?: number },
): string {
  const f = resolveFeature(model, args.feature);
  const group = resolveScenario(f, args.scenario);
  const shown = args.version === undefined ? [...group.versions].reverse() : [versionOf(group, args.version)];
  const published = [...group.versions].reverse().find((s) => isPublishedStatus(s.status));
  const head = [
    `# ${group.name} — ${f.name}`,
    args.version === undefined
      ? `${plural(group.versions.length, "version")}, newest first. ${published ? `@v${published.version} is the ${published.status} one.` : "None is published yet."}`
      : `@v${args.version} of ${plural(group.versions.length, "version")}. ${published ? `@v${published.version} is the ${published.status} one.` : "None is published yet."}`,
  ];
  return truncate([...head, ...shown.map((s) => scenarioBlock(model, s))].join("\n\n"));
}

// ----------------------------------------------------------- search_specs

const inFolder = (f: FeatureEntry, folder: string | undefined) => {
  if (!folder) return true;
  const path = folderPath(folder);
  return f.folder === path || f.folder.startsWith(`${path}/`);
};

/** How much one shared thing says two specs belong together. */
const SHARED_WEIGHT: Partial<Record<NodeKind, number>> = { test: 5, ticket: 4, attribute: 2, flag: 2 };
const LINK_WEIGHT = 4;
const FILE_WEIGHT = 1;

const KIND_WORD: Record<NodeKind, string> = {
  folder: "folder",
  feature: "feature",
  scenario: "scenario",
  version: "version",
  test: "test",
  file: "test file",
  ticket: "ticket",
  flag: "flag",
  attribute: "attribute",
  member: "member",
};

interface Connection {
  node: GraphNode;
  score: number;
  /** The strongest reason it is listed, and how strong. */
  reason: string;
  best: number;
}

/**
 * What the matches lead to: the features and scenarios one edge away through
 * a test, a ticket, a flag or an attribute they share with a match, through
 * a test file, or through a link either way. A thing many specs share says
 * less than one few do.
 */
function connectedTo(model: SpecModel, matches: readonly string[]): Connection[] {
  const { nodes, around } = model.graph;
  const taken = new Set(matches);
  const found = new Map<string, Connection>();
  const specsAt = (id: string): string[] =>
    (around.get(id) ?? []).map((e) => otherEnd(e, id)).filter((o) => ["scenario", "feature"].includes(nodes.get(o)!.kind));
  const add = (id: string, score: number, reason: string) => {
    if (taken.has(id)) return;
    const node = nodes.get(id)!;
    const at = found.get(id) ?? { node, score: 0, reason, best: 0 };
    at.score += score;
    if (score > at.best) {
      at.best = score;
      at.reason = reason;
    }
    found.set(id, at);
  };
  matches.forEach((m, rank) => {
    const from = nodes.get(m);
    if (!from) return;
    const near = 1 / (1 + rank);
    const spread = (others: string[], weight: number, reason: string) => {
      const share = (weight * near) / Math.log2(2 + others.length);
      for (const o of others) add(o, share, reason);
    };
    for (const e of around.get(m) ?? []) {
      const x = nodes.get(otherEnd(e, m))!;
      if (e.rel === "links to") {
        add(x.id, LINK_WEIGHT * near, e.from === m ? `${quote(from.label)} links to it` : `links to ${quote(from.label)}`);
        continue;
      }
      const weight = SHARED_WEIGHT[x.kind];
      if (weight === undefined) continue;
      spread(specsAt(x.id), weight, `shares the ${KIND_WORD[x.kind]} ${x.label} with ${quote(from.label)}`);
      if (x.kind !== "test") continue;
      for (const inFile of around.get(x.id) ?? []) {
        if (inFile.rel !== "in file") continue;
        const file = nodes.get(inFile.to)!;
        const tests = (around.get(file.id) ?? []).filter((t) => t.rel === "in file").map((t) => t.from);
        spread([...new Set(tests.flatMap(specsAt))], FILE_WEIGHT, `shares the test file ${file.label} with ${quote(from.label)}`);
      }
    }
  });
  return [...found.values()].sort((a, b) => b.score - a.score || a.node.label.localeCompare(b.node.label));
}

/** The version of a scenario an answer shows: the newest, or the newest of a status. */
function shownVersion(group: ScenarioGroup, status: ScenarioStatus | undefined): ScenarioEntry | null {
  if (!status) return latest(group);
  return [...group.versions].reverse().find((s) => s.status === status) ?? null;
}

export function searchSpecs(
  model: SpecModel,
  args: { query: string; status?: ScenarioStatus; folder?: string; limit?: number },
): string {
  const query = args.query.trim();
  const limit = args.limit ?? DEFAULT_LIMIT;
  const nothing = `Nothing matches ${quote(query)}. The search reads words, not meanings: try other words for the same thing.`;
  if (!query) throw new ToolError("Pass query: the words to find.");
  const { nodes } = model.graph;
  const hits = model.index.search(query).filter((r) => {
    const node = nodes.get(r.node as string);
    if (!node?.feature || !inFolder(node.feature, args.folder)) return false;
    if (!args.status) return true;
    return node.entry?.status === args.status;
  });
  if (hits.length === 0) return nothing;

  const lines = hits.slice(0, limit).map((r, i) => {
    const node = nodes.get(r.node as string)!;
    const snippet = snippetOf(r.text as string, r.attrs as string | undefined, r.terms);
    const ref = node.entry ? scenarioRef(model, node.entry, "   ").trimStart() : featureRef(model, node.feature!, "   ").trimStart();
    return `${i + 1}. ${ref}${snippet ? `\n   ${snippet}` : ""}`;
  });

  // The matches as the graph knows them: a version stands for its scenario.
  const matched = [...new Set(hits.map((r) => {
    const node = nodes.get(r.node as string)!;
    return node.group ? scenarioId(node.group) : node.id;
  }))];
  const connected = connectedTo(model, matched)
    .map((c) => {
      if (!c.node.feature || !inFolder(c.node.feature, args.folder)) return null;
      if (c.node.kind === "feature") return args.status ? null : { ref: featureRef(model, c.node.feature, "   ").trimStart(), reason: c.reason };
      const shown = shownVersion(c.node.group!, args.status);
      return shown ? { ref: scenarioRef(model, shown, "   ").trimStart(), reason: c.reason } : null;
    })
    .filter((c) => c !== null)
    .slice(0, limit);

  const out = [`Matches for ${quote(query)} (${hits.length > limit ? `${limit} of ${hits.length}` : hits.length}):`, lines.join("\n")];
  if (connected.length) {
    out.push(
      `Connected to the matches (${connected.length}):`,
      connected.map((c, i) => `${i + 1}. ${c.ref}\n   ${c.reason}`).join("\n"),
    );
  }
  return truncate(out.join("\n\n"));
}

// ---------------------------------------------------------------- related

const KIND_HEADING: Record<NodeKind, string> = {
  folder: "Folders",
  feature: "Features",
  scenario: "Scenarios",
  version: "Versions",
  test: "Tests",
  file: "Test files",
  ticket: "Tickets",
  flag: "Feature flags",
  attribute: "Attributes",
  member: "Members",
};

/** An edge read from its `to` end, naming what stands at the `from` end. */
const BACKWARDS: Record<EdgeRel, string> = {
  contains: "in",
  "version of": "has the version",
  "tested by": "tests",
  "in file": "holds",
  "tracked by": "tracks",
  "gated by": "gates",
  tagged: "tags",
  "assigned to": "has assigned",
  "links to": "linked from",
};

/** How a neighbour stands to the node an edge ties it to. */
function relation(edge: GraphEdge, neighbour: string, to: GraphNode): string {
  return `${edge.from === neighbour ? edge.rel : BACKWARDS[edge.rel]} ${quote(to.label)}`;
}

function nodeLine(model: SpecModel, node: GraphNode): string {
  switch (node.kind) {
    case "feature":
      return featureRef(model, node.feature!, "  ").trimStart();
    case "scenario":
      return scenarioRef(model, latest(node.group!), "  ").trimStart();
    case "version":
      return scenarioRef(model, node.entry!, "  ").trimStart();
    case "test":
    case "file":
    case "ticket":
      return `${node.label} — ${node.url}`;
    case "flag":
      return `[ff:${node.label}]`;
    default:
      return node.label;
  }
}

/** A lower-cased text with nothing but letters and digits between single spaces. */
const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The nodes a call names: a feature's or scenario's link or path, a test's
 * url, name or file, a ticket's key or url, a flag, an attribute, a member,
 * or a feature's or scenario's name — in that order, the first that names
 * something.
 */
function resolveNodes(model: SpecModel, ref: string): GraphNode[] {
  const text = ref.trim();
  if (!text) throw new ToolError("Pass node: a link, a test's url, name or file, a ticket's key, a flag, an attribute, or a name.");
  const { nodes } = model.graph;
  const all = [...nodes.values()];
  const lower = text.toLowerCase();
  const of = (kind: NodeKind) => all.filter((n) => n.kind === kind);

  // A feature or a scenario, by link, url or path.
  const parsed = parseFeatureRef(text);
  const feature = featureAt(model, parsed.route);
  if (feature) {
    const group = parsed.scenario ? feature.groups.find((g) => slugify(g.name) === parsed.scenario) : undefined;
    return [nodes.get(group ? scenarioId(group) : featureId(feature))!];
  }

  if (/^https?:\/\//i.test(text)) {
    const exact = all.filter((n) => n.url === text);
    if (exact.length) return exact;
    const file = of("file").filter((n) => n.url === testFileUrl(text));
    if (file.length) return file;
  }

  const token = text.startsWith("[") ? text : `[${text}]`;
  const attributes = of("attribute").filter((n) => n.label === token || n.label.startsWith(`${token.slice(0, -1)}:`));
  if (attributes.length) return attributes;

  const flag = nodes.get(flagId(text.replace(/^\[?ff:/i, "").replace(/(:(on|off))?\]?$/i, "")));
  if (flag) return [flag];

  const tickets = of("ticket").filter((n) => n.label.toLowerCase() === lower || n.label.toLowerCase().endsWith(`:${lower}`));
  if (tickets.length) return tickets;

  const path = text.replace(/^\.?\/+/, "");
  const files = of("file").filter((n) => n.label === path || n.label.endsWith(`/${path}`));
  if (files.length) return files;

  const tests = of("test").filter((n) => n.label.toLowerCase() === lower);
  if (tests.length) return tests;

  const member = nodes.get(memberId(text));
  if (member) return [member];

  const folder = nodes.get(folderId(folderPath(text)));
  if (folder && folderPath(text) !== SPECS_FOLDER) return [folder];

  const named = [...of("feature"), ...of("scenario")].filter((n) => n.label.toLowerCase() === lower);
  if (named.length) return named;

  const wanted = plain(text);
  const near = all
    .filter((n) => n.kind !== "version" && wanted && (plain(n.label).includes(wanted) || wanted.includes(plain(n.label))))
    .slice(0, 8);
  throw new ToolError(
    `${quote(text)} names nothing in this spec folder.${
      near.length ? ` Nearest:\n${near.map((n) => `- ${KIND_WORD[n.kind]}: ${n.label}`).join("\n")}` : " search_specs finds specs by their words."
    }`,
  );
}

/** How many rows of one kind `related` lists before it says how many more there are. */
const RELATED_MAX = 40;

export function related(
  model: SpecModel,
  args: { node: string; kinds?: NodeKind[]; depth?: number },
): string {
  const { nodes, around } = model.graph;
  const named = resolveNodes(model, args.node);
  // A test file stands for its tests: what cites them is what is asked for.
  const start: GraphNode[] = [];
  for (const n of named) {
    if (n.kind !== "file") start.push(n);
    else for (const e of around.get(n.id) ?? []) if (e.rel === "in file") start.push(nodes.get(e.from)!);
  }
  const taken = new Set([...named, ...start].map((n) => n.id));
  const wanted = (n: GraphNode) => !args.kinds?.length || args.kinds.includes(n.kind);

  /** id → the lines that say why it is listed. */
  const first = new Map<string, string[]>();
  for (const s of start) {
    for (const e of around.get(s.id) ?? []) {
      const o = otherEnd(e, s.id);
      if (taken.has(o)) continue;
      first.set(o, [...(first.get(o) ?? []), relation(e, o, s)]);
    }
  }
  const second = new Map<string, string[]>();
  if ((args.depth ?? 1) >= 2) {
    for (const mid of first.keys()) {
      const through = nodes.get(mid)!;
      for (const e of around.get(mid) ?? []) {
        const o = otherEnd(e, mid);
        if (taken.has(o) || first.has(o)) continue;
        second.set(o, [...(second.get(o) ?? []), `${relation(e, o, through)}, which is ${first.get(mid)![0]}`]);
      }
    }
  }

  const section = (found: Map<string, string[]>): string[] => {
    const out: string[] = [];
    for (const kind of Object.keys(KIND_HEADING) as NodeKind[]) {
      const rows = [...found.entries()].map(([id, why]) => ({ node: nodes.get(id)!, why })).filter((r) => r.node.kind === kind && wanted(r.node));
      if (rows.length === 0) continue;
      const shown = rows.slice(0, RELATED_MAX).map((r) => `- ${nodeLine(model, r.node)}\n  ${[...new Set(r.why)].slice(0, 3).join("; ")}`);
      out.push(`${KIND_HEADING[kind]} (${rows.length})\n${shown.join("\n")}${rows.length > RELATED_MAX ? `\n… and ${rows.length - RELATED_MAX} more` : ""}`);
    }
    return out;
  };

  const head = named.map((n) => `${KIND_WORD[n.kind]} ${nodeLine(model, n).split("\n")[0]}`).join("; ");
  const one = section(first);
  const out = [`Connected to ${head}:`, ...(one.length ? one : ["Nothing is one edge away."])];
  if ((args.depth ?? 1) >= 2) {
    const two = section(second);
    out.push("Two edges away:", ...(two.length ? two : ["Nothing more."]));
  }
  return truncate(out.join("\n\n"));
}

// ------------------------------------------------------------- find_tests

interface CitedTest {
  name?: string;
  url: string;
  by: ScenarioEntry[];
}

/** Every test the folder's scenarios cite, once each, with who cites it. */
function citedTests(model: SpecModel): CitedTest[] {
  const found = new Map<string, CitedTest>();
  for (const f of model.features) {
    for (const s of f.scenarios) {
      for (const t of s.tests) {
        const id = `${testFileUrl(t.url)}::${t.name ?? t.url}`;
        const at = found.get(id) ?? { ...(t.name ? { name: t.name } : {}), url: t.url, by: [] };
        at.by.push(s);
        found.set(id, at);
      }
    }
  }
  return [...found.values()];
}

const testBlock = (model: SpecModel, t: CitedTest) =>
  `- ${t.name ?? testFilePath(t.url)} — ${t.url}\n${t.by.map((s) => scenarioRef(model, s, "    ")).join("\n")}`;

export function findTests(
  model: SpecModel,
  args: { query?: string; file?: string; feature?: string; scenario?: string; limit?: number },
): string {
  const limit = args.limit ?? 50;
  if (args.scenario !== undefined || args.feature !== undefined) {
    if (!args.feature || !args.scenario) throw new ToolError("Pass feature and scenario together to list one scenario's tests.");
    const group = resolveScenario(resolveFeature(model, args.feature), args.scenario);
    const lines = group.versions.flatMap((s) =>
      s.tests.map((t) => `- ${t.name ?? testFilePath(t.url)} — ${t.url} (cited by @v${s.version})`),
    );
    if (lines.length === 0) return `${scenarioRef(model, latest(group))}\nNo test is linked to this scenario.`;
    return truncate(`${scenarioRef(model, latest(group))}\n${plural(lines.length, "test")}:\n${lines.join("\n")}`);
  }
  const query = args.query?.trim();
  const file = args.file?.trim().replace(/^\.?\/+/, "");
  if (!query && !file) throw new ToolError("Pass query (words of a test's name), file (a test file's path), or feature and scenario.");
  const words = query ? plain(query).split(" ").filter(Boolean) : [];
  const tests = citedTests(model).filter((t) => {
    const path = testFilePath(t.url);
    if (file && !(path === file || path.endsWith(`/${file}`) || testFileUrl(t.url) === testFileUrl(file))) return false;
    const hay = plain(`${t.name ?? ""} ${path}`);
    return words.every((w) => hay.includes(w));
  });
  // A name that holds the query as written comes before one that only holds its words.
  const phrase = query ? plain(query) : "";
  const holds = (t: CitedTest) => (phrase && plain(t.name ?? "").includes(phrase) ? 0 : 1);
  tests.sort((a, b) => holds(a) - holds(b));
  const asked = [query ? quote(query) : "", file ? `in ${file}` : ""].filter(Boolean).join(" ");
  if (tests.length === 0) return `No scenario cites a test matching ${asked}. Only tests a scenario cites are known here: this server reads no code repository.`;
  const shown = tests.slice(0, limit).map((t) => testBlock(model, t));
  return truncate(
    `${plural(tests.length, "test")} matching ${asked}${tests.length > limit ? `, the first ${limit} shown` : ""}:\n${shown.join("\n")}`,
  );
}

// --------------------------------------------------------- find_scenarios

export interface ScenarioFilter {
  status?: ScenarioStatus;
  untested?: boolean;
  folder?: string;
  flag?: string;
  attribute?: string;
  negative?: boolean;
  assigned?: string;
  limit?: number;
}

const SCENARIO_FILTERS = ["status", "untested", "folder", "flag", "attribute", "negative", "assigned"] as const;

export function findScenarios(model: SpecModel, args: ScenarioFilter): string {
  const given = SCENARIO_FILTERS.filter((k) => args[k] !== undefined && args[k] !== "");
  if (given.length === 0) throw new ToolError(`Pass at least one filter: ${SCENARIO_FILTERS.join(", ")}.`);
  const limit = args.limit ?? 200;
  const flag = args.flag?.trim().replace(/^\[?ff:/i, "").replace(/\]$/, "").toLowerCase();
  const [flagName, flagState] = flag ? flag.split(":") : [];
  const attribute = args.attribute?.trim().replace(/^\[|\]$/g, "").toLowerCase();
  const carries = (flags: readonly { name: string; on: boolean }[], attributes: readonly Parameters<typeof formatAttribute>[0][]) => {
    if (flagName && !flags.some((f) => f.name.toLowerCase() === flagName && (!flagState || (flagState === "on") === f.on))) return false;
    if (attribute) {
      const tokens = attributes.map((a) => formatAttribute(a).slice(1, -1).toLowerCase());
      if (!tokens.some((t) => t === attribute || t.startsWith(`${attribute}:`))) return false;
    }
    return true;
  };

  const groups: { feature: FeatureEntry; rows: ScenarioEntry[] }[] = [];
  let total = 0;
  for (const f of model.features) {
    if (!inFolder(f, args.folder)) continue;
    if (args.assigned !== undefined && (f.parsed.assigned ?? "").toLowerCase() !== args.assigned.trim().toLowerCase()) continue;
    const rows = f.scenarios.filter((s) => {
      if (args.status && s.status !== args.status) return false;
      if (args.untested !== undefined && (s.tests.length === 0) !== args.untested) return false;
      if (args.negative !== undefined && s.negative !== args.negative) return false;
      // What gates or tags the feature holds for every scenario in it.
      return carries([...s.flags, ...(f.parsed.flags ?? [])], [...s.attributes, ...(f.parsed.attributes ?? [])]);
    });
    if (rows.length) groups.push({ feature: f, rows });
    total += rows.length;
  }
  const asked = given.map((k) => `${k}: ${String(args[k])}`).join(", ");
  if (total === 0) return `No scenario has ${asked}.`;
  let left = limit;
  const blocks: string[] = [];
  for (const g of groups) {
    if (left <= 0) break;
    const rows = g.rows.slice(0, left);
    left -= rows.length;
    blocks.push(
      `${g.feature.name} — ${featureWhere(model, g.feature)}\n${rows.map((s) => `- ${scenarioTitle(s)}${s.line === null ? "" : ` (line ${s.line})`}`).join("\n")}`,
    );
  }
  return truncate(
    `${plural(total, "scenario")} in ${plural(groups.length, "feature")} with ${asked}${total > limit ? `, the first ${limit} shown` : ""}:\n\n${blocks.join("\n\n")}`,
  );
}

// -------------------------------------------------------- suggest_feature

/** Words too common to say what a text is about. */
const STOP = new Set(
  "the and for with that this from into when then given but not are was were has have had its their there which while will would should can could may must any all each one two per out off over under after before again also than them they you your our his her she him who what where why how does did done been being about onto upon such only more most some same very just".split(
    " ",
  ),
);

/** The words of a text that say what it is about. */
export function telling(text: string): Set<string> {
  return new Set(plain(text).split(" ").filter((w) => w.length >= 3 && !STOP.has(w)));
}

/** How much of two word sets is shared: 1 for the same words, 0 for none. */
function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

/** The share of a text's telling words a feature must match to be called close. */
const CLOSE = 1 / 3;
const SUGGESTIONS = 5;

export function suggestFeature(model: SpecModel, args: { text: string }): string {
  const text = args.text.trim();
  if (!text) throw new ToolError("Pass text: the behaviour you are about to specify.");
  const { nodes, around } = model.graph;
  const asked = telling(text);

  interface Candidate {
    feature: FeatureEntry;
    score: number;
    /** The telling words of the text it matched. */
    words: Set<string>;
    hits: { entry: ScenarioEntry; score: number }[];
    shared: Set<string>;
  }
  const byFeature = new Map<string, Candidate>();
  const at = (f: FeatureEntry): Candidate => {
    let c = byFeature.get(f.fileName);
    if (!c) byFeature.set(f.fileName, (c = { feature: f, score: 0, words: new Set(), hits: [], shared: new Set() }));
    return c;
  };

  const hits = model.index.search(text).slice(0, 40);
  for (const r of hits) {
    const node = nodes.get(r.node as string);
    if (!node?.feature) continue;
    const c = at(node.feature);
    c.score += r.score;
    for (const q of r.queryTerms) if (asked.has(q.toLowerCase())) c.words.add(q.toLowerCase());
    if (node.entry) c.hits.push({ entry: node.entry, score: r.score });
  }
  // A feature whose scenarios share a test, a ticket or a flag with a match
  // is nearer than its words alone say.
  for (const r of hits.slice(0, 10)) {
    const node = nodes.get(r.node as string);
    if (!node?.group) continue;
    for (const e of around.get(scenarioId(node.group)) ?? []) {
      const x = nodes.get(otherEnd(e, scenarioId(node.group)))!;
      if (!["test", "ticket", "flag", "attribute"].includes(x.kind)) continue;
      for (const back of around.get(x.id) ?? []) {
        const other = nodes.get(otherEnd(back, x.id))!;
        if (!other.feature || other.feature === node.feature || !byFeature.has(other.feature.fileName)) continue;
        const c = at(other.feature);
        c.score += r.score * 0.25;
        c.shared.add(`${KIND_WORD[x.kind]} ${x.label} (with ${node.feature!.name})`);
      }
    }
  }

  const close = [...byFeature.values()]
    .map((c) => ({ ...c, cover: asked.size ? c.words.size / asked.size : 0 }))
    .filter((c) => c.cover >= CLOSE)
    .sort((a, b) => b.score * b.cover - a.score * a.cover)
    .slice(0, SUGGESTIONS);

  if (close.length === 0) {
    const folders = [...model.folders.entries()]
      .filter(([path]) => path !== SPECS_FOLDER)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, meta]) => `- ${path}${meta.displayName ? ` — ${meta.displayName}` : ""}`);
    return `No feature here is close to that text. A new feature can go in one of these folders (create_feature):\n${folders.length ? folders.join("\n") : `- ${SPECS_FOLDER}`}`;
  }

  const blocks = close.map((c, i) => {
    const lines = [`${i + 1}. ${featureRef(model, c.feature, "   ").trimStart()}`];
    const seen = new Set<string>();
    for (const h of c.hits.sort((a, b) => b.score - a.score)) {
      if (seen.has(h.entry.name) || seen.size >= 3) continue;
      seen.add(h.entry.name);
      const same = Math.max(overlap(asked, telling(h.entry.name)), overlap(asked, telling(`${h.entry.name} ${h.entry.body}`)));
      const says =
        same >= 0.6 ? "\n     This scenario already says much the same: propose a new version of it rather than a second scenario." : "";
      lines.push(`   - ${scenarioTitle(h.entry)}${h.entry.line === null ? "" : ` (line ${h.entry.line})`}${says}`);
    }
    if (c.shared.size) lines.push(`   shares ${[...c.shared].slice(0, 3).join("; ")}`);
    return lines.join("\n");
  });
  return truncate(`Features this behaviour is closest to, the best first:\n\n${blocks.join("\n\n")}`);
}

// ----------------------------------------------------------- instructions

/** What the server tells the model about itself on connect. */
export function serverInstructions(opts: { folder: string | null; readOnly: boolean }): string {
  return [
    `The specifications of ${opts.folder ?? "a SpecDriven spec folder"}: features made of versioned scenarios, read from the folder's feature files as they stand at each call.`,
    "search_specs finds scenarios by their words and by what they share with the matches; related lists everything connected to a scenario, a test, a ticket, a flag or an attribute; list_features is the folder tree; get_feature and get_scenario read one; find_tests and find_scenarios answer without a search text; suggest_feature says where new behaviour belongs.",
    opts.readOnly
      ? "This folder is read-only: propose_scenario, create_feature and link_test are refused."
      : `propose_scenario, create_feature and link_test write feature files in the app's form; validate_spec checks a file written by hand. Read the resource ${CONVENTIONS_URI} before writing: it holds the folder's grammar and conventions.`,
    "Cite a scenario by the specdriven:// link its answer gives. Everything written is [proposed]: publishing is a person's act in the app, and so is marking a scenario [implemented] once they have tested it. No tool does either, and none deletes, moves or renames.",
  ].join(" ");
}
