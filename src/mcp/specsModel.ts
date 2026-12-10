// What the specs MCP server knows about a spec folder
// (specs/agents/mcp-server-for-specs.feature.md): the feature files as the
// app's own parser reads them, each scenario with its place in its file, and
// the one graph over them — "The spec folder is read as one graph". Every
// edge is a fact a file states: a folder holds a feature, a scenario cites a
// test, a ticket tracks it, a flag gates it. Nothing here reads a disk or
// speaks MCP: a snapshot of the folder's text goes in (src/mcp/specsStore.ts
// takes it), and the tools (src/mcp/specsTools.ts) answer from what comes out.

import MiniSearch from "minisearch";
import {
  formatAttribute,
  parseFeature,
  parseTestRef,
  scenarioHeadings,
  scenarioNumbers,
  slugify,
  titleFromFileName,
  type ExternalLink,
  type Feature,
  type FeatureFlag,
  type Scenario,
  type ScenarioStatus,
  type SpecAttribute,
  type TestRef,
} from "../server/parser";
import { SEARCH_FIELDS, SEARCH_OPTIONS } from "../server/searchText";
import { SPECS_FOLDER } from "../server/walk";

/** One feature file as it stands on disk. */
export interface SpecFile {
  /** Path in the spec folder: `specs/billing/collect-premium.feature.md`. */
  fileName: string;
  text: string;
}

/** What a folder's own files say about it (specs/ui/folders.feature.md). */
export interface FolderMeta {
  /** The first line of its display-name file, when it has one. */
  displayName?: string;
  /** Its subfolders' names in the order the sidebar shows them. */
  folderOrder: string[];
  /** Its feature files' names in the order the sidebar shows them. */
  featureOrder: string[];
}

/** A spec folder's text at one moment. */
export interface SpecSnapshot {
  /** The folder's own name: what a `specdriven://` link names first. */
  name: string;
  files: SpecFile[];
  /** Every folder of the spec tree by its path, `specs` itself included. */
  folders: Map<string, FolderMeta>;
}

/** One version of a scenario, as its heading and body stand in the file. */
export interface ScenarioEntry {
  feature: FeatureEntry;
  name: string;
  version: number;
  status: ScenarioStatus;
  body: string;
  tests: TestRef[];
  link?: ExternalLink;
  flags: FeatureFlag[];
  attributes: SpecAttribute[];
  negative: boolean;
  /** `S<n>`, its position among the scenarios the file holds; null for a draft. */
  number: number | null;
  /** The line of its heading in the file, 1-based; null when it cannot be told. */
  line: number | null;
}

/** A scenario: every version one name has in one feature, oldest first. */
export interface ScenarioGroup {
  feature: FeatureEntry;
  name: string;
  versions: ScenarioEntry[];
}

export interface FeatureEntry {
  fileName: string;
  /** The folder it is in: `specs/billing`. */
  folder: string;
  name: string;
  text: string;
  parsed: Feature;
  /** Every version of every scenario, in file order. */
  scenarios: ScenarioEntry[];
  /** The scenarios by name, in the order their first version appears. */
  groups: ScenarioGroup[];
}

export type NodeKind =
  | "folder"
  | "feature"
  | "scenario"
  | "version"
  | "test"
  | "file"
  | "ticket"
  | "flag"
  | "attribute"
  | "member";

export const NODE_KINDS: readonly NodeKind[] = [
  "folder",
  "feature",
  "scenario",
  "version",
  "test",
  "file",
  "ticket",
  "flag",
  "attribute",
  "member",
];

/** What an edge says of its `from` about its `to`. */
export type EdgeRel =
  | "contains"
  | "version of"
  | "tested by"
  | "in file"
  | "tracked by"
  | "gated by"
  | "tagged"
  | "assigned to"
  | "links to";

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  feature?: FeatureEntry;
  group?: ScenarioGroup;
  entry?: ScenarioEntry;
  /** A test's, a test file's or a ticket's url. */
  url?: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  rel: EdgeRel;
}

export interface SpecGraph {
  nodes: Map<string, GraphNode>;
  edges: GraphEdge[];
  /** Each node's edges, either way round. */
  around: Map<string, GraphEdge[]>;
}

interface SearchDoc {
  id: string;
  name: string;
  text: string;
  attrs?: string;
  /** The graph node the document stands for. */
  node: string;
}

export interface SpecModel {
  /** The folder's name, as links carry it. */
  name: string;
  features: FeatureEntry[];
  byFile: Map<string, FeatureEntry>;
  folders: Map<string, FolderMeta>;
  graph: SpecGraph;
  /** Features and every scenario version, indexed as the app's own search indexes them. */
  index: MiniSearch<SearchDoc>;
}

// ---------------------------------------------------------------- features

const key = (name: string, version: number) => `${name}@v${version}`;

function readFeature(file: SpecFile): FeatureEntry {
  const parsed = parseFeature(file.text);
  // A heading's line, by name and version: twice the same heading takes the
  // lines in the order written.
  const lines = new Map<string, number[]>();
  for (const h of scenarioHeadings(file.text)) {
    const k = key(h.name, h.version);
    lines.set(k, [...(lines.get(k) ?? []), h.line]);
  }
  const numbers = scenarioNumbers(parsed.scenarios);
  const entry: FeatureEntry = {
    fileName: file.fileName,
    folder: file.fileName.slice(0, file.fileName.lastIndexOf("/")),
    name: parsed.name || titleFromFileName(file.fileName),
    text: file.text,
    parsed,
    scenarios: [],
    groups: [],
  };
  const groups = new Map<string, ScenarioGroup>();
  parsed.scenarios.forEach((s: Scenario, i) => {
    const scenario: ScenarioEntry = {
      feature: entry,
      name: s.name,
      version: s.version,
      status: s.status,
      body: s.body,
      tests: s.tests.map(parseTestRef),
      ...(s.link ? { link: s.link } : {}),
      flags: s.flags ?? [],
      attributes: s.attributes ?? [],
      negative: s.negative === true,
      number: numbers[i] ?? null,
      line: lines.get(key(s.name, s.version))?.shift() ?? null,
    };
    entry.scenarios.push(scenario);
    let group = groups.get(s.name);
    if (!group) {
      group = { feature: entry, name: s.name, versions: [] };
      groups.set(s.name, group);
      entry.groups.push(group);
    }
    group.versions.push(scenario);
  });
  for (const g of entry.groups) g.versions.sort((a, b) => a.version - b.version);
  return entry;
}

/** The newest version of a scenario. */
export function latest(group: ScenarioGroup): ScenarioEntry {
  return group.versions[group.versions.length - 1]!;
}

// ------------------------------------------------------------------- links

/** A feature's path as links and urls carry it: `billing/collect-premium`. */
export function featureRoute(fileName: string): string {
  const stem = fileName.replace(/\.feature\.md$/, "");
  return stem.startsWith(`${SPECS_FOLDER}/`) ? stem.slice(SPECS_FOLDER.length + 1) : stem;
}

/** The feature's `specdriven://` link (specs/app/spec-folders.feature.md). */
export function featureLink(model: Pick<SpecModel, "name">, feature: FeatureEntry): string {
  const route = featureRoute(feature.fileName).split("/").map(encodeURIComponent).join("/");
  return `specdriven://${encodeURIComponent(model.name)}/features/${route}`;
}

/** One version's own link (specs/ui/navigation.feature.md). */
export function scenarioLink(model: Pick<SpecModel, "name">, s: Pick<ScenarioEntry, "feature" | "name" | "version">): string {
  return `${featureLink(model, s.feature)}/scenarios/${slugify(s.name)}/v${s.version}`;
}

/** What a link, a url or a path says it names. */
export interface FeatureRef {
  /** The feature's route: `billing/collect-premium`. */
  route: string;
  /** The scenario's slug, when the reference goes on to one. */
  scenario?: string;
  version?: number;
}

/** A link, a url or an app path up to its `features/`, with or without the folder's name. */
const LINK_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/(?:[^/]+\/)*?|\/(?:[^/]+\/)?)?features\/(.+)$/i;

/** The same, wherever it stands in a text. */
const LINK_IN_TEXT_RE =
  /(?:[a-z][a-z0-9+.-]*:\/\/(?:[^\s)\]>"'`/]+\/)*?|(?<![\w.:/-])\/(?:[^\s)\]>"'`/]+\/)?)features\/[^\s)\]>"'`]+/gi;

/**
 * Read a reference to a feature: its `specdriven://` link with or without
 * the folder's name, its url in the app, an app path (`/features/…`), or its
 * file's path with or without `specs/` and `.feature.md`.
 */
export function parseFeatureRef(ref: string): FeatureRef {
  let rest = ref.trim().replace(/[?#].*$/, "");
  const linked = rest.match(LINK_RE);
  if (linked) rest = linked[1]!;
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // not url-encoded: as written
  }
  rest = rest.replace(/^\/+|\/+$/g, "");
  let scenario: string | undefined;
  let version: number | undefined;
  const at = rest.match(/^(.*?)\/scenarios\/([^/]+)(?:\/v([1-9]\d*))?$/);
  if (at) {
    rest = at[1]!;
    scenario = at[2]!;
    if (at[3]) version = Number(at[3]);
  }
  rest = rest.replace(/\.feature(\.md)?$/, "");
  if (rest === SPECS_FOLDER) rest = "";
  else if (rest.startsWith(`${SPECS_FOLDER}/`)) rest = rest.slice(SPECS_FOLDER.length + 1);
  return { route: rest, ...(scenario ? { scenario } : {}), ...(version ? { version } : {}) };
}

/** The feature a route names, if the folder holds it. */
export function featureAt(model: Pick<SpecModel, "byFile">, route: string): FeatureEntry | undefined {
  return route ? model.byFile.get(`${SPECS_FOLDER}/${route}.feature.md`) : undefined;
}

// ------------------------------------------------------------------- graph

const fileId = (fileUrl: string) => `file:${fileUrl}`;

/** A test url without its line: the file the test is in. */
export function testFileUrl(url: string): string {
  return url.replace(/#.*$/, "");
}

/** A test file's path in its repository, as a GitHub blob url carries it. */
export function testFilePath(url: string): string {
  const m = testFileUrl(url).match(/\/blob\/[^/]+\/(.+)$/);
  return m ? decodeURI(m[1]!) : testFileUrl(url);
}

/** One test however many scenarios cite it, whatever line each wrote. */
function testId(ref: TestRef): string {
  const file = testFileUrl(ref.url);
  return ref.name ? `test:${file}::${ref.name}` : `test:${ref.url}`;
}

const ticketId = (link: ExternalLink) => `ticket:${link.program.toLowerCase()}:${link.ticket.toLowerCase()}`;
export const flagId = (name: string) => `flag:${name.toLowerCase()}`;
const attributeId = (a: SpecAttribute) => `attribute:${formatAttribute(a)}`;
export const memberId = (name: string) => `member:${name.toLowerCase()}`;
export const folderId = (path: string) => `folder:${path}`;
export const featureId = (f: Pick<FeatureEntry, "fileName">) => `feature:${f.fileName}`;
export const scenarioId = (g: Pick<ScenarioGroup, "feature" | "name">) => `scenario:${g.feature.fileName}#${g.name}`;
const versionId = (s: Pick<ScenarioEntry, "feature" | "name" | "version">) =>
  `version:${s.feature.fileName}#${s.name}@v${s.version}`;

/** `S3: Retry schedule @v1 [proposed]`, as the file's heading reads without its `##`. */
export function scenarioTitle(s: ScenarioEntry): string {
  return `${s.number === null ? "" : `S${s.number}: `}${s.name} @v${s.version} [${s.status}]`;
}

/**
 * The features and scenarios a text points at: a `specdriven://` link, an
 * app url or path (`/features/billing/quotes`), or a feature file's path
 * (`billing/quotes.feature.md`) — the way these specs cite one another.
 */
export function referencesIn(text: string, model: Pick<SpecModel, "byFile">): FeatureRef[] {
  const found: FeatureRef[] = [];
  const add = (ref: FeatureRef) => {
    if (featureAt(model, ref.route)) found.push(ref);
  };
  for (const m of text.matchAll(LINK_IN_TEXT_RE)) add(parseFeatureRef(m[0]!.replace(/[.,;:]+$/, "")));
  for (const m of text.matchAll(/[A-Za-z0-9._\-/]+\.feature\.md/g)) {
    // The longest tail of the path that names a feature here: a GitHub url
    // to the file carries the repository in front of it.
    const segments = m[0]!.replace(/\.feature\.md$/, "").split("/").filter(Boolean);
    for (let i = 0; i < segments.length; i++) {
      const ref = parseFeatureRef(segments.slice(i).join("/"));
      if (featureAt(model, ref.route)) {
        found.push(ref);
        break;
      }
    }
  }
  return found;
}

function buildGraph(model: Pick<SpecModel, "features" | "folders" | "byFile">): SpecGraph {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const node = (n: GraphNode): string => {
    if (!nodes.has(n.id)) nodes.set(n.id, n);
    return n.id;
  };
  const edge = (from: string, to: string, rel: EdgeRel) => {
    if (from === to) return;
    const id = `${from}\u0000${rel}\u0000${to}`;
    if (seen.has(id)) return;
    seen.add(id);
    edges.push({ from, to, rel });
  };

  for (const [path, meta] of model.folders) {
    node({ id: folderId(path), kind: "folder", label: meta.displayName ? `${path} (${meta.displayName})` : path });
  }
  for (const path of model.folders.keys()) {
    const parent = path.slice(0, path.lastIndexOf("/"));
    if (path !== SPECS_FOLDER && model.folders.has(parent)) edge(folderId(parent), folderId(path), "contains");
  }

  const carried = (
    from: string,
    what: { link?: ExternalLink; links?: ExternalLink[]; flags?: FeatureFlag[]; attributes?: SpecAttribute[] },
  ) => {
    for (const link of [...(what.links ?? []), ...(what.link ? [what.link] : [])]) {
      edge(from, node({ id: ticketId(link), kind: "ticket", label: `${link.program}:${link.ticket}`, url: link.url }), "tracked by");
    }
    for (const flag of what.flags ?? []) edge(from, node({ id: flagId(flag.name), kind: "flag", label: flag.name }), "gated by");
    for (const a of what.attributes ?? []) {
      edge(from, node({ id: attributeId(a), kind: "attribute", label: formatAttribute(a) }), "tagged");
    }
  };

  for (const f of model.features) {
    const fid = node({ id: featureId(f), kind: "feature", label: f.name, feature: f });
    if (model.folders.has(f.folder)) edge(folderId(f.folder), fid, "contains");
    carried(fid, f.parsed);
    if (f.parsed.assigned) {
      edge(fid, node({ id: memberId(f.parsed.assigned), kind: "member", label: f.parsed.assigned }), "assigned to");
    }
    for (const g of f.groups) {
      const sid = node({ id: scenarioId(g), kind: "scenario", label: g.name, feature: f, group: g });
      edge(fid, sid, "contains");
      for (const s of g.versions) {
        const vid = node({ id: versionId(s), kind: "version", label: scenarioTitle(s), feature: f, group: g, entry: s });
        edge(vid, sid, "version of");
        carried(sid, s);
        for (const t of s.tests) {
          const file = testFileUrl(t.url);
          const tid = node({ id: testId(t), kind: "test", label: t.name ?? testFilePath(t.url), url: t.url });
          edge(sid, tid, "tested by");
          edge(tid, node({ id: fileId(file), kind: "file", label: testFilePath(t.url), url: file }), "in file");
        }
      }
    }
  }

  // What one spec's text says of another.
  const pointsAt = (from: string, text: string) => {
    for (const ref of referencesIn(text, model)) {
      const target = featureAt(model, ref.route)!;
      const group = ref.scenario ? target.groups.find((g) => slugify(g.name) === ref.scenario) : undefined;
      edge(from, group ? scenarioId(group) : featureId(target), "links to");
    }
  };
  for (const f of model.features) {
    pointsAt(featureId(f), f.parsed.description);
    for (const s of f.scenarios) pointsAt(scenarioId(s), s.body);
  }

  const around = new Map<string, GraphEdge[]>();
  for (const id of nodes.keys()) around.set(id, []);
  for (const e of edges) {
    around.get(e.from)!.push(e);
    around.get(e.to)!.push(e);
  }
  return { nodes, edges, around };
}

/** The node at the other end of an edge. */
export function otherEnd(edge: GraphEdge, id: string): string {
  return edge.from === id ? edge.to : edge.from;
}

// ------------------------------------------------------------------- model

function buildIndex(model: Pick<SpecModel, "features">): MiniSearch<SearchDoc> {
  const attrs = (list: readonly SpecAttribute[] | undefined) =>
    list?.length ? { attrs: list.map(formatAttribute).join(" ") } : {};
  const docs: SearchDoc[] = [];
  for (const f of model.features) {
    docs.push({ id: featureId(f), node: featureId(f), name: f.name, text: f.parsed.description, ...attrs(f.parsed.attributes) });
    // Every version is a document of its own, as in the app's search.
    for (const s of f.scenarios) {
      docs.push({ id: versionId(s), node: versionId(s), name: s.name, text: s.body, ...attrs(s.attributes) });
    }
  }
  const index = new MiniSearch<SearchDoc>({
    fields: [...SEARCH_FIELDS],
    storeFields: ["node", "text", "attrs"],
    searchOptions: SEARCH_OPTIONS,
  });
  // Twice the same heading in one file is one document: the first wins.
  const ids = new Set<string>();
  index.addAll(docs.filter((d) => !ids.has(d.id) && ids.add(d.id)));
  return index;
}

/** Everything the tools answer from, built from one snapshot of the folder. */
export function buildModel(snapshot: SpecSnapshot): SpecModel {
  const features = snapshot.files.map(readFeature);
  const byFile = new Map(features.map((f) => [f.fileName, f]));
  const base = { name: snapshot.name, features, byFile, folders: snapshot.folders };
  return { ...base, graph: buildGraph(base), index: buildIndex(base) };
}

// ------------------------------------------------------------------- order

/** Names in the order a file lists them, the ones it leaves out after, by `label`. */
function ordered<T>(items: T[], order: string[], name: (item: T) => string, label: (item: T) => string): T[] {
  const at = (item: T) => {
    const i = order.indexOf(name(item));
    return i === -1 ? order.length : i;
  };
  return [...items].sort((a, b) => at(a) - at(b) || label(a).localeCompare(label(b)));
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A folder's subfolders in the order the sidebar shows them. */
export function subfolders(model: SpecModel, folder: string): string[] {
  const children = [...model.folders.keys()].filter((p) => p !== folder && p.slice(0, p.lastIndexOf("/")) === folder);
  return ordered(children, model.folders.get(folder)?.folderOrder ?? [], baseName, baseName);
}

/** A folder's features in the order the sidebar shows them. */
export function featuresIn(model: SpecModel, folder: string): FeatureEntry[] {
  return ordered(
    model.features.filter((f) => f.folder === folder),
    model.folders.get(folder)?.featureOrder ?? [],
    (f) => baseName(f.fileName),
    (f) => f.name,
  );
}

/** A folder argument as a path in the tree: `billing` and `specs/billing` are one. */
export function folderPath(folder: string): string {
  const path = folder.trim().replace(/^\/+|\/+$/g, "");
  if (path === "" || path === SPECS_FOLDER) return SPECS_FOLDER;
  return path.startsWith(`${SPECS_FOLDER}/`) ? path : `${SPECS_FOLDER}/${path}`;
}
