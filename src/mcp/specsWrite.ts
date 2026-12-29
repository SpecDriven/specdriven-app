// What the specs MCP server writes
// (specs/agents/mcp-server-for-specs.feature.md "Propose a scenario", "Start
// a new feature", "Link a test to a scenario", "Check a spec before saving
// it"): each write tool as a function from a feature file's text to the
// text it becomes, in the app's canonical form — the parser reads the file,
// the change is made on what it read, and the app's own serializer writes it
// back. Every scenario written is [proposed], and a published one is never
// touched but for its test links. Pure: src/mcp/specsStore.ts does the
// writing, and the app takes the file in as it takes any edit made on disk.

import {
  featureTextError,
  formatTestRef,
  isFenceLine,
  isPublishedStatus,
  isTestLink,
  isTestName,
  parseAttributeToken,
  parseExternalLinkLine,
  parseFeature,
  parseFeatureFlagsLine,
  parseTestRef,
  scenarioHeadings,
  serializeFeature,
  slugify,
  testLine,
  trimBlankLines,
  unclosedFence,
  type ExternalLink,
  type Feature,
  type FeatureFlag,
  type Scenario,
  type SpecAttribute,
} from "../server/parser";
import { withLinkOfProgram } from "../server/programLinks";
import { SPECS_FOLDER } from "../server/walk";
import { ToolError } from "./toolText";
import { testFileUrl } from "./specsModel";

const quote = (text: string) => `"${text}"`;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Only [proposed] is ever written: a call that asks for another status is refused. */
export function refuseStatus(status: string | undefined): void {
  if (status === undefined || status.trim().toLowerCase().replace(/^\[|\]$/g, "") === "proposed") return;
  throw new ToolError(
    `A tool writes [proposed] scenarios only, not [${status.trim().replace(/^\[|\]$/g, "")}]: publishing is a person's act in the app, and so is marking a scenario implemented.`,
  );
}

/**
 * The feature a text holds, ready to change: read as the app reads it, with
 * a heading that carries no status chip promoted to [proposed], as the app's
 * own save does — the serializer would write it a [draft] chip, and a draft
 * has no place in a file.
 */
function editable(text: string): Feature {
  const feature = parseFeature(text);
  const chipless = new Set(scenarioHeadings(text).filter((h) => h.status === "draft" && !h.explicit).map((h) => `${h.name}@v${h.version}`));
  for (const s of feature.scenarios) if (s.status === "draft" && chipless.has(`${s.name}@v${s.version}`)) s.status = "proposed";
  return feature;
}

/** The file a feature is written as; a text the app would not take is a bug here, not a file. */
function written(feature: Feature): string {
  const text = serializeFeature(feature);
  const error = featureTextError(text);
  if (error) throw new ToolError(`The file would not be a feature file (${error}); nothing was written.`);
  return text;
}

// ------------------------------------------------------- propose_scenario

export interface ProposeArgs {
  name: string;
  body: string;
  /** The ticket tracking it, as its file line: `[Jira:BIL-42](https://…)`. */
  ticket?: string;
  /** `new-checkout:on`, `card-v2:off`. */
  flags?: string[];
  /** `br:young-driver-surcharge:on`. */
  attributes?: string[];
  negative?: boolean;
  /** The scenario the new one follows: its name. Without it, the end of the file. */
  after?: string;
  status?: string;
}

export interface Proposed {
  text: string;
  name: string;
  version: number;
  /** A first version, the next version of a published scenario, or a proposed one reworded. */
  outcome: "added" | "versioned" | "reworded";
}

/** The scenario name a call gave, or the refusal that says what a name may be. */
function scenarioName(given: string): string {
  const name = oneLine(given);
  if (!name) throw new ToolError("Pass name: the scenario's name, one line.");
  if (/^S[1-9]\d*:\s/.test(name)) {
    throw new ToolError(`Leave the number out of the name (${quote(name)}): S<n> is the scenario's position, and the file is renumbered on every write.`);
  }
  if (/@v\d+(\s*\[\w+\])?$/.test(name) || /\[(proposed|published|implemented|draft)\]$/i.test(name)) {
    throw new ToolError(`Leave the version and the status out of the name (${quote(name)}): the tool writes them.`);
  }
  const back = scenarioHeadings(`## S1: ${name} @v1 [proposed]`);
  if (back.length !== 1 || back[0]!.name !== name) {
    throw new ToolError(`${quote(name)} cannot be a scenario name: a heading cannot carry it.`);
  }
  return name;
}

function flagsOf(given: readonly string[] | undefined): FeatureFlag[] | undefined {
  if (!given?.length) return undefined;
  return given.map((raw) => {
    const token = raw.trim().replace(/^\[?(ff:)?/i, "[ff:").replace(/\]?$/, "]");
    const flags = parseFeatureFlagsLine(token);
    if (flags?.length !== 1) throw new ToolError(`${quote(raw)} is not a feature flag: write name:on or name:off.`);
    return flags[0]!;
  });
}

function attributesOf(given: readonly string[] | undefined): SpecAttribute[] | undefined {
  if (!given?.length) return undefined;
  return given.map((raw) => {
    const attribute = parseAttributeToken(`[${raw.trim().replace(/^\[|\]$/g, "")}]`);
    if (!attribute) throw new ToolError(`${quote(raw)} is not a custom attribute: write key:name:value, the key lower case.`);
    return attribute;
  });
}

/**
 * Add a scenario to a feature's text: `@v1` at the end, or after the
 * scenario `after` names; the next version right after a published one of
 * the same name, which is left as it is; a proposed one of that name
 * reworded in place.
 */
export function proposeScenario(text: string, args: ProposeArgs): Proposed {
  refuseStatus(args.status);
  const name = scenarioName(args.name);
  const body = trimBlankLines(args.body ?? "");
  if (!body) throw new ToolError("Pass body: the scenario's steps, as markdown.");
  const probe = `# probe\n\n## S1: ${name} @v1 [proposed]\n\n${body}\n`;
  const open = unclosedFence(probe);
  if (open !== null) throw new ToolError(`The code fence opened on line ${open - 4} of the body is never closed.`);
  const read = parseFeature(probe).scenarios;
  if (read.length !== 1) {
    const extra = scenarioHeadings(probe)[1];
    throw new ToolError(
      `The body holds a scenario heading${extra ? ` (${quote(`${extra.name} @v${extra.version}`)})` : ""}: one scenario to a call.`,
    );
  }
  // The body as the app reads one: its test lines and metadata lines lifted.
  const scenario: Scenario = { ...read[0]!, name, status: "proposed" };
  if (args.negative !== undefined) {
    if (args.negative) scenario.negative = true;
    else delete scenario.negative;
  }
  const flags = flagsOf(args.flags);
  if (flags) scenario.flags = flags;
  const attributes = attributesOf(args.attributes);
  if (attributes) scenario.attributes = attributes;
  let ticket: ExternalLink | undefined;
  if (args.ticket !== undefined) {
    const link = parseExternalLinkLine(args.ticket.trim());
    if (!link) throw new ToolError(`${quote(args.ticket)} is not a ticket link: write [Jira:ABC-123](https://…).`);
    ticket = link;
  }
  // The links the call brings; the scenario takes one per tool.
  const linked = (before: ExternalLink[]) => {
    const brought = [...(scenario.links ?? []), ...(ticket ? [ticket] : [])];
    const next = brought.reduce<Scenario>((s, l) => withLinkOfProgram(s, l.program, l), { ...scenario, links: before });
    const { links: _links, ...rest } = next;
    return next.links?.length ? { ...rest, links: next.links } : rest;
  };

  const feature = editable(text);
  const list = feature.scenarios;
  const same = list.filter((s) => s.name === name);
  if (same.length === 0) {
    let at = list.length;
    if (args.after !== undefined) {
      const after = oneLine(args.after).replace(/^S[1-9]\d*:\s+/i, "");
      const numbered = args.after.trim().match(/^S([1-9]\d*)$/i);
      const kept = list.filter((s) => s.status !== "draft");
      const target = numbered ? kept[Number(numbered[1]) - 1]?.name : list.find((s) => s.name === after || slugify(s.name) === slugify(after))?.name;
      if (target === undefined) throw new ToolError(`No scenario ${quote(args.after)} to put it after.`);
      at = list.findLastIndex((s) => s.name === target) + 1;
    }
    list.splice(at, 0, { ...linked([]), version: 1 });
    return { text: written(feature), name, version: 1, outcome: "added" };
  }
  const newest = same.reduce((a, b) => (b.version > a.version ? b : a));
  if (isPublishedStatus(newest.status)) {
    const version = newest.version + 1;
    list.splice(list.findLastIndex((s) => s.name === name) + 1, 0, { ...linked([]), version });
    return { text: written(feature), name, version, outcome: "versioned" };
  }
  // Still proposed: the same version, said again. Its test links stay.
  const tests = [...newest.tests];
  for (const t of scenario.tests) if (!tests.includes(t)) tests.push(t);
  const kept = { createdBy: newest.createdBy, updatedBy: newest.updatedBy };
  list[list.indexOf(newest)] = {
    // What the call does not carry stays as the file has it.
    ...(newest.negative && args.negative === undefined ? { negative: true as const } : {}),
    ...(newest.flags && !flags ? { flags: newest.flags } : {}),
    ...(newest.attributes && !attributes ? { attributes: newest.attributes } : {}),
    ...(kept.createdBy ? { createdBy: kept.createdBy } : {}),
    ...(kept.updatedBy ? { updatedBy: kept.updatedBy } : {}),
    ...linked(newest.links ?? []),
    version: newest.version,
    tests,
  };
  return { text: written(feature), name, version: newest.version, outcome: "reworded" };
}

// --------------------------------------------------------- create_feature

export interface NewFeature {
  fileName: string;
  name: string;
  text: string;
}

/**
 * The file a new feature is: `specs/<folder>/<slug of the name>.feature.md`,
 * the name as its heading and the description under it. The folder's
 * segments are slugified as the app slugifies them, and a leading `specs/`
 * is taken, not doubled.
 */
export function newFeature(args: { folder?: string; name: string; description?: string }): NewFeature {
  const name = oneLine(args.name).replace(/^#+\s*/, "");
  const slug = slugify(name);
  if (!name || !slug) throw new ToolError("Pass name: the feature's name, with at least a letter or a digit in it.");
  const segments = (args.folder ?? "").split("/").map(slugify).filter(Boolean);
  if (segments[0] === SPECS_FOLDER) segments.shift();
  const fileName = [SPECS_FOLDER, ...segments, `${slug}.feature.md`].join("/");
  const description = trimBlankLines(args.description ?? "");
  const probe = `# ${name}\n${description ? `\n${description}\n` : ""}`;
  const open = unclosedFence(probe);
  if (open !== null) throw new ToolError(`The code fence opened on line ${open - 2} of the description is never closed.`);
  const read = parseFeature(probe);
  if (read.name !== name) throw new ToolError(`${quote(name)} cannot be a feature name: a heading cannot carry it.`);
  if (read.scenarios.length > 0) {
    throw new ToolError("A description cannot hold scenario headings: create the feature, then add each scenario with propose_scenario.");
  }
  return { fileName, name, text: written(read) };
}

// -------------------------------------------------------------- link_test

export interface Linked {
  text: string;
  /** Added, moved to another line, or there already. */
  outcome: "added" | "moved" | "same";
  /** The line the link named before it moved. */
  from?: number | null;
  ref: string;
}

/**
 * Link a test to one version of a scenario: `[test: <name> : <url>#L<n> ]`
 * at the end of its body. The same test linked again — its file and its
 * name — moves its line. A published scenario takes a link as a proposed
 * one does: the links are apart from its body.
 */
export function linkTest(text: string, scenario: { name: string; version: number }, test: { name: string; url: string }): Linked {
  const url = test.url.trim();
  const name = oneLine(test.name);
  if (!isTestLink(url)) throw new ToolError(`${quote(url)} is not a GitHub url: a test link is the test's file on GitHub, https://github.com/<org>/<repo>/blob/<branch>/<file>#L<line>.`);
  if (testLine(url) === null) throw new ToolError(`${quote(url)} has no line: end it with #L<line>, the line the test starts on.`);
  if (!isTestName(name)) {
    throw new ToolError(`${quote(test.name)} cannot be a test's name in a link: it must be one line with no ":" and no "]" in it.`);
  }
  const feature = editable(text);
  const target = feature.scenarios.find((s) => s.name === scenario.name && s.version === scenario.version);
  if (!target) throw new ToolError(`No scenario ${quote(`${scenario.name} @v${scenario.version}`)} in the file.`);
  const ref = formatTestRef({ name, url });
  const at = target.tests.findIndex((t) => {
    const have = parseTestRef(t);
    return testFileUrl(have.url) === testFileUrl(url) && (have.name ?? "") === name;
  });
  if (at === -1) {
    target.tests.push(ref);
    return { text: written(feature), outcome: "added", ref };
  }
  if (target.tests[at] === ref) return { text, outcome: "same", ref };
  const from = testLine(parseTestRef(target.tests[at]!).url);
  target.tests[at] = ref;
  return { text: written(feature), outcome: "moved", from, ref };
}

// ---------------------------------------------------------- validate_spec

export interface SpecProblem {
  /** 1-based; absent for a problem of the whole file. */
  line?: number;
  message: string;
}

export interface Validation {
  problems: SpecProblem[];
  /** What is not wrong but will not stay as written. */
  notes: string[];
  /** How many scenario headings were read. */
  scenarios: number;
}

const clip = (line: string) => (line.length > 70 ? `${line.slice(0, 70)}…` : line);

/** Why a `##` line that looks like a scenario heading is not one. */
function whyNotAHeading(line: string): string | null {
  const indented = /^[ \t]+##\s/.test(line);
  const text = line.trim();
  if (!/^##\s/.test(text)) return null;
  const chip = text.match(/\[([A-Za-z]+)\]/);
  const versioned = /@v\d+/.test(text);
  const looksLikeOne = versioned || /^##\s+S\d+:/.test(text) || (chip !== null && /^(proposed|published|implemented|draft|saved)$/i.test(chip[1]!));
  if (!looksLikeOne) return null;
  if (indented) return "it is indented: a scenario heading starts at the first column";
  if (!versioned) return "it has no version: write @v1 before the status";
  if (/@v0\d*(\s|$)/.test(text)) return "its version must be a positive whole number with no leading zero: @v1, @v2";
  const tail = text.slice(text.search(/@v\d+/)).replace(/^@v\d+/, "").trim();
  if (tail === "") return "it does not read as ## S<n>: <name> @v<N> [proposed]";
  const status = tail.match(/^\[([^\]]*)\](.*)$/);
  if (!status) return `${quote(clip(tail))} stands after the version where only the status may: [proposed]`;
  if (status[2]!.trim() !== "") return `${quote(clip(status[2]!.trim()))} stands after the status: nothing may follow it`;
  if (!/^(implemented|published|proposed|draft|saved)$/.test(status[1]!)) {
    return /^(implemented|published|proposed|draft)$/i.test(status[1]!) ? "the status is written in lower case: [proposed]" : `[${status[1]}] is not a status: write [proposed]`;
  }
  return "it does not read as ## S<n>: <name> @v<N> [proposed]";
}

/**
 * What is wrong with a feature file's text, against the copy it had before
 * (`before`: the committed file, or null when there is none to compare
 * with). Reads only.
 */
export function validateSpec(text: string, before: string | null): Validation {
  const problems: SpecProblem[] = [];
  const notes: string[] = [];
  const lines = text.split("\n");

  const whole = featureTextError(text);
  const open = unclosedFence(text);
  if (whole && open === null) problems.push({ line: 1, message: `Not a feature file: ${whole}.` });
  if (open !== null) {
    problems.push({ line: open, message: "This code fence is never closed: every heading after it reads as fenced text, so the scenarios under them disappear." });
  }

  let inFence = false;
  lines.forEach((line, i) => {
    if (isFenceLine(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence || scenarioHeadings(line).length) return;
    const why = whyNotAHeading(line);
    if (why) problems.push({ line: i + 1, message: `\`${clip(line.trim())}\` reads as a scenario heading but will not parse: ${why}.` });
  });

  const headings = scenarioHeadings(text);
  const earlier = before === null ? null : parseFeature(before);
  const was = new Map((earlier?.scenarios ?? []).map((s) => [`${s.name}@v${s.version}`, s]));
  const seen = new Map<string, number>();
  for (const h of headings) {
    const id = `${h.name}@v${h.version}`;
    const title = quote(`${h.name} @v${h.version}`);
    const first = seen.get(id);
    if (first !== undefined) problems.push({ line: h.line, message: `Two scenarios are ${title}: line ${first} has the same name and version.` });
    else seen.set(id, h.line);
    if (h.status === "draft") {
      problems.push({
        line: h.line,
        message: h.explicit
          ? `${title} is [draft]: a draft is not kept in a file. Write [proposed].`
          : `${title} has no status: the app reads it as a draft and leaves it out of the file. Write [proposed].`,
      });
    }
    const old = was.get(id);
    if (h.status === "implemented" && old?.status !== "implemented") {
      const keep = old?.status === "published" ? "[published]" : "[proposed]";
      problems.push({
        line: h.line,
        message: `${title} is [implemented], which ${earlier ? "the file did not have before" : "there is no earlier copy of the file to vouch for"}: marking a scenario implemented is a person's act in the app, after testing it. Write ${keep}.`,
      });
    } else if (old?.status === "implemented" && h.status === "published") {
      problems.push({ line: h.line, message: `${title} was [implemented]: taking that back is a person's act in the app. Write [implemented].` });
    }
    if (h.status === "published" && !(old && isPublishedStatus(old.status))) {
      problems.push({
        line: h.line,
        message: `${title} is [published], which ${earlier ? "the file did not have before" : "there is no earlier copy of the file to vouch for"}: publishing is a person's act in the app. Write [proposed].`,
      });
    }
  }

  // A published scenario's body is immutable, and it does not go away.
  if (earlier) {
    const now = new Map(parseFeature(text).scenarios.map((s) => [`${s.name}@v${s.version}`, s]));
    for (const [id, old] of was) {
      if (!isPublishedStatus(old.status)) continue;
      const title = quote(`${old.name} @v${old.version}`);
      const current = now.get(id);
      const line = headings.find((h) => `${h.name}@v${h.version}` === id)?.line;
      if (!current) problems.push({ message: `The published scenario ${title} is gone: a published scenario is not removed by hand.` });
      else if (trimBlankLines(current.body) !== trimBlankLines(old.body)) {
        problems.push({
          ...(line ? { line } : {}),
          message: `The body of the published scenario ${title} differs from the committed one: a published body never changes. Put the new behaviour in ${quote(`${old.name} @v${old.version + 1}`)} [proposed] after it.`,
        });
      }
    }
  }

  const kept = headings.filter((h) => h.status !== "draft");
  if (kept.length > 0 && kept.every((h) => h.number === undefined)) {
    notes.push("No heading carries its number (S1:, S2:, …): the app sorts such a file by scenario name on its first write.");
  } else {
    const off = kept.find((h, i) => h.number !== i + 1);
    if (off) notes.push(`The scenarios are not numbered 1 to ${kept.length} in file order (line ${off.line}): the app renumbers them by position on its next write.`);
  }
  if (before === null) notes.push("There is no committed copy of this file, so nothing here was compared with an earlier one.");
  return { problems: problems.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)), notes, scenarios: headings.length };
}

/** A validation as the tool answers it. */
export function validationText(where: string, v: Validation): string {
  const notes = v.notes.length ? `\n\nNotes:\n${v.notes.map((n) => `- ${n}`).join("\n")}` : "";
  const read = `${v.scenarios} scenario${v.scenarios === 1 ? "" : "s"} read`;
  if (v.problems.length === 0) return `No problems in ${where}: ${read}. Nothing was written.${notes}`;
  const list = v.problems.map((p) => `- ${p.line ? `line ${p.line}: ` : ""}${p.message}`).join("\n");
  return `${v.problems.length} problem${v.problems.length === 1 ? "" : "s"} in ${where} (${read}):\n${list}\n\nNothing was written.${notes}`;
}
