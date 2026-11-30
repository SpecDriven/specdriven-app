// A feature drafted from code (specs/app/extract-specs-from-code.feature.md
// "Features are drafted as proposed scenarios naming their source files"):
// what the agent is asked — once per batch of a folder's files, in one turn
// with no tools — the answer it is held to, and the `.feature.md` its
// answer becomes. Every scenario is written `[proposed]`: what the code
// does today is a claim about intent for a person to read, correct and
// publish, not a fact the app asserts.
//
// The agent's answer is checked the same way whichever agent gave it: one
// that keeps to a schema and one that only read it in words both pass
// through draftFromResult.
//
// Pure, but for the type of an agent's result.

import type { OneShotResult } from "../plugins/host/agents";
import { DEFAULT_SCENARIO_LIMIT, draftSystemPrompt } from "./intentDraftPrompt";
import { cleanName } from "./jiraWikiImport";
import { safeMarkdown } from "./openspecImport";
import { unclosedFence } from "./parser";

/** How many source files a scenario names on its last line before "and N more". */
const MAX_NAMED_FILES = 6;

export { DEFAULT_SCENARIO_LIMIT };

/** The system prompt with the built-in writing instructions; a run whose prompt was edited asks draftSystemPrompt. */
export const DRAFT_SYSTEM_PROMPT = draftSystemPrompt();

/** The answer the agent is held to. Every property is required, as the strictest agent's schema wants. */
export const draftSchema = (max: number = DEFAULT_SCENARIO_LIMIT): Record<string, unknown> => ({
  type: "object",
  properties: {
    title: { type: "string" },
    description: { type: "string" },
    scenarios: {
      type: "array",
      maxItems: max,
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          body: { type: "string" },
          files: { type: "array", items: { type: "string" } },
        },
        required: ["name", "body", "files"],
      },
    },
    skipped: { type: "string" },
  },
  required: ["title", "description", "scenarios", "skipped"],
});

/** The answer's shape with nothing chosen. */
export const DRAFT_SCHEMA = draftSchema();

/** What the one user turn says about the files it carries. */
export interface DraftSubject {
  /** The code project's name. */
  project: string;
  /** The spec folder's display name. */
  folder: string;
  /** The directories the files come from. */
  roots: string[];
  /** Which part of the folder this is, when it is drafted in several. */
  part?: { label: string; index: number; of: number };
  /** Titles drafted for the folder's earlier parts: not to be repeated. */
  earlier?: string[];
  /** How many scenarios the feature gets at most; the default when not chosen. */
  max?: number;
}

/** The one user turn: what the files are, the files, and what to answer with. */
export function draftPrompt(subject: DraftSubject, files: string): string {
  const lines = [
    `Project: ${subject.project}`,
    `Module: ${subject.folder}${subject.roots.length ? ` (${subject.roots.map((r) => r || ".").join(", ")})` : ""}`,
  ];
  if (subject.part) {
    lines.push(
      `This is part ${subject.part.index} of ${subject.part.of} of the module${subject.part.label ? `: ${subject.part.label}` : ""}. Describe this part only.`,
    );
  }
  if (subject.earlier && subject.earlier.length > 0) {
    lines.push("Features already written for the module's other parts — give this one another title:", ...subject.earlier.map((t) => `- ${t}`));
  }
  lines.push(
    "",
    "The files:",
    "",
    files,
    "",
    "Answer with one JSON object: " +
      '{"title": string, "description": string, "scenarios": [{"name": string, "body": string, "files": [string]}], "skipped": string}' +
      ` — at most ${subject.max ?? DEFAULT_SCENARIO_LIMIT} scenarios.`,
  );
  return lines.join("\n");
}

export interface DraftedScenario {
  name: string;
  body: string;
  /** The files it rests on — only ones the agent was shown. */
  files: string[];
}

export interface Draft {
  title: string;
  description: string;
  scenarios: DraftedScenario[];
  /** Why there are no scenarios, when there are none. */
  skipped: string;
}

/** The first JSON object in a text, when the agent wrapped it in words or a fence. */
function firstJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * What the agent answered, as a draft, or null when it is not one. Names
 * are cleaned of what a heading would misread, repeats dropped, the count
 * capped at `max`, and a scenario's files kept only when they are among `shown` —
 * the agent cannot name a file it was not given. No scenarios is a draft
 * too: the files held nothing to specify.
 */
export function draftFromResult(
  result: Pick<OneShotResult, "text" | "structured" | "isError">,
  shown: readonly string[],
  max: number = DEFAULT_SCENARIO_LIMIT,
): Draft | null {
  if (result.isError) return null;
  const raw = (result.structured ?? firstJson(result.text)) as
    | { title?: unknown; description?: unknown; scenarios?: unknown; skipped?: unknown }
    | undefined;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.scenarios)) return null;
  const known = new Set(shown);
  const seen = new Set<string>();
  const scenarios: DraftedScenario[] = [];
  for (const s of raw.scenarios as { name?: unknown; body?: unknown; files?: unknown }[]) {
    if (!s || typeof s.name !== "string" || typeof s.body !== "string") continue;
    const name = cleanName(s.name);
    const body = s.body.trim();
    if (!name || !body || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const files = Array.isArray(s.files)
      ? [...new Set(s.files.filter((f): f is string => typeof f === "string").map((f) => f.trim().replace(/^=+\s*|\s*=+$/g, "")))].filter((f) => known.has(f))
      : [];
    scenarios.push({ name, body, files });
    if (scenarios.length === max) break;
  }
  const title = typeof raw.title === "string" ? cleanName(raw.title) : "";
  const skipped = typeof raw.skipped === "string" ? raw.skipped.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  if (scenarios.length > 0 && !title) return null;
  return {
    title,
    description: typeof raw.description === "string" ? raw.description.trim() : "",
    scenarios,
    skipped: scenarios.length === 0 ? skipped || "nothing here to specify" : "",
  };
}

/** A path as inline code: `__init__.py` would otherwise read as bold. */
const code = (path: string) => `\`${path.replace(/`/g, "")}\``;

/** The files a scenario rests on, as its last line. */
function sourceLine(files: readonly string[]): string {
  if (files.length === 0) return "";
  const named = files.slice(0, MAX_NAMED_FILES).map(code).join(", ");
  const more = files.length - MAX_NAMED_FILES;
  return `_Source: ${named}${more > 0 ? ` and ${more} more` : ""}._`;
}

/** The paths a line names as inline code. */
const codeSpans = (line: string): string[] => [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);

/**
 * The directories a feature says it was extracted from — the line
 * planExtractedFeature writes under its title, read back; "" is the
 * project's top — or null for a feature that carries no such line: one a
 * person wrote, or imported from elsewhere.
 */
export function extractedRoots(text: string): string[] | null {
  const head = text.split(/^## /m)[0]!;
  const line = head.match(/^_Extracted from (.+)\._\s*$/m);
  if (!line) return null;
  return codeSpans(line[1]!).map((root) => (root === "." ? "" : root.replace(/\/+$/, "")));
}

/** The files a scenario's body names on its `_Source: …_` line, as sourceLine wrote them. */
export function sourceFiles(body: string): string[] {
  const line = body.match(/^_Source: (.+)\._\s*$/m);
  return line ? codeSpans(line[1]!) : [];
}

/** Text the feature parser leaves alone, with a code fence left open closed. */
function safe(text: string): string {
  const out = safeMarkdown(text.replace(/\r\n?/g, "\n").trim());
  return unclosedFence(out) === null ? out : `${out}\n\`\`\``;
}

/**
 * The feature file a draft becomes: the title, a line saying which code it
 * was extracted from, the description, and each scenario as a proposed one
 * — `## S<n>: <name> @v1 [proposed]`, numbered in the agent's order — with
 * its body and, last, the files it rests on.
 */
export function planExtractedFeature(draft: Draft, roots: readonly string[]): { name: string; text: string } {
  const name = draft.title || "Extracted feature";
  const from = roots.map((r) => code(r || ".")).join(", ");
  const parts = [`# ${name}`, `_Extracted from ${from || "the code"}._`];
  if (draft.description) parts.push(safe(draft.description));
  draft.scenarios.forEach((s, i) => {
    parts.push(`## S${i + 1}: ${s.name} @v1 [proposed]`, safe(s.body));
    const source = sourceLine(s.files);
    if (source) parts.push(source);
  });
  return { name, text: `${parts.join("\n\n")}\n` };
}
