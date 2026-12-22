// The Claude Code hooks of a code repo (specs/app/project-settings.feature.md
// "Claude Code hooks are added to a code repo"): switched on and off for each
// code repo on the Project settings page. A hook is an entry in the repo's
// `.claude/settings.json` running the app's script (src/hooks/), written
// beside it as `.claude/hooks/specdriven-hooks.mjs`. Both are the code
// repo's own files, for its team to commit, so every teammate's Claude Code
// session runs them — with the app or without it.
//
// The settings file is shared with whatever else the team put there: only
// entries that run this script are ever added, changed or removed, and a
// file that does not parse is left for someone to fix.

import { realpath, rmdir, unlink } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import script from "../hooks/specdriven-hooks.mjs.txt" with { type: "text" };
import { directoryExists, readTextFile, replaceTextFile, writeTextFile } from "./fsx";
import { discoverGitHubRepo } from "./intentTestUrl";
import { SPECS_FOLDER } from "./walk";

export type CodeRepoHookId = "discover-specs" | "test-links";

export type CodeRepoHookState =
  | "off"
  | "on"
  /** On, but not as this app would write it: another version's script, or an entry changed by hand. */
  | "outdated"
  /** On, checking another data folder's specs. */
  | "elsewhere";

export interface CodeRepoHooksStatus {
  hooks: Record<CodeRepoHookId, CodeRepoHookState>;
  /** Why the hooks cannot be switched, when `.claude/settings.json` cannot be read. */
  problem?: string;
}

/** A refusal worded for the user, with the HTTP status the route answers. */
export class CodeRepoHooksError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409,
  ) {
    super(message);
  }
}

const SCRIPT = "specdriven-hooks.mjs";
const scriptPath = (codeDir: string) => join(codeDir, ".claude", "hooks", SCRIPT);
const settingsPath = (codeDir: string) => join(codeDir, ".claude", "settings.json");

/** When each hook runs. */
const EVENTS: Record<CodeRepoHookId, { event: string; matcher?: string; timeout: number }[]> = {
  "test-links": [
    { event: "PostToolUse", matcher: "Edit|MultiEdit|Write", timeout: 30 },
    { event: "Stop", timeout: 60 },
  ],
  "discover-specs": [{ event: "Stop", timeout: 60 }],
};
const HOOK_IDS = Object.keys(EVENTS) as CodeRepoHookId[];

export function isCodeRepoHookId(id: unknown): id is CodeRepoHookId {
  return HOOK_IDS.includes(id as CodeRepoHookId);
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * The command of a hook's entry: the script on whichever of Node and Bun the
 * computer has, told where the specs are from the code repo — relative, so
 * it holds for every teammate who keeps the two repos side by side.
 */
function commandOf(id: CodeRepoHookId, codeDir: string, dataDir: string): string {
  const specs = relative(resolve(codeDir), resolve(dataDir, SPECS_FOLDER)).split(sep).join("/");
  const quoted = `'${specs.replace(/'/g, `'\\''`)}'`;
  return `"$(command -v node || command -v bun)" "$CLAUDE_PROJECT_DIR/.claude/hooks/${SCRIPT}" ${id} --specs ${quoted}`;
}

const specsArgOf = (command: string): string | undefined => /--specs (.*)$/.exec(command)?.[1];

/** Whether an entry of the settings runs the script for `id` — for any of its hooks, when not given. */
function isOurs(entry: unknown, id?: CodeRepoHookId): boolean {
  const command = isObject(entry) && typeof entry.command === "string" ? entry.command : "";
  return command.includes(`${SCRIPT}" ${id ?? ""}`);
}

/** The settings file as an object; a missing or empty one is `{}`. */
async function readSettings(codeDir: string): Promise<{ text: string; settings: Json }> {
  const text = (await readTextFile(settingsPath(codeDir))) ?? "";
  if (!text.trim()) return { text, settings: {} };
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch {
    // Refused below.
  }
  const groups = isObject(settings) ? (settings.hooks ?? {}) : null;
  if (!isObject(settings) || !isObject(groups) || !Object.values(groups).every(Array.isArray)) {
    throw new CodeRepoHooksError(`${settingsPath(codeDir)} is not a settings file the app can read — fix it by hand first`, 409);
  }
  return { text, settings };
}

/** Every hook entry of the settings, with the event and the matcher it is under. */
function entriesOf(settings: Json): { event: string; matcher?: unknown; entry: unknown }[] {
  return Object.entries((settings.hooks ?? {}) as Json).flatMap(([event, groups]) =>
    listOf(groups).flatMap((group) =>
      isObject(group) ? listOf(group.hooks).map((entry) => ({ event, matcher: group.matcher, entry })) : [],
    ),
  );
}

/** The state of each hook in the code repo with respect to this data folder. */
export async function codeRepoHooksStatus(codeDir: string, dataDir: string): Promise<CodeRepoHooksStatus> {
  const hooks: CodeRepoHooksStatus["hooks"] = { "discover-specs": "off", "test-links": "off" };
  let settings: Json;
  try {
    ({ settings } = await readSettings(codeDir));
  } catch (e) {
    return { hooks, problem: (e as Error).message };
  }
  const entries = entriesOf(settings);
  const current = (await readTextFile(scriptPath(codeDir))) === script;
  for (const id of HOOK_IDS) {
    const ours = entries.filter(({ entry }) => isOurs(entry, id));
    if (!ours.length) continue;
    const command = commandOf(id, codeDir, dataDir);
    const commands = ours.map(({ entry }) => (entry as { command: string }).command);
    const asWritten =
      ours.length === EVENTS[id].length &&
      EVENTS[id].every((want) => ours.some((o) => o.event === want.event && o.matcher === want.matcher));
    if (commands.some((c) => specsArgOf(c) !== specsArgOf(command))) hooks[id] = "elsewhere";
    else hooks[id] = current && asWritten && commands.every((c) => c === command) ? "on" : "outdated";
  }
  return { hooks };
}

/** The settings without the entries of `id`, or the groups and events that leaves empty. */
function withoutHooks(settings: Json, id: CodeRepoHookId): Json {
  const kept: Json = {};
  for (const [event, groups] of Object.entries((settings.hooks ?? {}) as Json)) {
    const left = listOf(groups).flatMap((group) => {
      if (!isObject(group) || !listOf(group.hooks).some((entry) => isOurs(entry, id))) return [group];
      const hooks = listOf(group.hooks).filter((entry) => !isOurs(entry, id));
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (left.length || !listOf(groups).length) kept[event] = left;
  }
  const { hooks: _, ...rest } = settings;
  return Object.keys(kept).length ? { ...settings, hooks: kept } : rest;
}

/** Write the settings back, indented as they were; through a symlink, not over it. */
async function writeSettings(codeDir: string, was: string, settings: Json): Promise<void> {
  const path = settingsPath(codeDir);
  const indent = /^([ \t]+)"/m.exec(was)?.[1] ?? "  ";
  await replaceTextFile(await realpath(path).catch(() => path), `${JSON.stringify(settings, null, indent)}\n`);
}

/**
 * Switch a hook on or off in a code repo. On also brings one from another
 * version of the app, or for another data folder, to what this app writes.
 * Off takes the script along with the last entry that runs it, and leaves no
 * empty settings file or folder behind.
 */
export async function setCodeRepoHook(codeDir: string, dataDir: string, id: CodeRepoHookId, on: boolean): Promise<CodeRepoHooksStatus> {
  if (!(await directoryExists(codeDir))) throw new CodeRepoHooksError(`Code repo not found: ${codeDir}`, 400);
  const { text, settings } = await readSettings(codeDir);
  const without = withoutHooks(settings, id);

  if (on) {
    // The hooks tell which test a scenario links by its GitHub url.
    if (!(await discoverGitHubRepo(codeDir))) {
      throw new CodeRepoHooksError(
        `The hooks follow test links, which point at files on GitHub, and the origin remote of ${basename(resolve(codeDir))} names no repository there`,
        400,
      );
    }
    const hooks: Json = { ...((without.hooks ?? {}) as Json) };
    for (const { event, matcher, timeout } of EVENTS[id]) {
      const entry = { type: "command", command: commandOf(id, codeDir, dataDir), timeout };
      hooks[event] = [...listOf(hooks[event]), { ...(matcher ? { matcher } : {}), hooks: [entry] }];
    }
    // The script first: an entry never names one that is not there.
    await writeTextFile(scriptPath(codeDir), script);
    await writeSettings(codeDir, text, { ...without, hooks });
    return codeRepoHooksStatus(codeDir, dataDir);
  }

  if (entriesOf(settings).some(({ entry }) => isOurs(entry, id))) {
    if (Object.keys(without).length) await writeSettings(codeDir, text, without);
    else await unlink(settingsPath(codeDir));
  }
  if (!entriesOf(without).some(({ entry }) => isOurs(entry))) {
    await unlink(scriptPath(codeDir)).catch(() => {});
    // Only when empty: rmdir refuses a folder that holds anything.
    await rmdir(join(codeDir, ".claude", "hooks")).catch(() => {});
    await rmdir(join(codeDir, ".claude")).catch(() => {});
  }
  return codeRepoHooksStatus(codeDir, dataDir);
}
