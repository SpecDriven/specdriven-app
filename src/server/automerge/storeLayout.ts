// Chunked Automerge storage inside the data repo, synced by git alongside the
// markdown projections. One directory per document under
// `.specdriven/automerge/`, in a tree that mirrors the data repo's own
// top-level folders (specs/datastore/automerge-store.feature.md "Storage
// layout"):
//
//   specs/<path>.feature.md/          the `.feature.md` documents
//   roadmap/<name>.md/                the special folders' plain markdown
//   tasks/<name>.md/                  pages (specs/app/roadmap.feature.md,
//   notebook/<name>.md/               tasks.feature.md, engineering-notebook)
//   <folder>/<path>/                  a plugin's per-file documents (the
//                                     Event Models' under event-models/)
//   test-management/project/          the test management module's one doc
//
// and inside each of those directories:
//
//   docid                  stable document identity, shared via git
//   snapshot-<hash>.bin    full document (Automerge.save)
//   changes-<hash>.bin     incremental changes (Automerge.saveSince)
//
// Chunk files are content-addressed and write-once, so concurrent peers never
// collide on a path and a git merge of two peers' pushes is a plain file-set
// union. Loading merges every readable chunk. Chunks from a foreign document
// lineage (possible after a concurrent rename recreates a directory) merge
// too: Automerge resolves each conflicting key to the same winner on every
// peer, so all peers still converge, and the markdown drift pass repairs any
// content the losing lineage held. Corrupt files are skipped, never fatal.
//
// This file is the layout itself and nothing else: where a document lives,
// what its chunk files are called, the shapes a load returns, and how fresh
// documents are minted. It reads and writes nothing, so everything may import
// it — the store's programs (src/server/persistence/DocStore.ts) and their
// Promise forms (store.ts, which re-exports all of this).


import * as A from "@automerge/automerge";
import { createHash, randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import {
  effectiveBody,
  PAGE_SCHEMA_VERSION,
  SCHEMA_VERSION,
  snapshotOf,
  TESTING_SCHEMA_VERSION,
  type FeatureDoc,
  type PageDoc,
  type SpecEntry,
  type SpecType,
  type TestingDoc,
} from "./schema";
import { version as appVersion } from "../../../package.json";
import {
  attributesKey,
  featureFlagsKey,
  linkKey,
  linksKey,
  parseExternalLinkLine,
  parseFeature,
  plainAttributes,
  plainFeatureFlags,
  sameLinkProgram,
  sameTicket,
  serializeFeature,
  type ExternalLink,
  type Feature,
  type Scenario,
} from "../parser";
import { assignLinks, plainLink } from "./links";

/** Change files tolerated before the next save folds them into a snapshot. */
export const COMPACT_AT = 12;

/**
 * Fired after a document gains chunks on disk (created, saved, or absorbed
 * from a pull). The optional network sync bridge (netsync.ts) listens so a
 * local edit reaches websocket peers without polling.
 */
export type DocSavedListener = (dataDir: string, fileName: string) => void;

export interface LoadedDoc<T = FeatureDoc> {
  doc: A.Doc<T>;
  /** Heads as loaded — pass back on save so it writes only the delta. */
  heads: A.Heads;
  docId: string;
  /** Chunk files that could not be applied (foreign lineage or corrupt). */
  skippedChunks: string[];
}

/**
 * An entry as any schema version may have left it: v1 carried
 * `published`/`proposed` booleans instead of `status`, nothing before v3
 * carried `type`, and up to v3 the ticket and the qTest test case had a key
 * each.
 */
type LegacySpecEntry = Omit<SpecEntry, "type"> & {
  type?: SpecType;
  published?: boolean;
  proposed?: boolean;
  link?: ExternalLink;
  qtest?: ExternalLink;
};

/** A document as any schema version may have left it on disk. */
type LegacyFeatureDoc = Omit<FeatureDoc, "specs"> & {
  specs?: LegacySpecEntry[];
  /** The v1/v2 list, renamed to `specs` in v3. */
  scenarios?: LegacySpecEntry[];
  /** The tickets up to v3 — at first the one `link` — and beside them qTest's. */
  links?: ExternalLink[];
  link?: ExternalLink;
  qtest?: ExternalLink;
  qtestModule?: { id: string; parentUrl: string };
};

function legacyStatus(entry: LegacySpecEntry): SpecEntry["status"] {
  if (entry.status !== undefined) return entry.status;
  return entry.published ? "published" : entry.proposed ? "proposed" : "draft";
}

/** Whether a feature or an entry still has a link under a key of its own. */
function hasLegacyLinks(holder: { links?: ExternalLink[]; link?: ExternalLink; qtest?: ExternalLink }): boolean {
  return holder.links !== undefined || holder.link !== undefined || holder.qtest !== undefined;
}

/**
 * Move the links under keys of their own into the one list, in the order the
 * file has them: the tickets, then the test case. A list already there means
 * a peer still on the old format wrote the old key after the conversion; its
 * link then takes the place of the one it stands for — the test case and a
 * scenario's ticket their tool's, a feature's tickets themselves.
 */
function foldLegacyLinks(
  holder: { externalLinks?: ExternalLink[]; links?: ExternalLink[]; link?: ExternalLink; qtest?: ExternalLink },
  sameTicketAs: (a: ExternalLink, b: ExternalLink) => boolean,
): void {
  if (!holder.externalLinks) holder.externalLinks = [];
  const list = holder.externalLinks;
  const fold = (legacy: ExternalLink, stands: (a: ExternalLink, b: ExternalLink) => boolean) => {
    const link = plainLink(legacy);
    const at = [...list].findIndex((l) => stands(l, link));
    if (at === -1) list.push(link);
    else if (linkKey(list[at]) !== linkKey(link)) list[at] = link;
  };
  for (const ticket of holder.links ? [...holder.links] : holder.link ? [holder.link] : []) fold(ticket, sameTicketAs);
  if (holder.qtest) fold(holder.qtest, sameTool);
  if (holder.links !== undefined) delete holder.links;
  if (holder.link !== undefined) delete holder.link;
  if (holder.qtest !== undefined) delete holder.qtest;
}

const sameTool = (a: ExternalLink, b: ExternalLink) => sameLinkProgram(a.program, b.program);

/** Whether a text opens with a link line, which the format-5 rule may read as a link. */
function opensWithLink(text: string): boolean {
  const first = text.split("\n").find((line) => line.trim() !== "");
  return first !== undefined && parseExternalLinkLine(first) !== null;
}

/**
 * Read an entry's text by the format-5 rule: a scenario took one ticket and
 * one qTest link until then, so a link line of a further tool stayed at the
 * top of its text. It becomes a link, in the recorded published text too, and
 * so do the metadata lines it had kept below it.
 */
function liftScenarioLinks(d: LegacyFeatureDoc, i: number): void {
  const entry = d.specs![i]!;
  const held = effectiveBody(entry as SpecEntry);
  if (!opensWithLink(held)) return;
  const flags = plainFeatureFlags(entry.flags);
  const attributes = plainAttributes(entry.attributes);
  const scenario: Scenario = {
    name: "scenario",
    version: 1,
    status: "proposed",
    body: held,
    tests: [],
    links: [...entry.externalLinks!].map(plainLink),
    ...(flags ? { flags } : {}),
    ...(attributes ? { attributes } : {}),
    ...(entry.negative ? { negative: true as const } : {}),
    ...(entry.createdBy ? { createdBy: entry.createdBy } : {}),
    ...(entry.updatedBy ? { updatedBy: entry.updatedBy } : {}),
  };
  const read = parseFeature(serializeFeature({ name: "feature", description: "", scenarios: [scenario] })).scenarios;
  const next = read[0];
  if (read.length !== 1 || !next || next.tests.length > 0) return;
  if (linksKey(next.links) === linksKey(scenario.links)) return;
  assignLinks(entry, next.links);
  if (next.flags && featureFlagsKey(next.flags) !== featureFlagsKey(flags)) entry.flags = next.flags;
  if (next.attributes && attributesKey(next.attributes) !== attributesKey(attributes)) entry.attributes = next.attributes;
  if (next.negative && !entry.negative) entry.negative = true;
  if (next.createdBy && !entry.createdBy) entry.createdBy = next.createdBy;
  if (next.updatedBy && !entry.updatedBy) entry.updatedBy = next.updatedBy;
  A.updateText(d, ["specs", i, "body"], next.body);
  if (snapshotOf(entry) !== undefined) entry.publishedBody = new A.ImmutableString(next.body);
}

/** The same for a feature's description, which kept a second qTest line. */
function liftFeatureLinks(d: LegacyFeatureDoc): void {
  if (!opensWithLink(d.description)) return;
  const flags = plainFeatureFlags(d.flags);
  const attributes = plainAttributes(d.attributes);
  const feature: Feature = {
    name: "feature",
    description: d.description,
    scenarios: [],
    links: [...d.externalLinks!].map(plainLink),
    ...(flags ? { flags } : {}),
    ...(attributes ? { attributes } : {}),
    ...(d.confluence ? { confluence: plainLink(d.confluence) } : {}),
    ...(d.assigned ? { assigned: d.assigned } : {}),
    ...(d.createdBy ? { createdBy: d.createdBy } : {}),
    ...(d.updatedBy ? { updatedBy: d.updatedBy } : {}),
  };
  const next = parseFeature(serializeFeature(feature));
  if (linksKey(next.links) === linksKey(feature.links)) return;
  assignLinks(d, next.links);
  if (next.flags && featureFlagsKey(next.flags) !== featureFlagsKey(flags)) d.flags = next.flags;
  if (next.attributes && attributesKey(next.attributes) !== attributesKey(attributes)) d.attributes = next.attributes;
  if (next.confluence && !d.confluence) d.confluence = next.confluence;
  if (next.assigned && !d.assigned) d.assigned = next.assigned;
  if (next.createdBy && !d.createdBy) d.createdBy = next.createdBy;
  if (next.updatedBy && !d.updatedBy) d.updatedBy = next.updatedBy;
  A.updateText(d, ["description"], next.description);
}

/**
 * The actor a conversion is made as: told by what is converted — the
 * document's heads — and by which release converts it, so two peers of one
 * release opening the same document mint the very same change. Their copies
 * then stay one history, and what either edits next is kept when they meet;
 * under actors of their own each would have a list of links to itself, and a
 * merge keeps only one of the two.
 */
function conversionActor(doc: A.Doc<unknown>): string {
  const heads = [...A.getHeads(doc)].sort().join("\n");
  return createHash("sha256").update(`${appVersion}\n${SCHEMA_VERSION}\n${heads}`).digest("hex").slice(0, 32);
}

/**
 * Bring a document loaded from disk up to SCHEMA_VERSION: fold a v1 entry's
 * `published`/`proposed` booleans into `status` (v2), move the `scenarios`
 * list to `specs` and stamp each entry `type: "Scenario"` (v3), and put every
 * link into the one `externalLinks` list and qTest's record under
 * `pluginRecords` (v4) — the one place that still reads the qTest keys. v5
 * changes no key: it only says the document may hold `implemented` specs.
 * Applied on load; the heads returned by loadFeatureDoc are the pre-migration
 * heads, so the migration ops ride whatever delta the caller saves next — a
 * load that never saves just migrates again next time.
 *
 * The v3 list move copies entries (ids kept) into a new list, so two peers
 * migrating the same document from different heads produce two `specs` lists
 * and Automerge picks the same winner on every peer — the foreign-lineage
 * case described at the top of this file, repaired by the markdown drift
 * pass. The v4 link lists are the same case.
 *
 * An old key can come back into a converted document, from a peer that wrote
 * it before updating the app; it is folded in the same way.
 */
export function migrated(doc: A.Doc<FeatureDoc>): A.Doc<FeatureDoc> {
  const legacy = doc as unknown as A.Doc<LegacyFeatureDoc>;
  const entries = [...(legacy.specs ?? []), ...(legacy.scenarios ?? [])];
  const stale =
    doc.schemaVersion < SCHEMA_VERSION ||
    legacy.scenarios !== undefined ||
    legacy.specs === undefined ||
    legacy.qtestModule !== undefined ||
    hasLegacyLinks(legacy) ||
    entries.some((s) => s.status === undefined || s.type === undefined || hasLegacyLinks(s));
  if (!stale) return doc;
  const converting = A.clone(doc, { actor: conversionActor(doc) });
  const converted = A.change(converting, { time: 0 }, (raw) => {
    const d = raw as unknown as LegacyFeatureDoc;
    if (d.schemaVersion < SCHEMA_VERSION) d.schemaVersion = SCHEMA_VERSION;
    if (d.specs === undefined) d.specs = [];
    if (d.scenarios !== undefined) {
      for (const entry of d.scenarios) {
        d.specs.push({
          id: entry.id,
          type: entry.type ?? "Scenario",
          name: entry.name,
          version: entry.version,
          status: legacyStatus(entry),
          body: entry.body,
          tests: [...entry.tests],
          externalLinks: [],
        });
      }
      delete d.scenarios;
    }
    foldLegacyLinks(d, sameTicket);
    if (!d.pluginRecords) d.pluginRecords = {};
    if (d.qtestModule !== undefined) {
      const { id, parentUrl } = d.qtestModule;
      if (typeof parentUrl === "string") d.pluginRecords.qtest = { id: String(id), parentUrl };
      delete d.qtestModule;
    }
    liftFeatureLinks(d);
    d.specs.forEach((entry, i) => {
      if (entry.status === undefined) {
        entry.status = legacyStatus(entry);
        delete entry.published;
        delete entry.proposed;
      }
      if (entry.type === undefined) entry.type = "Scenario";
      foldLegacyLinks(entry, sameTool);
      liftScenarioLinks(d, i);
    });
  });
  // Whatever is edited next is this peer's own: a clone takes a fresh actor.
  return A.clone(converted);
}

/**
 * The kinds of document the store holds: `features` for the `.feature.md`
 * documents, `docs` for the plain markdown pages of the special folders —
 * the roadmap's (specs/app/roadmap.feature.md), the tasks'
 * (specs/app/tasks.feature.md) and the notebook's — and a plugin's per-file
 * documents (the file-doc functions below, src/plugins/sdk/host.ts), and
 * `testing` for the test management module's one document
 * (specs/app/tests.feature.md), which has no markdown side at all — the
 * chunks are the only copy. The kind says which schema a document follows;
 * where it lives on disk follows from its file name alone (docDirRel and
 * friends below).
 */
export type DocKind = "features" | "docs" | "testing";

/** The store's root, relative to the data repo. */
export const AUTOMERGE_ROOT = ".specdriven/automerge";

/**
 * A document's directory is its source file's repo-relative path with the
 * first folder mapped through this table, so the store mirrors the data
 * repo's own top level: `specs/`, `roadmap/`, `tasks/` and `notebook/` keep
 * their names and `models/` reads as `event-models/` — the Event Models
 * plugin's folder, renamed because `models/` was an old per-kind root below
 * (LEGACY_KIND_ROOTS). A source folder the table does not know keeps its
 * name too (a hand-made page folder, or a plugin's).
 */
const DOC_FOLDERS: Record<string, string> = {
  specs: "specs",
  roadmap: "roadmap",
  tasks: "tasks",
  notebook: "notebook",
  models: "event-models",
};

/**
 * The old, per-kind roots (`features/`, `docs/`, ...) that migrate.ts lifts.
 * `models` held the Event Model documents, which a plugin keeps now.
 */
export const LEGACY_KIND_ROOTS = ["features", "docs", "models", "testing"] as const;
export type LegacyKindRoot = (typeof LEGACY_KIND_ROOTS)[number];

/** The store's folder for a source folder of the data repo. */
export function storeFolderFor(sourceFolder: string): string {
  return DOC_FOLDERS[sourceFolder] ?? sourceFolder;
}

/** A repo-relative file name split at its first `/`; no folder for a bare name. */
function splitFolder(fileName: string): { folder: string; rest: string } {
  const i = fileName.indexOf("/");
  return i < 0 ? { folder: "", rest: fileName } : { folder: fileName.slice(0, i), rest: fileName.slice(i + 1) };
}

/** The test management module's single document, under `test-management/`. */
export const TESTING_DOC_NAME = "project";
const TESTING_FOLDER = "test-management";

function dirRel(fileName: string): string {
  const { folder, rest } = splitFolder(fileName);
  return folder ? `${AUTOMERGE_ROOT}/${storeFolderFor(folder)}/${rest}` : `${AUTOMERGE_ROOT}/${rest}`;
}

/** Repo-relative path of the testing document's directory, for git pathspecs. */
export function testingDocDirRel(): string {
  return `${AUTOMERGE_ROOT}/${TESTING_FOLDER}/${TESTING_DOC_NAME}`;
}

/** Repo-relative path of a feature's doc directory, for git pathspecs. */
export function docDirRel(fileName: string): string {
  return dirRel(fileName);
}

/** Repo-relative path of a page's doc directory, for git pathspecs. */
export function pageDocDirRel(fileName: string): string {
  return dirRel(fileName);
}

/** Repo-relative path of a plugin file's doc directory, for git pathspecs. */
export function fileDocDirRel(fileName: string): string {
  return dirRel(fileName);
}

/**
 * The feature whose `docid` file sits at this repo-relative path, or null
 * when the path is not one — the drift pass recognises a lineage race by it.
 */
export function featureFileOfDocidPath(path: string): string | null {
  const prefix = `${AUTOMERGE_ROOT}/${storeFolderFor("specs")}/`;
  const suffix = ".feature.md/docid";
  if (!path.startsWith(prefix) || !path.endsWith(suffix)) return null;
  return `specs/${path.slice(prefix.length, -"/docid".length)}`;
}

export function docDir(dataDir: string, fileName: string): string {
  return join(dataDir, docDirRel(fileName));
}

/** The directory of a document of one kind. */
export function kindDir(dataDir: string, kind: DocKind, fileName: string): string {
  return join(dataDir, kind === "testing" ? testingDocDirRel() : dirRel(fileName));
}

/** The name a chunk's content gives it: chunk files are content-addressed. */
export function contentHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

/** One chunk file of a document directory, as the data viewer lists it. */
export interface DocChunk {
  file: string;
  kind: "snapshot" | "changes";
  bytes: number;
  /** False when the chunk was unreadable or from a foreign lineage. */
  applied: boolean;
}

/** A document as its directory holds it — no schema check, no migration. */
export interface RawLoadedDoc extends LoadedDoc<unknown> {
  /** The document's directory, relative to AUTOMERGE_ROOT. */
  dirRel: string;
  chunks: DocChunk[];
}

/** True for the name of a chunk file, snapshot or changes. */
export function isChunkName(name: string): boolean {
  return (name.startsWith("snapshot-") || name.startsWith("changes-")) && name.endsWith(".bin");
}

/**
 * A store-relative document directory that stays inside the store: no empty
 * or dot-led segment, no `..`, no backslash, not absolute (the rule of
 * features.ts badSegment).
 */
export function isSafeDocDir(dirRel: string): boolean {
  if (!dirRel || isAbsolute(dirRel) || dirRel.includes("\\")) return false;
  return dirRel.split("/").every((segment) => segment !== "" && !segment.startsWith("."));
}

/**
 * The data repo file a store directory mirrors — the inverse of DOC_FOLDERS
 * (`event-models/p.model.json` → `models/p.model.json`); null for the test
 * management document, which has no file.
 */
export function sourceFileOf(dirRel: string): string | null {
  if (dirRel === `${TESTING_FOLDER}/${TESTING_DOC_NAME}`) return null;
  const { folder, rest } = splitFolder(dirRel);
  if (!folder) return null;
  const source = Object.entries(DOC_FOLDERS).find(([, store]) => store === folder)?.[0] ?? folder;
  return `${source}/${rest}`;
}

/** Mint an empty feature document with a fresh identity. */
export function newFeatureDoc(init: Omit<FeatureDoc, "schemaVersion" | "id">): A.Doc<FeatureDoc> {
  return A.from<FeatureDoc>({
    schemaVersion: SCHEMA_VERSION,
    id: randomUUID(),
    ...init,
  });
}

/** Mint an empty page document with a fresh identity. */
export function newPageDoc(init: Omit<PageDoc, "schemaVersion" | "id">): A.Doc<PageDoc> {
  return A.from<PageDoc>({
    schemaVersion: PAGE_SCHEMA_VERSION,
    id: randomUUID(),
    ...init,
  });
}

/**
 * Mint a plugin's document with a fresh identity: the plugin's own fields,
 * its schema version, and the `id` every peer shares through `docid`.
 */
export function newFileDoc<T extends Record<string, unknown>>(
  schemaVersion: number,
  init: T,
): A.Doc<T & { schemaVersion: number; id: string }> {
  return A.from<T & { schemaVersion: number; id: string }>({
    schemaVersion,
    id: randomUUID(),
    ...init,
  });
}

// The testing document's genesis is deterministic: the same actor id, the
// same zero timestamp, the same initial keys — so its first change hashes
// identically on every machine. A feature's identity is its unique file
// name, but there is exactly one testing document per repo, and two peers
// each using the module for the first time before either has pushed would
// otherwise mint two unrelated lineages. With a shared genesis their chunks
// merge on the next pull like any other concurrent edits.
export const TESTING_DOC_ID = "5f3c1a2e-7b4d-4c9a-9e1f-0d2b6c8a4e73";
const TESTING_GENESIS_ACTOR = "5da7a5e5d0c94e0e9d5e3a1b2c3d4e5f";

/** Mint the empty test management document — identical on every peer. */
export function newTestingDoc(): A.Doc<TestingDoc> {
  const empty = A.init<TestingDoc>({ actor: TESTING_GENESIS_ACTOR });
  const genesis = A.change(empty, { time: 0, message: "genesis" }, (d) => {
    d.schemaVersion = TESTING_SCHEMA_VERSION;
    d.id = TESTING_DOC_ID;
    d.cases = {};
    d.plans = {};
    d.executions = {};
  });
  // The shared actor id is for the genesis change only: every edit after it
  // must come from an actor of this peer's own, or two peers' first edits
  // would carry the same (actor, seq) and each would refuse the other's.
  // A clone keeps the heads and takes a fresh random actor.
  return A.clone(genesis);
}
