// The Automerge system-of-record for a feature file. The markdown
// `<slug>.feature.md` in the data repo is a deterministic projection of this
// document (src/server/automerge/project.ts); concurrent edits merge at the
// CRDT level instead of surfacing as git conflicts. Spec identity in the
// projection stays (name, version) — the ids below never appear in markdown.
// They are private to the document: the editor only ever holds them as opaque
// handles (parser.ts `Scenario.id`) and hands them back on a save, so a
// scenario renamed in the dialog stays one scenario (reconcile.ts).

import type { ImmutableString } from "@automerge/automerge";
import type {
  ConfluencePage,
  EntryKind,
  ExternalLink,
  FeatureFlag,
  FeaturePluginRecord,
  SpecAttribute,
  PullRequestLink,
  ResourceLink,
  ScenarioFile,
  ScenarioStatus,
} from "../parser";
import { isPublishedStatus } from "../parser";
import { plainLink, settledLinks, type LinkHolderKind } from "./links";

// v2: `status` replaced the `published`/`proposed` booleans of v1 and added
// the doc-only `draft` state.
// v3: the `scenarios` list became `specs`, and each entry carries a `type`
// (Scenario or Rule).
// v4: every link to another tool stands in one `externalLinks` list, on a
// feature and on a scenario, and what a plugin keeps on a feature under
// `pluginRecords`; until then a ticket and a qTest test case each had keys of
// their own.
// v5: a scenario may be `implemented`, which an app from before it reads as
// neither published nor a status it can parse back from the file.
// loadFeatureDoc converts older docs on load (storeLayout.ts).
export const SCHEMA_VERSION = 5;

/** What kind of spec an entry is. Entries migrated from v1/v2 are Scenarios. */
export type SpecType = "Scenario" | "Rule";

// Type aliases rather than interfaces: Automerge's Doc/from constraints want
// the implicit index signature only aliases carry.

export type SpecEntry = {
  /** Stable identity across renames and merges; minted at import. */
  id: string;
  type: SpecType;
  name: string;
  version: number;
  /**
   * draft | proposed | published | implemented. Only a draft is not
   * projected into the `.feature.md`: it lives in the document alone.
   */
  status: ScenarioStatus;
  /** Spec markdown (tests section excluded) — collaborative text. */
  body: string;
  /**
   * The body as it read when the entry became published — what every peer
   * renders and is held to while it stays published (`effectiveBody`). A
   * scalar set whole and never spliced, so concurrent publishes resolve to
   * one text the same way on every peer, and a merge artifact in the live
   * `body` (two peers absorbing the same markdown edit into it) can neither
   * pass the published gate nor leak into the file: the drift pass drives
   * `body` back to it (reconcile.ts `healPublished`). Absent on entries published before the
   * key existed — held to `body` until their next reconcile stamps them —
   * and cleared when a forced resolution demotes the entry. Automerge
   * stores it as a `str` scalar (one op, last writer wins) and hands it
   * back as an `ImmutableString`: read it through `snapshotOf`, never `===`.
   */
  publishedBody?: ImmutableString;
  /** GitHub urls of the automated tests covering this spec. */
  tests: string[];
  /**
   * The spec's position among the feature's specs
   * (specs/ui/ui.feature.md "number scenarios"): the projection orders by
   * it and numbers the headings `S1:`, `S2:`, … in that order. A scalar set
   * whole, last writer wins, so two peers moving scenarios concurrently
   * resolve to one order (ties break by name, then version — project.ts
   * `orderSpecs`), and the list itself is never spliced: the entry keeps
   * its object, and every concurrent edit to it. Optional key, no
   * migration: a document from before the numbers sorts by name until its
   * next reconcile stamps it.
   */
  rank?: number;
  /**
   * The links to other tools this scenario carries — its ticket, a test case
   * a plugin links it to — in written order, one per tool
   * (specs/external-links/project-management-jira-linear-etc.feature.md).
   * Changed link by link (./links.ts), so concurrent edits of two of them
   * both stay; the list is there from the entry's first moment, empty, so
   * two peers never race to create it. A merge can leave two of one tool:
   * read it through `linksOf`.
   */
  externalLinks?: ExternalLink[];
  /**
   * The pull requests implementing this spec
   * (specs/external-links/related-pull-requests.feature.md). Document-only:
   * the projection never writes them, so nothing markdown-driven can drop
   * them. A list, not a set-whole value, so two peers linking different
   * pull requests concurrently end with both. Optional key, no migration.
   */
  prs?: PullRequestLink[];
  /**
   * The Aha! records and Figma designs behind this spec
   * (specs/external-links/aha-and-figma-links.feature.md). Document-only and
   * lists, exactly like `prs`: concurrent links from two peers end with
   * both. Optional keys, no migration.
   */
  aha?: ResourceLink[];
  figma?: ResourceLink[];
  /**
   * The files stored with this spec
   * (specs/editor/store-associated-files.feature.md), by name. Document-only
   * like `prs`, and a list for the same reason: two peers attaching
   * different files concurrently end with both. The bytes are not in the
   * document — each entry names a content-addressed file under `.files/`.
   * Optional key, no migration.
   */
  files?: ScenarioFile[];
  /**
   * Who created this spec and who last changed it
   * (specs/app/specs-authorship.feature.md) — the identity the app works as
   * (src/server/user.ts currentAuthor). Scalars set whole, so concurrent
   * edits resolve to one name. Optional keys, no migration: a spec older
   * than them simply has no recorded author.
   */
  createdBy?: string;
  updatedBy?: string;
  /**
   * The feature flags gating this spec (specs/app/feature-flags.feature.md),
   * in written order. Set whole: they are bookkeeping around
   * the spec, editable while it is published, and concurrent edits resolve
   * to one list rather than a mix of two. Optional key, no migration.
   */
  flags?: FeatureFlag[];
  /**
   * Its custom attributes (specs/app/custom-attributes.feature.md), in
   * written order. Set whole and editable while published, like `flags`.
   * Optional key, no migration.
   */
  attributes?: SpecAttribute[];
  /**
   * Whether the spec is a negative scenario
   * (specs/ui/scenario-polarity.feature.md): the `[negative]` line under its
   * heading. Bookkeeping around the spec, editable while published, like
   * `flags`; a scalar set whole, last writer wins, so two peers flipping it
   * concurrently resolve to one side. Absent means positive. Optional key,
   * no migration.
   */
  negative?: true;
};

/** The recorded published body as a plain string, or undefined when the entry
    carries none. Tolerates a plain string (fresh `A.from` input, test data). */
export function snapshotOf(e: { publishedBody?: ImmutableString | string }): string | undefined {
  const v = e.publishedBody;
  if (v === undefined || v === null) return undefined;
  return typeof v === "string" ? v : v.val;
}

/** The body a reader is shown and a file is held to: the recorded published
    body while the entry is published and carries one, the live text
    otherwise. */
export function effectiveBody(e: {
  status: ScenarioStatus;
  body: string;
  publishedBody?: ImmutableString | string;
}): string {
  if (!isPublishedStatus(e.status)) return e.body;
  const snap = snapshotOf(e);
  return snap === undefined ? e.body : snap;
}

/**
 * The links a feature or a scenario carries, as plain copies (Automerge
 * hands out proxies) and as a file can hold them: a repeat two peers' edits
 * left behind dropped (./links.ts settledLinks), the same on every peer.
 */
export function linksOf(holder: { externalLinks?: ExternalLink[] }, kind: LinkHolderKind): ExternalLink[] {
  return settledLinks((holder.externalLinks ?? []).map(plainLink), kind);
}

export type FeatureDoc = {
  schemaVersion: number;
  /** Stable identity of the feature, independent of its file path. */
  id: string;
  name: string;
  /** Free markdown between the feature heading and the first spec. */
  description: string;
  specs: SpecEntry[];
  /**
   * The links to other tools the feature carries as a whole, in written
   * order: its tickets, and what a plugin links it to
   * (specs/external-links/project-management-jira-linear-etc.feature.md
   * "Several tickets on a feature"). Changed link by link and always there,
   * like SpecEntry.externalLinks.
   */
  externalLinks?: ExternalLink[];
  /**
   * The Confluence page the feature was published to
   * (specs/external-links/confluence-wiki.feature.md). Set whole, like the
   * links above; optional, so documents from before it need no migration.
   */
  confluence?: ExternalLink;
  /**
   * That page's version as the app last published it, so a publish can tell
   * a page changed in Confluence since (specs/external-links/
   * confluence-wiki.feature.md "Changes made in Confluence are not
   * overwritten unnoticed"). Document-only, never in the markdown; set
   * whole, like `confluence`; optional, so documents from before it need no
   * migration — a feature without it publishes unchecked and starts keeping it.
   */
  confluencePage?: ConfluencePage;
  /**
   * What each plugin keeps on the feature, by plugin id (../programLinks.ts)
   * — where it was last published, say. Document-only, never in the
   * markdown; each record is set whole. The map is there from the document's
   * first moment, empty, like `externalLinks`.
   */
  pluginRecords?: Record<string, FeaturePluginRecord>;
  /** The pull requests implementing the feature as a whole (see SpecEntry.prs). */
  prs?: PullRequestLink[];
  /** The feature's Aha! records and Figma designs (see SpecEntry.aha). */
  aha?: ResourceLink[];
  figma?: ResourceLink[];
  /**
   * Name of the project member the feature is assigned to
   * (src/server/members.ts). Absent when nobody is assigned; set whole, like
   * the flags, so concurrent assignments resolve to one member rather than a mix
   * of two names. Added after schema v3 as an optional key — older documents
   * simply lack it, no migration needed.
   */
  assigned?: string;
  /**
   * Who created the feature and who last changed it or any of its specs
   * (specs/app/specs-authorship.feature.md; see SpecEntry.createdBy).
   */
  createdBy?: string;
  updatedBy?: string;
  /** The feature flags gating the feature as a whole (see SpecEntry.flags). */
  flags?: FeatureFlag[];
  /** The feature's own custom attributes (see SpecEntry.attributes). */
  attributes?: SpecAttribute[];
};

// Page documents — the roadmap folder's (specs/app/roadmap.feature.md) and
// the tasks folder's (specs/app/tasks.feature.md) — get the same treatment as
// features: the markdown file in the data repo's `roadmap/` or `tasks/`
// folder is a projection of the document below, so two people editing the
// same page merge at the CRDT level instead of conflicting in git. Their own
// schema line — a page has no scenarios, so nothing of FeatureDoc applies to
// it beyond the identity and the assignment. One shape serves both folders:
// a task is a markdown page with an assignee, which is what a roadmap page
// is too.
export const PAGE_SCHEMA_VERSION = 1;

export type PageDoc = {
  schemaVersion: number;
  /** Stable identity of the document, independent of its file path. */
  id: string;
  /** The page's `# <name>` heading; empty for a file that opens without one. */
  name: string;
  /** Everything below the heading — collaborative markdown. */
  body: string;
  /**
   * Name of the project member the page is assigned to
   * (src/server/members.ts). Absent when nobody is assigned; set whole, like
   * a feature's `assigned`, so concurrent assignments resolve to one member
   * rather than a mix of two names.
   */
  assigned?: string;
  /**
   * How long a task is estimated to take, in minutes (specs/app/tasks
   * .feature.md "Add task to Google Calendar"). Set whole like `assigned`.
   */
  estimate?: number;
  /**
   * Whether the page is finished — a task's Done (specs/app/tasks.feature
   * .md). Absent until somebody ticks it off, and set whole like `assigned`,
   * so two people finishing the same task agree rather than merge.
   */
  done?: boolean;
  /**
   * A notebook entry's author, the day it was written and whether it is an
   * observation or a decision
   * (specs/app/engineering-notebook.feature.md). Absent on a roadmap page or
   * a task. Each is set whole like `assigned` — none of them is text to
   * merge — and the author and date are written once at creation, so only
   * the kind is ever changed after the fact.
   */
  author?: string;
  date?: string;
  kind?: EntryKind;
  /**
   * The earlier decision this entry replaces. Set whole: two people pointing
   * one entry at different predecessors resolve to one link rather than a
   * mix of two.
   */
  supersedes?: { title: string; url: string };
  /**
   * When the page was archived and by whom (specs/app/roadmap.feature.md
   * "Archive a roadmap page"). An archived page has no markdown: the file
   * is removed from the data repo and this document — kept where it was,
   * under the page's old file name — is the only copy, until the page is
   * restored and projected back. Set whole, like `assigned`, so two people
   * archiving at once agree on one record. Never projected: the markdown of
   * a restored page carries no trace of it.
   */
  archived?: { at: string; by?: string };
};

// Test management (specs/app/tests.feature.md): a lightweight
// TestRail/Xray-style module — a library of test cases, plans that group
// them, and executions that record one result per case of a plan. Unlike
// features and pages, nothing here has a markdown projection: this document
// is the only copy, and it travels through git as chunks like the others.
// One document per data repo, so every entity of the module lives in one
// place and a plan's `caseIds` never point outside the document. Maps keyed
// by id rather than lists, so two peers creating and deleting concurrently
// never fight over positions.
export const TESTING_SCHEMA_VERSION = 1;

/** How one run of one case ended (TestRail's set, minus Retest). */
export type ResultStatus = "untested" | "passed" | "failed" | "blocked" | "skipped";

export const RESULT_STATUSES: readonly ResultStatus[] = [
  "untested",
  "passed",
  "failed",
  "blocked",
  "skipped",
];

export type CasePriority = "low" | "medium" | "high";

export const CASE_PRIORITIES: readonly CasePriority[] = ["low", "medium", "high"];

/**
 * What a test case covers: a whole feature (its repo-relative file name), or
 * one scenario of it — the `scenario` key tells which. Scenario identity is
 * (name, version), the same pick the code gen session dialog uses.
 */
export type SpecRef = {
  fileName: string;
  scenario?: { name: string; version: number };
};

export type TestCase = {
  id: string;
  title: string;
  /** Preconditions, steps, expected results — collaborative markdown. */
  body: string;
  priority: CasePriority;
  /** Replaced whole on save: small, and rarely edited by two people at once. */
  refs: SpecRef[];
  createdAt: string;
  updatedAt: string;
};

export type TestPlan = {
  id: string;
  name: string;
  /** Collaborative markdown. */
  description: string;
  /** The plan's cases in order; reconciled in place like a feature's specs. */
  caseIds: string[];
  /** Project member the plan is assigned to; set whole, like a page's. */
  assigned?: string;
  createdAt: string;
  updatedAt: string;
};

export type CaseResult = {
  status: ResultStatus;
  comment: string;
  /** Who recorded it, when — for the runner's "by" column. */
  by?: string;
  at?: string;
};

export type TestPlanExecution = {
  id: string;
  planId: string;
  name: string;
  /** The plan's cases when the run started — later plan edits leave it alone. */
  caseIds: string[];
  /** One current result per case of the snapshot; history is other runs. */
  results: { [caseId: string]: CaseResult };
  assigned?: string;
  startedAt: string;
  finishedAt?: string;
};

export type TestingDoc = {
  schemaVersion: number;
  /** The fixed genesis id (store.ts newTestingDoc) — one lineage everywhere. */
  id: string;
  cases: { [id: string]: TestCase };
  plans: { [id: string]: TestPlan };
  executions: { [id: string]: TestPlanExecution };
};
