// Earlier coding agent sessions (specs/agents/agent-pane.feature.md "Earlier
// sessions are listed and open in a tab"): what the session folders under
// <settings dir>/sessions say of the sessions that are no longer open — the
// record (session.json) and the conversation kept beside it (events.jsonl,
// one event a line, written as the session goes: src/server/agentChat.ts).
// Reading only; the engine puts a session back among the open ones.
//
// A session from before the app kept conversations has a record and no
// events file: there is nothing to show of it, and the list leaves it out.
//
// Node APIs only (src/server/run.ts): this module also runs inside Electron.

import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { mcpCountsOf } from "./mcpUsage";
import {
  canContinueSession,
  IMAGE_MEDIA_TYPES,
  normalizeEffort,
  normalizeModel,
  normalizePermissionMode,
} from "./agentTypes";
import type {
  AgentCapabilities,
  ChatContextUsage,
  ChatEvent,
  ChatEventBody,
  ChatSessionMeta,
  ChatStatus,
  ChatWorktree,
  ImageMediaType,
  McpToolCounts,
  PastSession,
} from "./agentTypes";

export const RECORD_FILE = "session.json";
/** The conversation: one event a line, oldest first. */
export const EVENTS_FILE = "events.jsonl";
/** The longest first message a record keeps for the list. */
export const FIRST_PROMPT_MAX = 200;

/**
 * Whether an event goes into the kept conversation. Streamed pieces do not
 * — the message that ends them carries the whole text — and neither does a
 * context count, which is large and only ever read as the newest one: the
 * record keeps its totals.
 */
export function keptEvent(body: Pick<ChatEventBody, "kind">): boolean {
  return body.kind !== "text_delta" && body.kind !== "thinking_delta" && body.kind !== "context";
}

/** A message cut to what the list shows of it: one line, not too long. */
export function firstPromptOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > FIRST_PROMPT_MAX ? `${line.slice(0, FIRST_PROMPT_MAX - 1)}…` : line;
}

/** A session id names a folder: nothing that could step out of the sessions folder. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isSessionId(id: string): boolean {
  return SESSION_ID.test(id);
}

const STATUSES: readonly ChatStatus[] = ["starting", "idle", "running", "awaiting_input", "ended", "error"];

const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

function worktreeOf(value: unknown): ChatWorktree | undefined {
  if (!value || typeof value !== "object") return undefined;
  const w = value as Record<string, unknown>;
  const [folder, repo, path, cwd, branch] = [text(w.folder), text(w.repo), text(w.path), text(w.cwd), text(w.branch)];
  if (!folder || !repo || !path || !cwd || !branch) return undefined;
  const base = text(w.base);
  return { folder, repo, path, cwd, branch, ...(base ? { base } : {}) };
}

function contextOf(value: unknown): ChatContextUsage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const c = value as Record<string, unknown>;
  const at = text(c.at);
  if (!at || typeof c.totalTokens !== "number") return undefined;
  const model = text(c.model);
  return {
    at,
    ...(model ? { model } : {}),
    totalTokens: c.totalTokens,
    maxTokens: typeof c.maxTokens === "number" ? c.maxTokens : null,
    detail: c.detail === "measured" ? "measured" : "estimate",
  };
}

/** What a record says of a session, beyond its meta. */
export interface PastRecord {
  /** As the record left it; `lastSeq` is 0 until the events are read. */
  meta: ChatSessionMeta;
  turns: number;
  firstPrompt?: string;
  lastActiveAt: string;
  mcpCounts: McpToolCounts;
}

/**
 * A record as a session: null for one that is no pane session's (a desktop
 * launch has no folder or status), or that says too little — an old record
 * names no `project`, so nothing tells which folder's list it belongs in.
 */
export function recordOfPast(value: unknown): PastRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const [id, name, agent, startedAt, cwd, dataRepo, project] = [
    text(r.id),
    text(r.name),
    text(r.agent),
    text(r.startedAt),
    text(r.cwd),
    text(r.dataRepo),
    text(r.project),
  ];
  const status = STATUSES.find((s) => s === r.status);
  if (!id || !isSessionId(id) || !name || !agent || !startedAt || !cwd || !dataRepo || !project || !status) return null;
  const [codeRepo, endedAt, agentSessionId] = [text(r.codeRepo), text(r.endedAt), text(r.agentSessionId)];
  const model = normalizeModel(r.model);
  const effort = normalizeEffort(r.effort);
  const worktree = worktreeOf(r.worktree);
  const context = contextOf(r.context);
  const firstPrompt = text(r.firstPrompt);
  return {
    meta: {
      id,
      name,
      agent,
      cwd,
      ...(worktree ? { worktree } : {}),
      dataRepo,
      ...(codeRepo ? { codeRepo } : {}),
      project: resolve(project),
      startedAt,
      ...(endedAt ? { endedAt } : {}),
      status,
      ...(agentSessionId ? { agentSessionId } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      // Asking every time is the safe reading of a record that names no mode.
      permissionMode: normalizePermissionMode(r.permissionMode) ?? "default",
      ...(context ? { context } : {}),
      lastSeq: 0,
    },
    turns: typeof r.turns === "number" && r.turns > 0 ? Math.floor(r.turns) : 0,
    ...(firstPrompt ? { firstPrompt: firstPromptOf(firstPrompt) } : {}),
    lastActiveAt: text(r.lastActiveAt) ?? endedAt ?? startedAt,
    mcpCounts: mcpCountsOf(r.mcpUsage) ?? {},
  };
}

async function readRecord(sessionsDir: string, id: string): Promise<PastRecord | null> {
  try {
    const record = recordOfPast(JSON.parse(await readFile(join(sessionsDir, id, RECORD_FILE), "utf8")));
    // A record copied into another folder is not that folder's session.
    return record && record.meta.id === id ? record : null;
  } catch {
    return null;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The earlier sessions of one folder, last active first: every session
 * started with `project` open in the app whose conversation was kept and
 * that is not open now (`open`, the ids of the sessions that are).
 */
export async function listPastSessions(
  sessionsDir: string,
  project: string,
  open: ReadonlySet<string>,
  capabilitiesOf: (agent: string) => Pick<AgentCapabilities, "resume"> | undefined,
): Promise<PastSession[]> {
  const want = resolve(project);
  let ids: string[] = [];
  try {
    ids = await readdir(sessionsDir);
  } catch {
    // No session was ever recorded.
  }
  const found = await Promise.all(
    ids
      .filter((id) => isSessionId(id) && !open.has(id))
      .map(async (id): Promise<PastSession | null> => {
        const record = await readRecord(sessionsDir, id);
        if (!record || record.meta.project !== want) return null;
        if (!(await isFile(join(sessionsDir, id, EVENTS_FILE)))) return null;
        const m = record.meta;
        return {
          id,
          name: m.name,
          agent: m.agent,
          startedAt: m.startedAt,
          ...(m.endedAt ? { endedAt: m.endedAt } : {}),
          lastActiveAt: record.lastActiveAt,
          ...(record.firstPrompt ? { firstPrompt: record.firstPrompt } : {}),
          turns: record.turns,
          ...(m.model ? { model: m.model } : {}),
          folder: m.worktree?.folder ?? m.cwd,
          ...(m.worktree ? { branch: m.worktree.branch } : {}),
          // A session the app died under is ended once it is opened.
          canContinue: canContinueSession({ ...m, status: "ended" }, capabilitiesOf(m.agent)),
        };
      }),
  );
  return found
    .filter((s): s is PastSession => s !== null)
    .sort((a, b) => (a.lastActiveAt < b.lastActiveAt ? 1 : a.lastActiveAt > b.lastActiveAt ? -1 : 0));
}

/**
 * The kept lines as a log: what parses, in order. A line the app died
 * while writing is dropped, and so is a message that waited and was then
 * sent or taken back — the log shows it once, where it went, as the open
 * session's does (agentChat.ts emit).
 */
export function logOf(lines: string): ChatEvent[] {
  const events: ChatEvent[] = [];
  let last = 0;
  for (const line of lines.split("\n")) {
    if (!line.trim()) continue;
    let event: ChatEvent;
    try {
      event = JSON.parse(line) as ChatEvent;
    } catch {
      continue;
    }
    if (!event || typeof event !== "object" || typeof event.kind !== "string" || typeof event.at !== "string") continue;
    if (typeof event.seq !== "number" || event.seq <= last) continue;
    last = event.seq;
    events.push(event);
  }
  const settled = new Set<string>();
  for (const e of events) if (e.kind === "user" || e.kind === "unqueued") settled.add(e.id);
  return events.filter((e) => !(e.kind === "queued" && settled.has(e.id)));
}

const MEDIA_BY_EXT: Record<string, ImageMediaType> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/** The images pasted into a session, by id, from its images folder. */
async function imagesOf(sessionDir: string): Promise<[string, { path: string; mediaType: ImageMediaType }][]> {
  let names: string[] = [];
  try {
    names = await readdir(join(sessionDir, "images"));
  } catch {
    // None was pasted.
  }
  const images: [string, { path: string; mediaType: ImageMediaType }][] = [];
  for (const name of names) {
    const dot = name.lastIndexOf(".");
    const mediaType = dot > 0 ? MEDIA_BY_EXT[name.slice(dot + 1)] : undefined;
    if (!mediaType || !IMAGE_MEDIA_TYPES.includes(mediaType)) continue;
    images.push([name.slice(0, dot), { path: join(sessionDir, "images", name), mediaType }]);
  }
  return images;
}

/** An earlier session, whole: its record, its conversation, its images. */
export interface PastSessionData extends PastRecord {
  events: ChatEvent[];
  images: [string, { path: string; mediaType: ImageMediaType }][];
  /** The file's last line was cut short (the app died writing it): the
      next line must start on a line of its own. */
  torn: boolean;
}

/** Read one earlier session; null when there is no such session, or its
    conversation was not kept. */
export async function loadPastSession(sessionsDir: string, id: string): Promise<PastSessionData | null> {
  if (!isSessionId(id)) return null;
  const record = await readRecord(sessionsDir, id);
  if (!record) return null;
  const dir = join(sessionsDir, id);
  let lines: string;
  try {
    lines = await readFile(join(dir, EVENTS_FILE), "utf8");
  } catch {
    return null;
  }
  const events = logOf(lines);
  const turns = record.turns || events.filter((e) => e.kind === "user").length;
  return {
    ...record,
    meta: { ...record.meta, lastSeq: events.at(-1)?.seq ?? 0 },
    turns,
    events,
    images: await imagesOf(dir),
    torn: lines.length > 0 && !lines.endsWith("\n"),
  };
}
