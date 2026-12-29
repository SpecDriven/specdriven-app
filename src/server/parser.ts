// Feature files are markdown, named `<slug>.feature.md`
// (crud-feature.md):
//
//   # <name of the feature>
//
//   <optional feature description — any markdown>
//
//   ## S1: <name of scenario> @vNNN              (draft, editable; NNN positive int)
//   ## S2: <name of scenario> @vNNN [draft]      (draft the user chose to keep)
//   ## S3: <name of scenario> @vNNN [proposed]   (saved, not yet published)
//   ## S4: <name of scenario> @vNNN [published]  (published, immutable)
//   ## S5: <name of scenario> @vNNN [implemented]  (published, and a person
//                                                 tested that it works; immutable)
//
// `S<n>:` numbers the scenario by its position in the file, 1..N, and is
// regenerated on every write (specs/ui/ui.feature.md "number scenarios"): the
// order of the headings is the order of the scenarios, and the number is a
// label for it, not part of the name. A file written before the numbers
// (no heading carries one) is read in the old canonical order — by name,
// then version — and gains numbers the next time it is written.
//
// Only [implemented], [published] and [proposed] scenarios belong in a
// `.feature.md` on disk: draft is an internal status that lives in the Automerge document
// alone (specs/datastore/automerge-store.feature.md). The [draft] chip is a
// wire format between the editor and the server — the projection drops draft
// scenarios, so the chip never lands in a file. Chipless headings still parse
// (hand edits may write them) — they enter as drafts, save promotes them to
// [proposed], and the projection leaves whatever stays draft out of the file.
//
//   <scenario body — any markdown up to the next scenario heading;
//    Gherkin tables are written as markdown tables>
//
// A feature or a scenario may carry links to other tools — the ticket
// tracking it, a test case a plugin links it to
// (specs/external-links/project-management-jira-linear-etc.feature.md): one
// `[<program>:<ticket>](<url>)` line each right under its heading, e.g.
// `[Jira:ABC-123](https://acme.atlassian.net/browse/ABC-123)`. A feature
// takes any number, a scenario one per tool. The parser lifts them into
// `links`; whether the projection writes them is the "Publish external
// links" setting.
//
// A feature may also link the Confluence page it was published to
// (specs/external-links/confluence-wiki.feature.md): a link line whose
// program is `Confluence` and whose ticket is the page id, e.g.
// `[Confluence:99999](https://wiki.acme.com/spaces/ABC/pages/99999/Quotes)`.
// The parser lifts it into `confluence` — on the feature only; under a
// scenario heading the line is ordinary content. Publishing writes it.
//
// A feature may also carry the project member it is assigned to
// (project-settings.yaml in the data repo): one `**Assigned:** <name>` line
// under the `#` heading, beside the link line. The parser lifts it into
// `assigned`; the projection always writes it.
//
// A feature and each scenario record who created them and who last updated
// them (specs/app/specs-authorship.feature.md): `**Created by:** <user>` and
// `**Updated by:** <user>` lines under the heading, beside the link line. The
// Automerge document holds them always; the projection writes them only when
// the data repo's project-settings.yaml turns `authors-in-markdown` on.
//
// A feature and each scenario may name the feature flags that gate them
// (specs/app/feature-flags.feature.md): `[ff:<name>:on|off]` tokens on a
// line of their own under the heading, beside the link line — several to a
// line, or several such lines, e.g. `[ff:new-checkout:on] [ff:card-v2:off]`.
// The parser lifts them into `flags`; the projection always writes them, one
// line right under the heading, whatever the "Feature flags" setting says —
// that setting only shows or hides them in the app.
//
// A feature and each scenario may also carry custom attributes
// (specs/app/custom-attributes.feature.md): `[<key>:<name>…:<value>]` tokens,
// e.g. `[br:young-driver-surcharge:on]`, on lines of their own beside the
// flag line, which a line may mix them with. The parser lifts them into
// `attributes` by a fixed grammar (parseMetadataTokens) that never reads the
// data repo's definitions, so editing those cannot re-split a published body.
// The projection writes them right after the flag line, starting a new line
// wherever the key changes.
//
// The first `#` heading is the feature name; a `##` heading that ends with a
// version starts a scenario. The `@` marks where the name ends and the version
// begins, so a name that itself contains a version ("Migrate to v2 API @v1")
// stays unambiguous. Scenarios are atomic, immutable, and versioned.
// `##` headings without a version, and headings inside fenced code blocks
// (``` or ~~~), are ordinary content, not scenario boundaries.

import { formatEstimateLine, parseEstimateLine } from "./estimate";
import { mayBeGitHubHost } from "./githubRepoUrl";
import { toAppImageRefs, toFileImageRefs } from "./imageRefs";
import { isTestName } from "./testDeclarations";

export { isTestName };

/**
 * Scenario lifecycle (specs/domain/specification-states.feature.md):
 * draft → proposed → published → implemented, advancing one way. draft never
 * appears in feature files — it is stored only in the Automerge document;
 * the others are written as `[...]` chips on the heading. An agent only
 * proposes: publishing is a person's act, and so is marking a scenario
 * implemented, once they have tested what the software actually does.
 */
export type ScenarioStatus = "implemented" | "published" | "proposed" | "draft";

/** The statuses of published content (isPublishedStatus). */
export type PublishedStatus = "published" | "implemented";

/**
 * Whether a scenario of this status is published content — [published], or
 * [implemented], which is a published scenario someone has tested. This, not
 * `=== "published"`, is the question every immutability rule asks.
 */
export function isPublishedStatus(status: string): boolean {
  return status === "published" || status === "implemented";
}

/**
 * Whether a write leaves a published scenario's status standing: it may go
 * on from published to implemented, and never back.
 */
export function keepsPublishedStatus(was: ScenarioStatus, now: ScenarioStatus): boolean {
  return now === was || (was === "published" && now === "implemented");
}

/**
 * A link to the ticket that tracks a feature or a scenario in a project
 * management tool — Jira, Linear, etc.
 * (specs/external-links/project-management-jira-linear-etc.feature.md).
 * Written into the markdown as `[<program>:<ticket>](<url>)`, e.g.
 * `[Jira:ABC-123](https://acme.atlassian.net/browse/ABC-123)`.
 */
export interface ExternalLink {
  /**
   * Short name of the tool: "Jira", "Linear", "GitHub"… One of the
   * `EXTERNAL_LINK_TYPES` the editor offers by name, or — for "Other" — the
   * name the user gave it.
   */
  program: string;
  /** The ticket id as the tool shows it: "ABC-123", "ENG-42", "#17". */
  ticket: string;
  url: string;
}

/**
 * The tools the editor's "Tool" dropdown offers; a link to any other tool is
 * "Other", and keeps the tool's own name in `program`.
 */
export const EXTERNAL_LINK_TYPES = ["GitHub", "Jira", "Linear", "Other"] as const;
export type ExternalLinkType = (typeof EXTERNAL_LINK_TYPES)[number];

/** The dropdown entry a link's program is — "Other" for any tool not offered by name. */
export function externalLinkTypeOf(program: string): ExternalLinkType {
  const name = program.trim().toLowerCase();
  return EXTERNAL_LINK_TYPES.find((t) => t !== "Other" && t.toLowerCase() === name) ?? "Other";
}

/** Whether two tool names are the same one: case and outer spaces aside. */
export function sameLinkProgram(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * The program the Confluence page a feature was published to is written
 * under — `[Confluence:<page id>](url)`
 * (specs/external-links/confluence-wiki.feature.md). A link line under this
 * program is the page, never the ticket.
 */
export const CONFLUENCE_PROGRAM = "Confluence";

/**
 * The Confluence page a feature was published to, at the version the app
 * last wrote (specs/external-links/confluence-wiki.feature.md): `id` is the
 * page's, the same as the link's ticket, so a record left by an earlier page
 * never stands for the page linked now. `parentUrl` is the parent page url
 * the feature was last published under, as the user pasted it, offered
 * again by the publish dialog — each feature its own, as features may live
 * under different parents; absent in records from before it was kept.
 */
export interface ConfluencePage {
  id: string;
  version: number;
  parentUrl?: string;
}

/** What a plugin keeps on a feature (./programLinks.ts): a flat record. */
export type FeaturePluginRecord = Record<string, string>;

/** Whether a link is a feature's Confluence page rather than a ticket. */
export function isConfluenceLink(link: ExternalLink): boolean {
  return sameLinkProgram(link.program, CONFLUENCE_PROGRAM);
}

/**
 * A pull request implementing a feature or a scenario
 * (specs/external-links/related-pull-requests.feature.md). Held in the
 * Automerge document only — never parsed from or written to markdown.
 */
export interface PullRequestLink {
  url: string;
  /** The pull request's title, read from GitHub or typed; empty when unknown. */
  title: string;
}

/**
 * A link from a feature or a scenario to the product record or design behind
 * it — an Aha! feature or idea, a Figma file or frame
 * (specs/external-links/aha-and-figma-links.feature.md). Held in the
 * Automerge document only, like a pull request link; which tool it belongs
 * to is the list it is in (`aha`, `figma`).
 */
export interface ResourceLink {
  url: string;
  /** What the list shows for it; empty means a name read off the url. */
  title: string;
}

/**
 * A file stored with a scenario (specs/editor/store-associated-files
 * .feature.md) — test data such as xml, csv, json or a binary the scenario
 * uploads into the system under test. Held in the Automerge document only,
 * like a pull request link; the bytes live under `.files/` in the data repo
 * (src/server/scenarioFiles.ts).
 */
export interface ScenarioFile {
  /** The name it is listed and downloaded under; unique within a scenario. */
  name: string;
  /** The stored, content-addressed file under `.files/`. */
  file: string;
  /** Size in bytes. */
  size: number;
}

export interface Scenario {
  name: string;
  version: number;
  status: ScenarioStatus;
  body: string;
  /**
   * The automated tests covering this scenario (specs/external-links/
   * test-traceability.feature.md), each as the text inside its `[test: … ]`
   * token: the GitHub url alone, or `<test name> : <url>` when the test's
   * function name is known — see parseTestRef / formatTestRef. Kept as
   * strings so the Automerge document and the file agree on the entry.
   */
  tests: string[];
  /**
   * The document's id for the scenario
   * (specs/datastore/automerge-store.feature.md) — the identity that survives
   * a rename, carried only on what the editor reads from the server. Private
   * to the document: never parsed from or written to markdown.
   */
  id?: string;
  /**
   * The links to other tools the scenario carries, in written order and one
   * per tool at most: its ticket, and whatever a plugin links it to
   * (specs/external-links/project-management-jira-linear-etc.feature.md).
   * Absent when there are none.
   */
  links?: ExternalLink[];
  /**
   * The pull requests implementing this scenario. Document-only, like `id`:
   * carried on what the editor reads from the server, never serialized.
   */
  prs?: PullRequestLink[];
  /**
   * The Aha! records and Figma designs behind this scenario
   * (specs/external-links/aha-and-figma-links.feature.md). Document-only,
   * like `prs`: carried on what the editor reads from the server, never
   * serialized.
   */
  aha?: ResourceLink[];
  figma?: ResourceLink[];
  /**
   * The files stored with this scenario. Document-only, like `prs`: carried
   * on what the editor reads from the server, never serialized.
   */
  files?: ScenarioFile[];
  /** Who created the scenario (specs/app/specs-authorship.feature.md). */
  createdBy?: string;
  /** Who last changed it. */
  updatedBy?: string;
  /** The feature flags gating this scenario, in the order they are written. */
  flags?: FeatureFlag[];
  /** Its custom attributes (specs/app/custom-attributes.feature.md), in written order. */
  attributes?: SpecAttribute[];
  /**
   * Whether the scenario is a negative one (specs/ui/scenario-polarity.feature.md):
   * a `[negative]` line under its heading. Absent means positive — the
   * marker is binary and only the negative side is ever written.
   */
  negative?: true;
}

export interface Feature {
  name: string;
  /** Free markdown between the feature heading and the first scenario. */
  description: string;
  scenarios: Scenario[];
  /**
   * The links to other tools the feature carries as a whole, in written
   * order, one `[Jira:ABC-123](url)` line each
   * (specs/external-links/project-management-jira-linear-etc.feature.md):
   * its tickets — up to `MAX_FEATURE_TICKETS` of them from the editor — and
   * whatever a plugin links it to. Which is which is the plugins' to say
   * (src/plugins/client/linkPrograms.ts), never the file's. Absent when
   * there are none.
   */
  links?: ExternalLink[];
  /**
   * The Confluence page the feature was published to, if it was
   * (specs/external-links/confluence-wiki.feature.md) — program
   * `Confluence`, the page id as the ticket.
   */
  confluence?: ExternalLink;
  /**
   * That page's version as the app last published it; document-only, like
   * the pull requests below — the file never holds it, and serializeFeature
   * never writes it.
   */
  confluencePage?: ConfluencePage;
  /**
   * What each plugin keeps on the feature, by plugin id (./programLinks.ts);
   * document-only, like the page above.
   */
  pluginRecords?: Record<string, FeaturePluginRecord>;
  /** The pull requests implementing the feature as a whole; document-only. */
  prs?: PullRequestLink[];
  /** The feature's Aha! records and Figma designs; document-only. */
  aha?: ResourceLink[];
  figma?: ResourceLink[];
  /**
   * Name of the project member the feature is assigned to, if any — one of
   * the members listed in the data repo's `project-settings.yaml`
   * (src/server/members.ts). Absent when nobody is assigned.
   */
  assigned?: string;
  /**
   * Who created the feature and who last changed it — it or any of its
   * scenarios (specs/app/specs-authorship.feature.md): the GitHub login the
   * app works as, which may be an agent's given its own token.
   */
  createdBy?: string;
  updatedBy?: string;
  /** The feature flags gating the feature as a whole, in written order. */
  flags?: FeatureFlag[];
  /** The feature's own custom attributes, in written order. */
  attributes?: SpecAttribute[];
}

/**
 * Shared identity slug: feature file stems (`<slug>.feature.md`) and deep-link
 * url segments (specs/ui/navigation.feature.md) both use it. Lives here rather
 * than features.ts so the frontend can import it without pulling in node:fs.
 */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Display name derived from a feature file name — the stem of
 * `<slug>.feature.md`, de-kebabed and title-cased: "quote-policy.feature.md"
 * → "Quote Policy". Used wherever a feature has no `# <name>` heading to fall
 * back on (specs/ui/ui.feature.md "Main page": show the name, not the file
 * name).
 */
export function titleFromFileName(fileName: string): string {
  return fileName
    .split("/")
    .pop()!
    .replace(/\.feature(\.md)?$/, "")
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * Test links are stored inside the scenario as `[test: <url> ]` or
 * `[test: <test name> : <url> ]` lines at the end of its body
 * (specs/external-links/test-traceability.feature.md) — plain text that
 * GitHub shows verbatim. The name is the test function the url's `#L<n>`
 * anchor points at, read from the code when the link is added
 * (src/server/testName.ts). Older files carry a trailing `### Tests`
 * markdown table instead (specs/traceability.feature.md); the parser still
 * reads it, and serializeFeature writes the lines, so a file moves to the
 * new form the first time it is written. Either way the links land in
 * `Scenario.tests`, apart from the body — which is what lets a published
 * scenario's tests keep changing while its body stays immutable.
 *
 * A `[test:…]` token inside a rule's own line traces that one rule, not the
 * scenario: it stays in the body and the preview renders it where it stands.
 */
const TESTS_HEADING_RE = /^###\s+Tests\s*$/i;
/** A markdown table row that carries no url — the `| Test |` header and its
    `| --- |` rule — which is all a legacy Tests section may hold besides links. */
const TABLE_FRAME_RE = /^\s*\|[^|]*\|?\s*$/;

/**
 * Drop the blank lines above and below a text, and nothing else. `trim()`
 * would also take the indentation off the first line, which is content in
 * markdown: an indented code block, a nested list item — and a first line of
 * `    \`\`\`` that loses its four spaces becomes a fence opener that swallows
 * every scenario after it on the next read.
 */
export function trimBlankLines(text: string): string {
  const inner = text.replace(/^(?:[ \t]*\n)+/, "").replace(/(?:\n[ \t]*)+$/, "");
  return inner.trim() === "" ? "" : inner;
}
const URL_RE = /https?:\/\/\S+/;
/**
 * What sits inside one token: an optional name (anything but `:` and `]`),
 * a colon, then an http(s) url. The url must start with a scheme so that
 * `https` is never mistaken for a name in front of `//…`.
 */
const TEST_TOKEN = String.raw`\[test:\s*((?:[^\]:]*?\s*:\s*)?https?:\/\/[^\]\s]+)\s*\]`;
/** One `[test: … ]` token, capturing its text; spaces around it are optional. */
const TEST_REF_RE = new RegExp(TEST_TOKEN, "g");
/** A line holding nothing but test tokens. */
const TEST_LINE_RE = new RegExp(String.raw`^\s*(?:${TEST_TOKEN}\s*)+$`);

/** A file on a GitHub that is not github.com: `https://<host>/<owner>/<repo>/blob/<ref>/<path>`. */
const ENTERPRISE_BLOB_RE = /^https:\/\/([A-Za-z0-9.-]+(?::\d+)?)\/[^/\s]+\/[^/\s]+\/blob\/[^/\s]+\/\S+/;

/**
 * Only GitHub urls are stored as test links (specs/traceability.feature.md):
 * anything on github.com, and on any other host a file's `blob` url — the
 * shape GitHub Enterprise gives it, which is all that tells such a host
 * from any other (specs/app/extract-specs-from-code.feature.md "Test links
 * point at GitHub Enterprise too").
 */
export function isTestLink(url: string): boolean {
  const trimmed = url.trim();
  if (/^https:\/\/(www\.)?github\.com\/.+/.test(trimmed)) return true;
  const host = trimmed.match(ENTERPRISE_BLOB_RE)?.[1];
  return host !== undefined && mayBeGitHubHost(host);
}

/** The line a test url's `#L<n>` anchor names, or null without one. */
export function testLine(url: string): number | null {
  const m = url.trim().match(/#L(\d+)(?:-L\d+)?$/);
  return m ? Number(m[1]) : null;
}

/** One entry of `Scenario.tests`, taken apart. */
export interface TestRef {
  /** The GitHub url of the test, line anchor included. */
  url: string;
  /** The test's function name, when the reference carries one. */
  name?: string;
}

/**
 * Take a test reference apart: `<name> : <url>` gives both, a bare url just
 * the url. The name is what stands before the first colon that is followed
 * by the url — a url's own `https:` never counts as a separator.
 */
export function parseTestRef(text: string): TestRef {
  const m = text.trim().match(/^(?:([^:]*?)\s*:\s*)?(https?:\/\/\S+)$/);
  if (!m) return { url: text.trim() };
  const name = m[1]?.trim();
  return name ? { url: m[2]!, name } : { url: m[2]! };
}

/** The text a reference is written as inside its token. */
export function formatTestRef(ref: TestRef): string {
  const name = ref.name?.trim();
  return name ? `${name} : ${ref.url.trim()}` : ref.url.trim();
}

/**
 * Split a scenario body into its content and its test links: every line
 * made only of `[test: <url> ]` tokens, plus — in older files — a trailing
 * `### Tests` section, one url per table row (or list item; markdown
 * punctuation around the url is trimmed). The section is the legacy table
 * only when it is the last thing in the body and every line under it is a
 * GitHub link or table framing (specs/traceability.feature.md): a `### Tests`
 * heading over prose, or with steps after it, is the author's own section
 * and stays in the body — read as the table, everything under it that was
 * not a url used to be dropped on save. Lines and headings inside fenced
 * code blocks are content. Links are returned in the order met, in their
 * canonical `<name> : <url>` spelling, one per url — the first mention of a
 * url wins.
 */
export function splitTests(body: string): { body: string; tests: string[] } {
  const lines = body.split("\n");
  let inFence = false;
  let headingAt = -1;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE_RE.test(lines[i]!)) inFence = !inFence;
    else if (!inFence && TESTS_HEADING_RE.test(lines[i]!)) headingAt = i;
  }
  if (headingAt !== -1 && !isLegacyTestsSection(lines.slice(headingAt + 1))) headingAt = -1;
  const tests: string[] = [];
  const kept: string[] = [];
  let lifted = false;
  inFence = false;
  for (const line of headingAt === -1 ? lines : lines.slice(0, headingAt)) {
    if (FENCE_RE.test(line)) inFence = !inFence;
    else if (!inFence && TEST_LINE_RE.test(line)) {
      for (const m of line.matchAll(TEST_REF_RE)) tests.push(formatTestRef(parseTestRef(m[1]!)));
      lifted = true;
      continue;
    }
    kept.push(line);
  }
  if (headingAt !== -1) {
    for (const line of lines.slice(headingAt + 1)) {
      const m = line.match(URL_RE);
      if (m) tests.push(m[0]!.replace(/[|)\]>,.]+$/, ""));
    }
  }
  if (!lifted && headingAt === -1) return { body, tests: [] };
  // Removing a token line can leave two blank lines back to back.
  const text = trimBlankLines(kept.join("\n").replace(/\n{3,}/g, "\n\n"));
  const byUrl = new Map<string, string>();
  for (const t of tests) {
    const url = parseTestRef(t).url;
    if (!byUrl.has(url)) byUrl.set(url, t);
  }
  return { body: text, tests: [...byUrl.values()] };
}

/**
 * Whether what follows a `### Tests` heading is the legacy table: nothing but
 * blank lines, table framing and lines carrying a GitHub url. Any other line
 * — prose, a step, a second heading, a url to somewhere else — makes the
 * heading ordinary content.
 */
function isLegacyTestsSection(lines: string[]): boolean {
  return lines.every((line) => {
    if (line.trim() === "") return true;
    const m = line.match(URL_RE);
    if (m) return isTestLink(m[0]!.replace(/[|)\]>,.]+$/, ""));
    return TABLE_FRAME_RE.test(line);
  });
}

/** The lines a scenario's test links are written as. */
function testsLines(tests: string[]): string {
  return tests.map((t) => `[test: ${t} ]`).join("\n");
}

/**
 * External links (specs/external-links/project-management-jira-linear-etc.
 * feature.md) are written as one markdown link on a line of its own —
 * `[Jira:ABC-123](https://acme.atlassian.net/browse/ABC-123)` — right under
 * the heading it belongs to: the feature's `# <name>` or the scenario's.
 * Plain markdown, so GitHub renders it as a clickable ticket link. The
 * parser lifts such lines out into `links`; serializeFeature writes them
 * back, and the projection leaves them out when "Publish external links" is
 * off in Settings.
 *
 * The rule is one for every tool: a line of this form at the top of a
 * feature or a scenario is a link, whatever the name in front of the colon
 * — only `Confluence`, a feature's published page, is read apart. A feature
 * takes any number; a scenario one per tool, a second one staying text. No
 * plugin is asked, so every copy of the app reads a file the same way.
 */
const EXTERNAL_LINK_RE = /^\s{0,3}\[([^\[\]:\n]+):([^\[\]\n]+)\]\((https?:\/\/[^\s()]+)\)\s*$/;

/** The markdown line an external link is written as. */
export function formatExternalLink(link: ExternalLink): string {
  return `[${link.program}:${link.ticket}](${link.url})`;
}

/** The link a line of markdown holds, or null when it is not a link line. */
export function parseExternalLinkLine(line: string): ExternalLink | null {
  const m = line.match(EXTERNAL_LINK_RE);
  if (!m) return null;
  const program = m[1]!.trim();
  const ticket = m[2]!.trim();
  if (!program || !ticket) return null;
  return { program, ticket, url: m[3]! };
}

/**
 * A well-formed external link: a program and a ticket that the line syntax
 * can carry (no brackets, no colon in the program — it ends at the first
 * one) and an http(s) url with nothing the link syntax would cut short.
 */
export function isExternalLink(link: ExternalLink): boolean {
  const back = parseExternalLinkLine(formatExternalLink(link));
  return (
    back !== null &&
    back.program === link.program &&
    back.ticket === link.ticket &&
    back.url === link.url
  );
}

/**
 * How many tickets a feature can carry (specs/external-links/project-
 * management-jira-linear-etc.feature.md "Several tickets on a feature"). The
 * editor and the tickets route hold the line; a hand-edited file with more is
 * still read whole, so nothing is dropped behind the user's back.
 */
export const MAX_FEATURE_TICKETS = 5;

/** Identity of a link for change detection; none is the empty string. */
export function linkKey(link: ExternalLink | undefined): string {
  return link ? `${link.program}\n${link.ticket}\n${link.url}` : "";
}

/** Identity of a list of links, in order; none is the empty string. */
export function linksKey(links: ExternalLink[] | undefined): string {
  return (links ?? []).map(linkKey).join("\n\n");
}

/**
 * Whether two tickets are the same one: the same url, or the same ticket id
 * in the same tool, case aside — a repeat the editor refuses and the parser
 * drops.
 */
export function sameTicket(a: ExternalLink, b: ExternalLink): boolean {
  const url = (l: ExternalLink) => l.url.trim().replace(/\/+$/, "").toLowerCase();
  const id = (l: ExternalLink) => `${l.program.trim().toLowerCase()}:${l.ticket.trim().toLowerCase()}`;
  return url(a) === url(b) || id(a) === id(b);
}

/** The tickets with repeats dropped — the first of each kept, order preserved. */
export function dedupeTicketLinks(links: ExternalLink[]): ExternalLink[] {
  const kept: ExternalLink[] = [];
  for (const link of links) if (!kept.some((k) => sameTicket(k, link))) kept.push(link);
  return kept;
}

/**
 * A scenario's links with a second one of the same tool dropped — the first
 * kept, order preserved. The file holds one per tool; only a merge of two
 * peers' documents can bring a second.
 */
export function oneLinkPerTool(links: readonly ExternalLink[]): ExternalLink[] {
  const kept: ExternalLink[] = [];
  for (const link of links) if (!kept.some((k) => sameLinkProgram(k.program, link.program))) kept.push(link);
  return kept;
}

/**
 * The lines a list of links is written as: one per link, the links of one
 * tool together and a blank line where the tool changes.
 */
export function formatLinkLines(links: readonly ExternalLink[]): string {
  return links
    .map((link, i) => {
      const before = links[i - 1];
      const gap = before === undefined ? "" : sameLinkProgram(before.program, link.program) ? "\n" : "\n\n";
      return gap + formatExternalLink(link);
    })
    .join("");
}

/**
 * Lift an external link off the top of a markdown text: when its first
 * non-blank line is a link line, that line is the link and the rest is the
 * text. Anything else — a link further down, a line with more on it — is
 * ordinary content.
 */
export function splitExternalLink(text: string): { text: string; link?: ExternalLink } {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.trim() !== "");
  if (at === -1) return { text };
  const link = parseExternalLinkLine(lines[at]!);
  if (!link) return { text };
  return { text: trimBlankLines(lines.slice(at + 1).join("\n")), link };
}

/**
 * A feature flag gating a feature or a scenario
 * (specs/app/feature-flags.feature.md), written `[ff:<name>:on|off]`.
 */
export interface FeatureFlag {
  name: string;
  on: boolean;
}

/** A flag name the token syntax can carry: no colon, space or bracket. */
const FEATURE_FLAG_NAME = String.raw`[A-Za-z0-9][A-Za-z0-9._-]*`;
const FEATURE_FLAG_NAME_RE = new RegExp(`^${FEATURE_FLAG_NAME}$`);
const FEATURE_FLAG_TOKEN = String.raw`\[ff:(${FEATURE_FLAG_NAME}):(on|off)\]`;
const FEATURE_FLAG_TOKEN_RE = new RegExp(FEATURE_FLAG_TOKEN, "gi");
/** A line holding nothing but flag tokens. */
const FEATURE_FLAGS_LINE_RE = new RegExp(`^\\s{0,3}(?:${FEATURE_FLAG_TOKEN}\\s*)+$`, "i");

export function isFeatureFlagName(name: string): boolean {
  return FEATURE_FLAG_NAME_RE.test(name);
}

/** The markdown line a list of flags is written as. */
export function formatFeatureFlags(flags: FeatureFlag[]): string {
  return flags.map((f) => `[ff:${f.name}:${f.on ? "on" : "off"}]`).join(" ");
}

/**
 * The flags a line of markdown holds, or null when it is not a flag line —
 * one with nothing but `[ff:…]` tokens on it. `on`/`off` read in any case.
 */
export function parseFeatureFlagsLine(line: string): FeatureFlag[] | null {
  if (!FEATURE_FLAGS_LINE_RE.test(line)) return null;
  return [...line.matchAll(FEATURE_FLAG_TOKEN_RE)].map((m) => ({
    name: m[1]!,
    on: m[2]!.toLowerCase() === "on",
  }));
}

/**
 * Plain copies of flags held in an Automerge document (it hands out
 * proxies); undefined when there are none.
 */
export function plainFeatureFlags(flags: readonly FeatureFlag[] | undefined): FeatureFlag[] | undefined {
  return flags && flags.length > 0 ? flags.map((f) => ({ name: f.name, on: f.on })) : undefined;
}

/** Identity of a list of flags for change detection; none is the empty string. */
export function featureFlagsKey(flags: readonly FeatureFlag[] | undefined): string {
  return flags && flags.length > 0 ? formatFeatureFlags([...flags]) : "";
}

/** Append flags whose names are not taken yet: the first one written wins. */
function addFlags(into: FeatureFlag[], more: FeatureFlag[]): void {
  for (const f of more) if (!into.some((g) => g.name === f.name)) into.push(f);
}

/**
 * A custom attribute on a feature or a scenario
 * (specs/app/custom-attributes.feature.md), written
 * `[<key>:<name>…:<value>]`, e.g. `[br:young-driver-surcharge:on]` or
 * `[br-sub:young-driver-surcharge:under-21:1.5]`. The segments before the
 * last are its names, the last its value; its identity is the key and the
 * names. The data repo's `custom-attributes.txt` says which keys a team
 * uses, but the token grammar here never reads it — a definitions edit must
 * not change how a published body parses (src/server/customAttributes.ts).
 */
export interface SpecAttribute {
  key: string;
  names: string[];
  value: string;
}

/** An attribute key: lower case first, so `[TODO:x]` and `[Jira:ABC-1]` never match. */
const ATTRIBUTE_KEY = String.raw`[a-z][a-z0-9._-]*`;
const ATTRIBUTE_KEY_RE = new RegExp(`^${ATTRIBUTE_KEY}$`);
/** A segment: no bracket, colon or line break, no whitespace at either end. */
const ATTRIBUTE_SEGMENT = String.raw`[^\s\[\]:](?:[^\[\]:\n]*[^\s\[\]:])?`;
const ATTRIBUTE_SEGMENT_RE = new RegExp(`^${ATTRIBUTE_SEGMENT}$`);
const ATTRIBUTE_TOKEN_RE = new RegExp(
  String.raw`\[(${ATTRIBUTE_KEY})((?::${ATTRIBUTE_SEGMENT})+)\]`,
  "y",
);
const FEATURE_FLAG_STICKY_RE = new RegExp(FEATURE_FLAG_TOKEN, "iy");
/**
 * Keys that are never attributes: `ff` is a feature flag, and `[test: … ]`
 * and `[https://…]` stay what they are.
 */
const NOT_ATTRIBUTE_KEYS = new Set(["ff", "test", "http", "https"]);

export function isAttributeKey(key: string): boolean {
  return ATTRIBUTE_KEY_RE.test(key) && !NOT_ATTRIBUTE_KEYS.has(key);
}

export function isAttributeSegment(segment: string): boolean {
  return ATTRIBUTE_SEGMENT_RE.test(segment);
}

/** Whether an attribute round-trips through its token — only those are written. */
export function isAttribute(a: SpecAttribute): boolean {
  return (
    isAttributeKey(a.key) &&
    Array.isArray(a.names) &&
    a.names.every((n) => typeof n === "string" && isAttributeSegment(n)) &&
    typeof a.value === "string" &&
    isAttributeSegment(a.value)
  );
}

/** The token an attribute is written as. */
export function formatAttribute(a: SpecAttribute): string {
  return `[${[a.key, ...a.names, a.value].join(":")}]`;
}

/** The attribute a token holds — the whole string, `[` to `]` — or null. */
export function parseAttributeToken(token: string): SpecAttribute | null {
  ATTRIBUTE_TOKEN_RE.lastIndex = 0;
  const m = ATTRIBUTE_TOKEN_RE.exec(token);
  if (!m || m[0].length !== token.length) return null;
  const key = m[1]!;
  if (!isAttributeKey(key)) return null;
  const segments = m[2]!.slice(1).split(":");
  return { key, names: segments.slice(0, -1), value: segments.at(-1)! };
}

/**
 * The lines a list of attributes is written as: in list order, a new line
 * wherever the key changes. Attributes the token cannot carry are left out.
 */
export function formatAttributeLines(attributes: readonly SpecAttribute[]): string {
  const lines: string[][] = [];
  let key: string | undefined;
  for (const a of attributes) {
    if (!isAttribute(a)) continue;
    if (a.key !== key || lines.length === 0) lines.push([]);
    key = a.key;
    lines.at(-1)!.push(formatAttribute(a));
  }
  return lines.map((l) => l.join(" ")).join("\n");
}

/**
 * The feature flags and attributes a line of markdown holds, or null when it
 * is not a metadata line — one with nothing but `[ff:…]` and attribute
 * tokens on it. An `[ff:…]` token that is not a valid flag makes the whole
 * line text, as a malformed flag always did.
 */
export function parseMetadataTokens(
  line: string,
): { flags: FeatureFlag[]; attributes: SpecAttribute[] } | null {
  const lead = line.match(/^\s{0,3}/)![0].length;
  if (line.length > lead && /\s/.test(line[lead]!)) return null;
  const flags: FeatureFlag[] = [];
  const attributes: SpecAttribute[] = [];
  let at = lead;
  while (at < line.length) {
    FEATURE_FLAG_STICKY_RE.lastIndex = at;
    const flag = FEATURE_FLAG_STICKY_RE.exec(line);
    if (flag) {
      flags.push({ name: flag[1]!, on: flag[2]!.toLowerCase() === "on" });
      at = FEATURE_FLAG_STICKY_RE.lastIndex;
    } else {
      ATTRIBUTE_TOKEN_RE.lastIndex = at;
      const token = ATTRIBUTE_TOKEN_RE.exec(line);
      if (!token || !isAttributeKey(token[1]!)) return null;
      const segments = token[2]!.slice(1).split(":");
      attributes.push({ key: token[1]!, names: segments.slice(0, -1), value: segments.at(-1)! });
      at = ATTRIBUTE_TOKEN_RE.lastIndex;
    }
    while (at < line.length && /\s/.test(line[at]!)) at++;
  }
  if (flags.length === 0 && attributes.length === 0) return null;
  return { flags, attributes };
}

/** An attribute's identity — its key and names — as one string. */
export function attributeIdentity(a: SpecAttribute): string {
  return [a.key, ...a.names].join(":");
}

/**
 * Plain copies of attributes held in an Automerge document (it hands out
 * proxies); undefined when there are none.
 */
export function plainAttributes(
  attributes: readonly SpecAttribute[] | undefined,
): SpecAttribute[] | undefined {
  return attributes && attributes.length > 0
    ? attributes.map((a) => ({ key: a.key, names: [...a.names], value: a.value }))
    : undefined;
}

/** Identity of a list of attributes for change detection; none is the empty string. */
export function attributesKey(attributes: readonly SpecAttribute[] | undefined): string {
  return attributes && attributes.length > 0 ? attributes.map(formatAttribute).join(" ") : "";
}

/**
 * Append attributes, dropping exact duplicates. The same identity with
 * another value is kept: it is shown as a warning, not silently resolved.
 */
export function addAttributes(into: SpecAttribute[], more: readonly SpecAttribute[]): void {
  for (const a of more) {
    const token = formatAttribute(a);
    if (!into.some((b) => formatAttribute(b) === token)) into.push(a);
  }
}

/**
 * The project member a feature is assigned to (src/server/members.ts) is
 * written as one line under the feature's `# <name>` heading —
 * `**Assigned:** Ada Lovelace` — beside the external-link line, in either
 * order. Plain markdown, so GitHub renders it as bold text rather than
 * front-matter noise. The name is a member's name as `project-settings.yaml`
 * spells it; a name that is not in that file still parses and is kept, so a
 * hand edit or a member removed from the project loses nothing.
 */
const ASSIGNED_RE = /^\s{0,3}\*\*Assigned:\*\*\s*(.+?)\s*$/i;

/** The markdown line an assignment is written as. */
export function formatAssigned(assigned: string): string {
  return `**Assigned:** ${assigned}`;
}

/** The member name a line of markdown assigns, or null when it is not one. */
export function parseAssignedLine(line: string): string | null {
  const m = line.match(ASSIGNED_RE);
  if (!m) return null;
  return m[1]!.trim() || null;
}

/**
 * Authorship (specs/app/specs-authorship.feature.md) is written as two lines
 * under a feature's or a scenario's heading — `**Created by:** ada` and
 * `**Updated by:** grace` — beside the ticket link, in any order. Written
 * only while the data repo's project-settings.yaml asks for it
 * (`authors-in-markdown`); the Automerge document records them either way.
 */
const CREATED_BY_RE = /^\s{0,3}\*\*Created by:\*\*\s*(.+?)\s*$/i;
const UPDATED_BY_RE = /^\s{0,3}\*\*Updated by:\*\*\s*(.+?)\s*$/i;

/** The markdown line a creator is written as. */
export function formatCreatedBy(user: string): string {
  return `**Created by:** ${user}`;
}

/** The markdown line the last updater is written as. */
export function formatUpdatedBy(user: string): string {
  return `**Updated by:** ${user}`;
}

/** The creator a line of markdown names, or null when it is not one. */
export function parseCreatedByLine(line: string): string | null {
  return line.match(CREATED_BY_RE)?.[1]?.trim() || null;
}

/** The last updater a line of markdown names, or null when it is not one. */
export function parseUpdatedByLine(line: string): string | null {
  return line.match(UPDATED_BY_RE)?.[1]?.trim() || null;
}

/**
 * A task is finished or it is not (specs/app/tasks.feature.md), and that is
 * written as one more line under the heading — `**Status:** Done` — beside
 * the assignment, in either order. Only "Done" is ever written: a task still
 * to do carries no line at all, so nothing is added to a page until somebody
 * ticks it off, and a hand-written `**Status:** Blocked` is left where it is
 * as ordinary content rather than being swallowed and lost.
 */
const DONE_RE = /^\s{0,3}\*\*Status:\*\*\s*done\s*$/i;

/** The markdown line a finished page is marked with. */
export function formatDone(): string {
  return "**Status:** Done";
}

/** Whether a line of markdown is the done marker. */
export function parseDoneLine(line: string): boolean {
  return DONE_RE.test(line);
}

/**
 * An engineering notebook entry is an observation or a decision
 * (specs/app/engineering-notebook.feature.md). The kind is written as one
 * more metadata line under the heading, beside the author and the date; a
 * word that is neither reads as an observation, so a hand-written
 * `**Kind:** Note` degrades rather than being lost.
 */
export type EntryKind = "Observation" | "Decision";

const KIND_RE = /^\s{0,3}\*\*Kind:\*\*\s*(observation|decision)\s*$/i;

/** The markdown line an entry's kind is written as. */
export function formatKind(kind: EntryKind): string {
  return `**Kind:** ${kind}`;
}

/** The kind a line of markdown declares, or null when it is not one. */
export function parseKindLine(line: string): EntryKind | null {
  const m = line.match(KIND_RE);
  if (!m) return null;
  return m[1]!.toLowerCase() === "decision" ? "Decision" : "Observation";
}

/**
 * Who wrote a notebook entry: the identity that authors the app's commits to
 * the data repo (specs/user-info-settings.feature.md), written once when the
 * entry is created and shown rather than edited.
 */
const AUTHOR_RE = /^\s{0,3}\*\*Author:\*\*\s*(.+?)\s*$/i;

/** The markdown line an entry's author is written as. */
export function formatAuthor(author: string): string {
  return `**Author:** ${author}`;
}

/** The author a line of markdown names, or null when it is not one. */
export function parseAuthorLine(line: string): string | null {
  const m = line.match(AUTHOR_RE);
  if (!m) return null;
  return m[1]!.trim() || null;
}

/**
 * The day an entry was written, `yyyy-mm-dd`. It is also the prefix of the
 * entry's file name, so the folder reads in order on GitHub; the line is what
 * survives a rename of the file.
 */
const DATE_RE = /^\s{0,3}\*\*Date:\*\*\s*(\d{4}-\d{2}-\d{2})\s*$/i;

/** The markdown line an entry's date is written as. */
export function formatEntryDate(date: string): string {
  return `**Date:** ${date}`;
}

/** The date a line of markdown carries, or null when it is not one. */
export function parseEntryDateLine(line: string): string | null {
  return line.match(DATE_RE)?.[1] ?? null;
}

/**
 * A decision that replaces an earlier one, written as a markdown link to the
 * entry it supersedes: `**Supersedes:** [<title>](/notebook/<entry>)`. The
 * link's target is the earlier entry's file name without its folder and
 * suffix, which is what the deep link carries; the text is its title at the
 * time, kept as written so the sentence still reads after a rename.
 */
const SUPERSEDES_RE = /^\s{0,3}\*\*Supersedes:\*\*\s*\[(.+?)\]\(([^)\s]+)\)\s*$/i;

/** What one entry says about the entry it replaces. */
export interface Supersedes {
  /** The earlier entry's title, as it read when the link was made. */
  title: string;
  /** The earlier entry's url — `/notebook/<entry>`. */
  url: string;
}

/** The markdown line a supersession is written as. */
export function formatSupersedes(link: Supersedes): string {
  return `**Supersedes:** [${link.title}](${link.url})`;
}

/** The supersession a line of markdown declares, or null when it is not one. */
export function parseSupersedesLine(line: string): Supersedes | null {
  const m = line.match(SUPERSEDES_RE);
  if (!m) return null;
  const title = m[1]!.trim();
  const url = m[2]!.trim();
  return title && url ? { title, url } : null;
}

/**
 * Lift a page's metadata lines off the top of a text, without the ticket link
 * splitFeatureMeta also looks for. What a markdown page carries (parsePage):
 * the assignment and the done marker every page may have, and the author,
 * date, kind and supersession a notebook entry adds
 * (specs/app/engineering-notebook.feature.md). They may come in any order,
 * and anything else ends the metadata.
 */
export function splitPageMeta(text: string): {
  text: string;
  assigned?: string;
  estimate?: number;
  done?: boolean;
  author?: string;
  date?: string;
  kind?: EntryKind;
  supersedes?: Supersedes;
} {
  let rest = text;
  let assigned: string | undefined;
  let estimate: number | undefined;
  let done = false;
  let author: string | undefined;
  let date: string | undefined;
  let kind: EntryKind | undefined;
  let supersedes: Supersedes | undefined;
  // At most one line of each kind, so a pass per possible line settles them
  // whichever order they were written in (splitFeatureMeta).
  for (let pass = 0; pass < 7; pass++) {
    const lines = rest.split("\n");
    const at = lines.findIndex((line) => line.trim() !== "");
    if (at === -1) break;
    const line = lines[at]!;
    const nextAssigned = assigned === undefined ? parseAssignedLine(line) : null;
    const nextEstimate = estimate === undefined ? parseEstimateLine(line) : null;
    const nextAuthor = author === undefined ? parseAuthorLine(line) : null;
    const nextDate = date === undefined ? parseEntryDateLine(line) : null;
    const nextKind = kind === undefined ? parseKindLine(line) : null;
    const nextSupersedes = supersedes === undefined ? parseSupersedesLine(line) : null;
    if (nextAssigned) assigned = nextAssigned;
    else if (nextEstimate !== null) estimate = nextEstimate;
    else if (nextAuthor) author = nextAuthor;
    else if (nextDate) date = nextDate;
    else if (nextKind) kind = nextKind;
    else if (nextSupersedes) supersedes = nextSupersedes;
    else if (!done && parseDoneLine(line)) done = true;
    else break;
    rest = trimBlankLines(lines.slice(at + 1).join("\n"));
  }
  return {
    text: rest,
    ...(assigned ? { assigned } : {}),
    ...(estimate !== undefined ? { estimate } : {}),
    ...(done ? { done } : {}),
    ...(author ? { author } : {}),
    ...(date ? { date } : {}),
    ...(kind ? { kind } : {}),
    ...(supersedes ? { supersedes } : {}),
  };
}

/**
 * The negative marker (specs/ui/scenario-polarity.feature.md): a line of
 * nothing but `[negative]`. It has no `:` segment, so the attribute grammar
 * (parseMetadataTokens) never claims it, and a release from before the
 * marker reads it as the first line of the body.
 */
const NEGATIVE_LINE_RE = /^\s{0,3}\[negative\]\s*$/i;

/** Whether a line is the negative marker. */
export function parseNegativeLine(line: string): boolean {
  return NEGATIVE_LINE_RE.test(line);
}

/** The negative marker as serializeFeature writes it. */
export function formatNegative(): string {
  return "[negative]";
}

/**
 * Lift a feature's metadata lines — its feature flags and custom attributes,
 * its links, its assignment and its authorship — off the top of the
 * text under the `#` heading. They may come in any order, and anything else
 * ends the metadata: a line further down, or one with more on it, is
 * ordinary description.
 */
export function splitFeatureMeta(text: string): {
  text: string;
  links?: ExternalLink[];
  confluence?: ExternalLink;
  assigned?: string;
  createdBy?: string;
  updatedBy?: string;
  flags?: FeatureFlag[];
  attributes?: SpecAttribute[];
} {
  let rest = text;
  // The links, in written order: a feature takes any number of them (the
  // editor stops at MAX_FEATURE_TICKETS tickets), repeats dropped below.
  const links: ExternalLink[] = [];
  let confluence: ExternalLink | undefined;
  let assigned: string | undefined;
  let createdBy: string | undefined;
  let updatedBy: string | undefined;
  const flags: FeatureFlag[] = [];
  const attributes: SpecAttribute[] = [];
  // At most one line of each kind but flags, attributes and links, which may
  // take several lines, so the loop ends at the first line that is none of them.
  for (;;) {
    const lines = rest.split("\n");
    const at = lines.findIndex((line) => line.trim() !== "");
    if (at === -1) break;
    const line = lines[at]!;
    const nextTokens = parseMetadataTokens(line);
    // The Confluence page is taken once: a second such line is description.
    const nextLink = parseExternalLinkLine(line);
    const nextPage = nextLink !== null && isConfluenceLink(nextLink);
    const nextAssigned = assigned === undefined ? parseAssignedLine(line) : null;
    const nextCreated = createdBy === undefined ? parseCreatedByLine(line) : null;
    const nextUpdated = updatedBy === undefined ? parseUpdatedByLine(line) : null;
    if (nextTokens) {
      addFlags(flags, nextTokens.flags);
      addAttributes(attributes, nextTokens.attributes);
    } else if (nextLink && !nextPage) links.push(nextLink);
    else if (nextLink && confluence === undefined) confluence = nextLink;
    else if (nextAssigned) assigned = nextAssigned;
    else if (nextCreated) createdBy = nextCreated;
    else if (nextUpdated) updatedBy = nextUpdated;
    else break;
    rest = trimBlankLines(lines.slice(at + 1).join("\n"));
  }
  return {
    text: rest,
    ...(links.length ? { links: dedupeTicketLinks(links) } : {}),
    ...(confluence ? { confluence } : {}),
    ...(assigned ? { assigned } : {}),
    ...(createdBy ? { createdBy } : {}),
    ...(updatedBy ? { updatedBy } : {}),
    ...(flags.length > 0 ? { flags } : {}),
    ...(attributes.length > 0 ? { attributes } : {}),
  };
}

/**
 * Lift a scenario's metadata lines — its feature flags and custom
 * attributes, its negative marker, its links and its authorship — off the
 * top of its body, in any order; the rest is the body.
 */
export function splitScenarioMeta(text: string): {
  text: string;
  links?: ExternalLink[];
  createdBy?: string;
  updatedBy?: string;
  flags?: FeatureFlag[];
  attributes?: SpecAttribute[];
  negative?: true;
} {
  let rest = text;
  const links: ExternalLink[] = [];
  let createdBy: string | undefined;
  let updatedBy: string | undefined;
  let negative: true | undefined;
  const flags: FeatureFlag[] = [];
  const attributes: SpecAttribute[] = [];
  let lifted = false;
  for (;;) {
    const lines = rest.split("\n");
    const at = lines.findIndex((line) => line.trim() !== "");
    if (at === -1) break;
    const line = lines[at]!;
    const nextTokens = parseMetadataTokens(line);
    // One link per tool: a second is content, and so is a Confluence line,
    // which belongs to the feature.
    const parsed = parseExternalLinkLine(line);
    const nextLink =
      parsed && !isConfluenceLink(parsed) && !links.some((l) => sameLinkProgram(l.program, parsed.program))
        ? parsed
        : null;
    const nextCreated = createdBy === undefined ? parseCreatedByLine(line) : null;
    const nextUpdated = updatedBy === undefined ? parseUpdatedByLine(line) : null;
    // Taken once: a second marker is content.
    const nextNegative = negative === undefined && parseNegativeLine(line);
    if (nextTokens) {
      addFlags(flags, nextTokens.flags);
      addAttributes(attributes, nextTokens.attributes);
    } else if (nextLink) links.push(nextLink);
    else if (nextCreated) createdBy = nextCreated;
    else if (nextUpdated) updatedBy = nextUpdated;
    else if (nextNegative) negative = true;
    else break;
    lifted = true;
    rest = trimBlankLines(lines.slice(at + 1).join("\n"));
  }
  if (!lifted) return { text };
  return {
    text: rest,
    ...(links.length > 0 ? { links } : {}),
    ...(createdBy ? { createdBy } : {}),
    ...(updatedBy ? { updatedBy } : {}),
    ...(flags.length > 0 ? { flags } : {}),
    ...(attributes.length > 0 ? { attributes } : {}),
    ...(negative ? { negative } : {}),
  };
}

const FEATURE_RE = /^#\s+(.+?)\s*$/;
// Every heading form takes the optional `S<n>:` position prefix first, so
// the capture groups line up: 1 number, 2 name, 3 version, 4 status.
const SCENARIO_RE =
  /^##\s+(?:S([1-9]\d*):\s+)?(.+?)\s+@v([1-9]\d*)(?:\s+\[(implemented|published|proposed|saved|draft)\])?\s*$/;
/** Feature files written before the `@` version prefix: ``## <name> v1 [published]``. */
const LEGACY_PLAIN_SCENARIO_RE =
  /^##\s+(?:S([1-9]\d*):\s+)?(.+?)\s+v([1-9]\d*)(?:\s+\[(published|proposed|saved)\])?\s*$/;
/** Feature files written before the bracket syntax: ``## <name> `v1` `published` ``. */
const LEGACY_SCENARIO_RE =
  /^##\s+(?:S([1-9]\d*):\s+)?(.+?)\s+`v([1-9]\d*)`(?:\s+`(published|proposed|saved)`)?\s*$/;
const FENCE_RE = /^\s{0,3}(?:```|~~~)/;

interface HeadingMatch {
  /** The `S<n>:` position prefix, when the heading carries one. */
  number?: number;
  name: string;
  version: number;
  status: ScenarioStatus;
  /**
   * Whether the status was written as a chip. A chipless heading is a draft
   * too, but an explicit [draft] chip is a user's choice the save path keeps,
   * while a chipless draft is promoted to [proposed] on save.
   */
  explicit: boolean;
}

/**
 * Read a scenario heading in the current `@vN` syntax or either legacy one —
 * the un-prefixed `vN` version and the backtick chips. Both are read and
 * written back in the current syntax, so an old feature file normalizes the
 * first time it is saved. `saved` is the old name of the proposed state
 * (crud-feature.md "Feature file format").
 */
function matchScenario(line: string): HeadingMatch | null {
  const m =
    line.match(SCENARIO_RE) ??
    line.match(LEGACY_SCENARIO_RE) ??
    line.match(LEGACY_PLAIN_SCENARIO_RE);
  if (!m) return null;
  return {
    ...(m[1] === undefined ? {} : { number: Number(m[1]) }),
    name: m[2]!,
    version: Number(m[3]),
    status:
      m[4] === "published" || m[4] === "implemented"
        ? m[4]
        : m[4] === "proposed" || m[4] === "saved"
          ? "proposed"
          : "draft",
    explicit: m[4] !== undefined,
  };
}

/** A scenario heading as a text holds it, and the line it stands on. */
export interface ScenarioHeading {
  /** 1-based. */
  line: number;
  /** The `S<n>:` prefix as written, when there is one. */
  number?: number;
  name: string;
  version: number;
  status: ScenarioStatus;
  /** Whether the status was written as a chip; without one the heading is a draft. */
  explicit: boolean;
}

/**
 * Every scenario heading of a text in the order written, by the rules
 * parseFeature reads them with — a heading inside a code fence is content.
 * For whoever must say where a scenario is in its file
 * (specs/agents/mcp-server-for-specs.feature.md "Every answer says where it
 * came from").
 */
export function scenarioHeadings(text: string): ScenarioHeading[] {
  const found: ScenarioHeading[] = [];
  let inFence = false;
  text.split("\n").forEach((line, i) => {
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const m = matchScenario(line);
    if (m) found.push({ line: i + 1, ...m });
  });
  return found;
}

/** Whether a line opens or closes a code fence, as parseFeature reads it. */
export function isFenceLine(line: string): boolean {
  return FENCE_RE.test(line);
}

/**
 * The legacy canonical order (specs/ui/ui.feature.md): by name, then by
 * version. Scenarios keep the order of their file now, numbered by position
 * (`S<n>:`); parseFeature falls back to this order for a file written before
 * the numbers, and `serializeFeature({ numbers: false })` writes that legacy
 * form, so the drift pass can tell such a file from an edit.
 */
export function sortScenarios(scenarios: Scenario[]): Scenario[] {
  return [...scenarios].sort((a, b) => a.name.localeCompare(b.name) || a.version - b.version);
}

/**
 * Why a text is not a well-formed feature file, or null when it is
 * (crud-feature.md "Feature file format"): it opens with the
 * feature heading — `# ` followed by the feature name — and nothing above it,
 * and every code fence it opens is closed (unclosedFence). Reading stays
 * lenient (a file with no heading still lists, named after its stem); writing
 * does not, so a bug upstream cannot commit a broken file.
 */
export function featureTextError(text: string): string | null {
  const first = text.split("\n").find((line) => line.trim() !== "");
  if (first === undefined) return "the file is empty";
  if (!FEATURE_RE.test(first)) {
    if (/^#\s*$/.test(first)) return "the feature heading has no name";
    return `it must start with the feature heading "# <name>", not ${JSON.stringify(clip(first))}`;
  }
  const open = unclosedFence(text);
  if (open !== null) return `the code fence opened on line ${open} is never closed`;
  return null;
}

/**
 * The line (1-based) of a code fence that is still open at the end of the
 * text, or null when every fence is closed — by the same rule parseFeature
 * reads fences with (FENCE_RE toggles on every fence line).
 *
 * Text ending inside a fence is not a feature the app can safely absorb:
 * every `## …` heading after the open fence reads as fenced content, so the
 * scenarios under them are swallowed into the body above and reconcile would
 * delete them from the document as if the user had removed them. The editor
 * buffer passes through that state for a few keystrokes whenever a fence is
 * typed, which is how a transient typo once erased a proposed scenario.
 */
export function unclosedFence(text: string): number | null {
  let openedAt: number | null = null;
  text.split("\n").forEach((line, i) => {
    if (!FENCE_RE.test(line)) return;
    openedAt = openedAt === null ? i + 1 : null;
  });
  return openedAt;
}

/** Enough of a line to recognize it in an error message. */
function clip(line: string): string {
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
}

export function parseFeature(text: string): Feature {
  // A file names a stored image by its place in the repo; the app, by the
  // route that serves it (imageRefs.ts).
  text = toAppImageRefs(text);
  let name = "";
  const preamble: string[] = [];
  const scenarios: Scenario[] = [];
  let current: Scenario | null = null;
  const bodyLines: string[] = [];
  let inFence = false;
  // Whether the text is in the numbered form: then the file's order is the
  // scenarios' order. Any `S<n>:` prefix says so — the numbers themselves
  // are not trusted (a hand edit or a textual merge can leave them wrong or
  // doubled); position is — and so does an explicit [draft] chip, which no
  // file from before the numbers ever carried (the chip is the editor's wire
  // form, and a draft takes no number), so a text of drafts alone keeps its
  // order too.
  let numbered = false;

  const flush = () => {
    if (current) {
      const split = splitTests(trimBlankLines(bodyLines.join("\n")));
      const { text, links, createdBy, updatedBy, flags, attributes, negative } =
        splitScenarioMeta(split.body);
      current.body = text;
      current.tests = split.tests;
      if (negative) current.negative = true;
      if (flags) current.flags = flags;
      if (attributes) current.attributes = attributes;
      if (links) current.links = links;
      if (createdBy) current.createdBy = createdBy;
      if (updatedBy) current.updatedBy = updatedBy;
      scenarios.push(current);
      bodyLines.length = 0;
    }
  };

  for (const line of text.split("\n")) {
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
    } else if (!inFence) {
      const featureMatch = line.match(FEATURE_RE);
      if (featureMatch && !name && !current) {
        name = featureMatch[1]!;
        continue;
      }
      const scenarioMatch = matchScenario(line);
      if (scenarioMatch) {
        flush();
        if (scenarioMatch.number !== undefined) numbered = true;
        if (scenarioMatch.status === "draft" && scenarioMatch.explicit) numbered = true;
        current = {
          name: scenarioMatch.name,
          version: scenarioMatch.version,
          status: scenarioMatch.status,
          body: "",
          tests: [],
        };
        continue;
      }
    }
    if (current) bodyLines.push(line);
    else preamble.push(line);
  }
  flush();

  const { text: description, links, confluence, assigned, createdBy, updatedBy, flags, attributes } =
    splitFeatureMeta(trimBlankLines(preamble.join("\n")));
  const feature: Feature = {
    name,
    description,
    scenarios: numbered ? scenarios : sortScenarios(scenarios),
  };
  if (flags) feature.flags = flags;
  if (attributes) feature.attributes = attributes;
  if (links) feature.links = links;
  if (confluence) feature.confluence = confluence;
  if (assigned) feature.assigned = assigned;
  if (createdBy) feature.createdBy = createdBy;
  if (updatedBy) feature.updatedBy = updatedBy;
  return feature;
}

/**
 * Each scenario's number — `S1`, `S2`, … by position among the scenarios
 * the file holds (specs/ui/ui.feature.md "number scenarios") — or null for
 * a draft, which lives in the document only and has no place in the file.
 * Computed over the whole list, so a filtered view shows the same numbers.
 */
export function scenarioNumbers(scenarios: readonly Pick<Scenario, "status">[]): (number | null)[] {
  let n = 0;
  return scenarios.map((s) => (s.status === "draft" ? null : ++n));
}

function header(name: string, version: number, status: ScenarioStatus, number?: number): string {
  const prefix = number === undefined ? "" : `S${number}: `;
  return `## ${prefix}${name} @v${version} [${status}]`;
}

export interface SerializeOptions {
  /**
   * Whether the scenario headings carry their `S<n>:` position number
   * (default true), numbered 1..N in the order written. `false` writes the
   * legacy form — no numbers, scenarios in the legacy name-then-version
   * order — which only the projection check uses (project.ts isProjectionOf)
   * to recognize a file written before the numbers.
   */
  numbers?: boolean;
  /**
   * Whether the feature's and scenarios' links to other tools are written
   * (default true). The `.feature.md` projection passes the "Publish external
   * links" setting here; everything else — the editor wire format, the
   * conflict dialog — always carries the links.
   */
  links?: boolean;
  /**
   * Whether who created and last updated the feature and each scenario is
   * written (default true; specs/app/specs-authorship.feature.md). The
   * projection passes the data repo's `authors-in-markdown` setting.
   */
  authors?: boolean;
}

export function serializeFeature(
  feature: Feature,
  { links = true, authors = true, numbers = true }: SerializeOptions = {},
): string {
  const parts = [`# ${feature.name}`];
  if (feature.flags?.length) parts.push(formatFeatureFlags(feature.flags));
  const featureAttributes = formatAttributeLines(feature.attributes ?? []);
  if (featureAttributes) parts.push(featureAttributes);
  if (links && feature.links?.length) parts.push(formatLinkLines(feature.links));
  if (links && feature.confluence) parts.push(formatExternalLink(feature.confluence));
  if (feature.assigned) parts.push(formatAssigned(feature.assigned));
  if (authors && feature.createdBy) parts.push(formatCreatedBy(feature.createdBy));
  if (authors && feature.updatedBy) parts.push(formatUpdatedBy(feature.updatedBy));
  if (feature.description) parts.push(feature.description);
  const scenarios = numbers ? feature.scenarios : sortScenarios(feature.scenarios);
  // A draft has no place in the file, so it takes no number — the editor's
  // wire form numbers its scenarios as the file and the cards do.
  let position = 0;
  for (const s of scenarios) {
    const number = numbers && s.status !== "draft" ? ++position : undefined;
    const chunks = [header(s.name, s.version, s.status, number)];
    // The negative marker leads the metadata (specs/ui/scenario-polarity.feature.md).
    if (s.negative) chunks.push(formatNegative());
    if (s.flags?.length) chunks.push(formatFeatureFlags(s.flags));
    const attributes = formatAttributeLines(s.attributes ?? []);
    if (attributes) chunks.push(attributes);
    if (links && s.links?.length) chunks.push(formatLinkLines(s.links));
    if (authors && s.createdBy) chunks.push(formatCreatedBy(s.createdBy));
    if (authors && s.updatedBy) chunks.push(formatUpdatedBy(s.updatedBy));
    if (s.body) chunks.push(s.body);
    if (s.tests.length > 0) chunks.push(testsLines(s.tests));
    parts.push(chunks.join("\n\n"));
  }
  // Stored images go out by their path in the repo, which GitHub shows when
  // it renders the file (imageRefs.ts); parseFeature reads them back.
  return toFileImageRefs(parts.join("\n\n") + "\n");
}

/** Identity of one scenario inside a feature file: heading name + version. */
export interface ScenarioPick {
  name: string;
  version: number;
}

/**
 * A scenario the editor is saving or publishing: its heading identity, plus
 * the document's id for it when the editor holds one (`Scenario.id`). The id
 * is what keeps the scenario one scenario through a rename — the document
 * renames that entry rather than filing the new name as a second scenario
 * (specs/editor/editor-autosave.feature.md "Autosave Never Adds the Same
 * Scenario Twice"), which matters most for a draft: the file never held it, so
 * a save that leaves it out removes nothing
 * (specs/datastore/automerge-store.feature.md "draft scenarios live in the
 * document only").
 */
export interface ScenarioTarget extends ScenarioPick {
  id?: string;
}

/**
 * Serialize just the picked scenarios of a feature file — the heading and
 * description stay, every unpicked scenario drops out
 * (specs/agents/claude.feature.md: a code gen session can take a whole spec or
 * a subset of its scenarios). Throws when a pick names a scenario the file
 * doesn't have, so a stale client selection fails loudly instead of running
 * Claude over less than the user chose.
 */
export function extractScenarios(text: string, picks: ScenarioPick[]): string {
  const feature = parseFeature(text);
  const key = (s: ScenarioPick) => `${s.name}@v${s.version}`;
  const have = new Set(feature.scenarios.map(key));
  for (const pick of picks) {
    if (!have.has(key(pick))) {
      throw new Error(`scenario not found: ${pick.name} @v${pick.version}`);
    }
  }
  const wanted = new Set(picks.map(key));
  return serializeFeature({
    ...feature,
    scenarios: feature.scenarios.filter((s) => wanted.has(key(s))),
  });
}

/**
 * A feature file's text without its test links — what a coding session is
 * handed (src/server/agent.ts buildSessionPrompt): the links say which tests
 * automate a scenario, which is the app's bookkeeping, not part of what to
 * build. Every scenario's `[test: … ]` lines and legacy `### Tests` table
 * go, and so does a `[test: … ]` token inside a rule's own line; the words
 * around it stay. Fenced code is content and is left alone. A text with no
 * test link comes back as it is.
 */
export function withoutTestLinks(text: string): string {
  const feature = parseFeature(text);
  const linked = feature.scenarios.some((s) => s.tests.length > 0);
  const base = linked
    ? serializeFeature({ ...feature, scenarios: feature.scenarios.map((s) => ({ ...s, tests: [] })) })
    : text;
  // Not the shared global pattern: its `test` would remember where it stopped.
  if (!new RegExp(TEST_TOKEN).test(base)) return base;
  let inFence = false;
  return base
    .split("\n")
    .map((line) => {
      if (FENCE_RE.test(line)) {
        inFence = !inFence;
        return line;
      }
      return inFence ? line : line.replace(TEST_REF_RE, "").replace(/[ \t]+$/, "");
    })
    .join("\n");
}

/**
 * Rewrite the feature's `# <name>` heading — its display name — leaving the
 * rest of the text untouched (specs/ui/ui.feature.md "Main page": the Edit link
 * edits the feature name, not the file name). Only the first `#` heading
 * before any scenario and outside fenced code blocks is the name; a file
 * without one gets a heading inserted at the top.
 */
export function renameFeatureName(text: string, name: string): string {
  const lines = text.split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (matchScenario(line)) break;
    if (FEATURE_RE.test(line)) {
      lines[i] = `# ${name}`;
      return lines.join("\n");
    }
  }
  const body = text.replace(/^\n+/, "");
  return body ? `# ${name}\n\n${body}` : `# ${name}\n`;
}

/**
 * Rewrite every scenario heading's status chip with the value chosen by
 * `next`. Works on the raw text line-by-line so body content that doesn't fit
 * the parse model survives untouched, and headings inside fenced code blocks
 * are left alone. Legacy headings are normalized to the `@vN` and bracket
 * syntax, and old [saved] chips to [proposed].
 */
function rewriteHeaders(text: string, next: (m: HeadingMatch) => ScenarioStatus): string {
  let inFence = false;
  return text
    .split("\n")
    .map((line) => {
      if (FENCE_RE.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      const m = matchScenario(line);
      if (!m) return line;
      // The position prefix is kept as it is: the write that follows
      // renumbers, and until then the text keeps its order.
      return header(m.name, m.version, next(m), m.number);
    })
    .join("\n");
}

/**
 * Mark every scenario heading as published: a [proposed] chip is upgraded and
 * [published] and [implemented] headings stay as they are. An explicit [draft] chip is
 * the user's choice to keep the scenario out of the feature file, so a
 * whole-feature publish leaves it alone — a draft publishes only through
 * markScenarioPublished, an explicit action on that one scenario.
 */
export function markPublished(text: string): string {
  return rewriteHeaders(text, (m) =>
    (m.status === "draft" && m.explicit) || m.status === "implemented" ? m.status : "published",
  );
}

/**
 * Mark one scenario (by name and version) as published, leaving every other
 * heading untouched (crud-feature.md "publish each scenario
 * individually") — or as implemented, when the person publishing it has
 * tested it already (specs/domain/specification-states.feature.md). One
 * already [implemented] is past publishing and stays so.
 */
export function markScenarioPublished(
  text: string,
  name: string,
  version: number,
  as: PublishedStatus = "published",
): string {
  return rewriteHeaders(text, (m) =>
    m.name === name && m.version === version && m.status !== "implemented" ? as : m.status,
  );
}

/**
 * Mark every unmarked scenario heading with a [proposed] chip
 * (crud-feature.md, "Scenario is automatically saved locally and
 * pushed to GitHub"). Headings with a later status are untouched, and
 * so is an explicit [draft] chip — that is the editor asking for the scenario
 * to stay a draft, stored in the document and kept out of the file.
 */
export function markProposed(text: string): string {
  return rewriteHeaders(text, (m) =>
    m.status === "draft" && !m.explicit ? "proposed" : m.status,
  );
}

// Markdown pages (specs/app/roadmap.feature.md, specs/app/tasks.feature.md)
// are the data repo's other kind of markdown: regular files in the special
// `roadmap/` and `tasks/` folders, with no scenarios in them. Like a feature,
// a page may carry the project member it is assigned to on an `**Assigned:**`
// line under its heading — which, with the `**Status:** Done` line a finished
// task is ticked off with, is all a task needs to be a task; everything else
// is free markdown, kept as written.

/** A markdown page: its heading, its state, and its markdown. */
export interface MarkdownPage {
  /** The `# <name>` heading, or "" for a file that opens without one. */
  name: string;
  /** Everything below the heading and the metadata lines. */
  body: string;
  /** Name of the project member the document is assigned to, if any. */
  assigned?: string;
  /** How long a task is estimated to take, in minutes — what its Add to
      calendar button writes (tasks.feature.md, src/server/estimate.ts). */
  estimate?: number;
  /** Whether the page is finished — a task's Done (tasks.feature.md). */
  done?: boolean;
  /**
   * Who wrote a notebook entry
   * (specs/app/engineering-notebook.feature.md). Absent on a roadmap page or
   * a task, and on an entry dropped into the folder by hand.
   */
  author?: string;
  /** The day a notebook entry was written, `yyyy-mm-dd`. */
  date?: string;
  /** Whether a notebook entry is an observation or a decision. */
  kind?: EntryKind;
  /** The earlier decision a notebook entry replaces, if any. */
  supersedes?: Supersedes;
}

const PAGE_HEADING_RE = /^#\s+(.+?)\s*$/;

/**
 * Read a markdown page. A leading `# <name>` heading is the name; the
 * `**Assigned:** <name>` and `**Status:** Done` lines right under it are its
 * metadata. A file that starts with none of them is all body — a plain markdown file must survive the
 * round trip unchanged apart from its surrounding blank lines.
 */
export function parsePage(text: string): MarkdownPage {
  // As in a feature: the file's `/.images/…` is the app's `/api/images/…` (imageRefs.ts).
  text = toAppImageRefs(text);
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.trim() !== "");
  const heading = at === -1 ? null : lines[at]!.match(PAGE_HEADING_RE);
  const rest = trimBlankLines(heading ? lines.slice(at + 1).join("\n") : text);
  const { text: body, assigned, estimate, done, author, date, kind, supersedes } =
    splitPageMeta(rest);
  return {
    name: heading ? heading[1]! : "",
    body,
    ...(assigned ? { assigned } : {}),
    ...(estimate !== undefined ? { estimate } : {}),
    ...(done ? { done: true } : {}),
    ...(author ? { author } : {}),
    ...(date ? { date } : {}),
    ...(kind ? { kind } : {}),
    ...(supersedes ? { supersedes } : {}),
  };
}

/**
 * The markdown a page is written as — the shape parsePage reads. A notebook
 * entry's lines come in a fixed order — author, date, kind, then the
 * supersession under it (specs/app/engineering-notebook.feature.md) — so the
 * projection is deterministic however the file was written by hand.
 */
export function serializePage(doc: MarkdownPage): string {
  const parts: string[] = [];
  if (doc.name) parts.push(`# ${doc.name}`);
  if (doc.assigned) parts.push(formatAssigned(doc.assigned));
  if (doc.estimate) parts.push(formatEstimateLine(doc.estimate));
  if (doc.author) parts.push(formatAuthor(doc.author));
  if (doc.date) parts.push(formatEntryDate(doc.date));
  if (doc.kind) parts.push(formatKind(doc.kind));
  if (doc.supersedes) parts.push(formatSupersedes(doc.supersedes));
  if (doc.done) parts.push(formatDone());
  if (doc.body) parts.push(doc.body);
  return parts.length === 0 ? "" : toFileImageRefs(parts.join("\n\n") + "\n");
}
