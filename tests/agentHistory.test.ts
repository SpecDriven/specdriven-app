// Earlier coding agent sessions (specs/agents/agent-pane.feature.md "Earlier
// sessions are listed and open in a tab", "An ended session continues with
// the next message"): the engine keeps each session's conversation beside
// its record (src/server/agentChat.ts), the history module reads the closed
// ones back (src/server/agentHistory.ts), and a message to an ended session
// starts its agent again on the conversation it had. Driven by the fake
// provider (tests/helpers/fakeAgent.ts): no agent runs.

import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi, reloader } from "../src/server/api";
import {
  endAllChatSessions,
  getChatEvents,
  getChatSession,
  listEarlierSessions,
  reopenChatSession,
} from "../src/server/agentChat";
import {
  EVENTS_FILE,
  firstPromptOf,
  FIRST_PROMPT_MAX,
  isSessionId,
  keptEvent,
  listPastSessions,
  loadPastSession,
  logOf,
  RECORD_FILE,
  recordOfPast,
} from "../src/server/agentHistory";
import {
  canContinueSession,
  MAX_OPEN_SESSIONS,
  type ChatEvent,
  type ChatSessionMeta,
  type PastSession,
} from "../src/server/agentTypes";
import { agents } from "../src/plugins/host/agents";
import type { Disposer } from "../src/plugins/kernel";
import { writeState } from "../src/server/state";
import { fakeProvider, type FakeProviderOptions, type FakeSession } from "./helpers/fakeAgent";

let root: string;
let data: string;
const disposers: Disposer[] = [];
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;

/** Register a fake provider for the test, gone again after it. `options`
    is read at every start, so a test may change it between two. */
function register(options: FakeProviderOptions = {}) {
  const fake = fakeProvider(options);
  disposers.push(agents.register(fake.provider));
  return fake;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-agent-history-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = join(root, "home");
  data = join(root, "data");
  await writeState({ dataRepo: data }, root);
  await Bun.write(join(data, "specs", ".keep"), "");
});

afterEach(async () => {
  await endAllChatSessions();
  reloader.stop();
  for (const dispose of disposers.splice(0)) await dispose();
  await rm(root, { recursive: true, force: true });
  for (const [name, value] of [
    ["SPECDRIVEN_ROOT", realRoot],
    ["SPECDRIVEN_HOME", realHome],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function api(path: string, method = "GET", body?: unknown): Promise<Response> {
  return handleApi(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  ) as Promise<Response>;
}

async function until<T>(read: () => T, ok: (v: T) => boolean, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out waiting; last: ${JSON.stringify(v).slice(0, 300)}`);
    await Bun.sleep(5);
  }
}

const untilStatus = (id: string, status: string) => until(() => getChatSession(id), (m) => m?.status === status);

const sessionsDir = () => join(root, ".specdriven", "sessions");

/** A session on the fake, ready to type into. */
async function ready(fake: ReturnType<typeof register>, body: Record<string, unknown> = {}): Promise<{ id: string; session: FakeSession }> {
  const res = await api("/api/agent/chat", "POST", { name: "chat", agent: fake.provider.id, ...body });
  expect(res.status).toBe(200);
  const meta = (await res.json()) as ChatSessionMeta;
  await untilStatus(meta.id, "idle");
  return { id: meta.id, session: fake.sessions.at(-1)! };
}

/** One whole turn: the user's message, the agent's answer, the turn's end. */
async function turn(id: string, session: FakeSession, text: string, answer: string): Promise<void> {
  expect((await api(`/api/agent/chat/${id}/message`, "POST", { text })).status).toBe(200);
  const n = session.host.turn();
  session.host.emit({ kind: "text_delta", messageId: `m${n}`, index: 0, text: answer.slice(0, 2) });
  session.host.emit({ kind: "assistant", messageId: `m${n}`, turn: n, blocks: [{ type: "text", text: answer }], parentToolUseId: null });
  session.host.context({ totalTokens: 1200 * n, maxTokens: 200000, detail: "estimate" });
  session.host.emit({ kind: "result", turn: n, subtype: "success", isError: false, costUsd: null, durationMs: 5, numTurns: 1, denials: 0 });
  session.host.turnEnded();
}

/** A session with one turn, closed: on disk, and open nowhere. */
async function closed(fake: ReturnType<typeof register>, name: string, text = "Fix the login bug"): Promise<string> {
  const { id, session } = await ready(fake, { name });
  session.host.update({ agentSessionId: `conv-${name}` });
  await turn(id, session, text, "Done.");
  expect((await api(`/api/agent/chat/${id}`, "DELETE")).status).toBe(200);
  return id;
}

async function history(): Promise<PastSession[]> {
  const res = await api("/api/agent/history");
  expect(res.status).toBe(200);
  return ((await res.json()) as { sessions: PastSession[] }).sessions;
}

async function keptLines(id: string): Promise<ChatEvent[]> {
  return (await readFile(join(sessionsDir(), id, EVENTS_FILE), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ChatEvent);
}

test("a session's conversation is kept as it goes, without the streamed pieces, and its record says what the list shows", async () => {
  const fake = register();
  const { id, session } = await ready(fake);
  await turn(id, session, "  Fix the\nlogin bug  ", "Fixed.");
  const live = getChatEvents(id);
  expect((await api(`/api/agent/chat/${id}`, "DELETE")).status).toBe(200);

  const kept = await keptLines(id);
  const kinds = kept.map((e) => e.kind);
  expect(kinds).not.toContain("text_delta");
  expect(kinds).not.toContain("context");
  expect(kinds).toEqual(["status", "status", "user", "status", "assistant", "result", "status", "note", "status"]);
  // Line for line what the open session's log held, in its order.
  expect(kept.slice(0, 7)).toEqual(live.filter((e) => e.kind !== "context"));
  expect(kept.map((e) => e.seq)).toEqual([...kept.map((e) => e.seq)].sort((a, b) => a - b));

  const record = JSON.parse(await readFile(join(sessionsDir(), id, RECORD_FILE), "utf8"));
  expect(record).toMatchObject({ project: data, firstPrompt: "Fix the login bug", turns: 1, status: "ended" });
  expect(record.lastActiveAt).toBe(kept.at(-1)!.at);
  // The context count is not in the conversation; the record has its totals.
  expect(record.context).toMatchObject({ totalTokens: 1200, maxTokens: 200000 });
});

test("a session whose agent never started keeps no conversation", async () => {
  const fake = register({ startError: new Error("no such binary") });
  const res = await api("/api/agent/chat", "POST", { name: "chat", agent: fake.provider.id, prompt: "hello" });
  expect(res.status).toBe(502);
  await Bun.sleep(20);
  expect(await history()).toEqual([]);
  const left = await Array.fromAsync(new Bun.Glob("*/events.jsonl").scan({ cwd: sessionsDir() })).catch(() => []);
  expect(left).toEqual([]);
});

test("the open folder's earlier sessions are listed, last active first, without the open ones, another folder's, or one with no conversation", async () => {
  const fake = register({ capabilities: { resume: true } });
  const first = await closed(fake, "first", "Fix the login bug");
  await Bun.sleep(5);
  const second = await closed(fake, "second", "/help");
  const open = await ready(fake, { name: "open" });

  // A session from before conversations were kept: a record alone.
  await mkdir(join(sessionsDir(), "old-one"), { recursive: true });
  const record = JSON.parse(await readFile(join(sessionsDir(), first, "session.json"), "utf8"));
  await writeFile(join(sessionsDir(), "old-one", "session.json"), JSON.stringify({ ...record, id: "old-one" }));
  // Another folder's session, conversation and all.
  await mkdir(join(sessionsDir(), "elsewhere"), { recursive: true });
  await writeFile(join(sessionsDir(), "elsewhere", "session.json"), JSON.stringify({ ...record, id: "elsewhere", project: join(root, "other") }));
  await writeFile(join(sessionsDir(), "elsewhere", "events.jsonl"), await readFile(join(sessionsDir(), first, "events.jsonl")));
  // A record cut short, as a crash once left them.
  await mkdir(join(sessionsDir(), "torn"), { recursive: true });
  await writeFile(join(sessionsDir(), "torn", "session.json"), "");
  await writeFile(join(sessionsDir(), "torn", "events.jsonl"), "");

  const rows = await history();
  expect(rows.map((s) => s.id)).toEqual([second, first]);
  expect(rows.map((s) => s.id)).not.toContain(open.id);
  expect(rows[1]).toMatchObject({
    name: "first",
    agent: "fake",
    firstPrompt: "Fix the login bug",
    turns: 1,
    model: "fake-1",
    folder: data,
    canContinue: true,
  });
  expect(rows[1]!.branch).toBeUndefined();
  // A /command says nothing of what the session was about.
  expect(rows[0]!.firstPrompt).toBeUndefined();
});

test("an earlier session opens as a tab, ended, with its conversation, and no agent started", async () => {
  const fake = register();
  const id = await closed(fake, "first");
  const kept = await keptLines(id);

  const res = await api(`/api/agent/history/${id}/open`, "POST");
  expect(res.status).toBe(200);
  const meta = (await res.json()) as ChatSessionMeta;
  expect(meta).toMatchObject({ id, name: "first", status: "ended", agent: "fake", cwd: data, project: data, model: "fake-1" });
  expect(meta.lastSeq).toBe(kept.at(-1)!.seq);
  expect(meta.context).toMatchObject({ totalTokens: 1200 });
  expect(fake.sessions).toHaveLength(1);

  // It is a session like the open ones: listed, read, and out of the earlier ones.
  const one = (await (await api(`/api/agent/chat/${id}`)).json()) as { meta: ChatSessionMeta; events: ChatEvent[] };
  expect(one.events).toEqual(kept);
  const listed = (await (await api("/api/agent/chat")).json()) as { sessions: ChatSessionMeta[] };
  expect(listed.sessions.map((s) => s.id)).toEqual([id]);
  expect(await history()).toEqual([]);
  // Opening it did not write to its conversation.
  expect(await keptLines(id)).toEqual(kept);

  // Opened twice it is the same tab; closed, it is an earlier session again.
  expect(((await (await api(`/api/agent/history/${id}/open`, "POST")).json()) as ChatSessionMeta).id).toBe(id);
  expect(((await (await api("/api/agent/chat")).json()) as { sessions: unknown[] }).sessions).toHaveLength(1);
  expect(await (await api(`/api/agent/chat/${id}`, "DELETE")).json()).toEqual({ ok: true });
  expect((await history()).map((s) => s.id)).toEqual([id]);
});

test("what is no earlier session of this folder does not open, and a sixth tab is refused", async () => {
  const fake = register();
  const id = await closed(fake, "first");
  expect((await api("/api/agent/history/nope/open", "POST")).status).toBe(404);
  expect((await api("/api/agent/history/..%2F..%2Fdata/open", "POST")).status).toBe(404);
  // Another folder's session is not this folder's to open.
  const path = join(sessionsDir(), id, "session.json");
  const record = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify({ ...record, project: join(root, "other") }));
  expect((await api(`/api/agent/history/${id}/open`, "POST")).status).toBe(404);
  await writeFile(path, JSON.stringify(record));

  for (let i = 0; i < MAX_OPEN_SESSIONS; i++) await ready(fake, { name: `chat ${i}` });
  const refused = await api(`/api/agent/history/${id}/open`, "POST");
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toContain("At most 5");
});

test("a session whose agent plugin is gone does not open", async () => {
  const fake = fakeProvider({ id: "gone" });
  const dispose = agents.register(fake.provider);
  const id = await closed({ ...fake }, "first");
  await dispose();
  const res = await api(`/api/agent/history/${id}/open`, "POST");
  expect(res.status).toBe(404);
  expect(((await res.json()) as { error: string }).error).toContain('No agent plugin provides "gone"');
});

test("a message carries an ended session on where its agent resumes, as a new run on the same conversation, in the same tab", async () => {
  const fake = register({ capabilities: { resume: true } });
  const id = await closed(fake, "first");
  const before = await keptLines(id);
  expect((await history())[0]).toMatchObject({ id, canContinue: true });
  await api(`/api/agent/history/${id}/open`, "POST");

  const sent = await api(`/api/agent/chat/${id}/message`, "POST", { text: "And the logout?" });
  expect(sent.status).toBe(200);
  expect(fake.sessions).toHaveLength(2);
  const again = fake.sessions[1]!;
  expect(again.opts).toMatchObject({
    sessionId: id,
    name: "first",
    cwd: data,
    dataRepo: data,
    resume: "conv-first",
    prompt: "And the logout?",
    model: "fake-1",
    permissionMode: "default",
  });
  await untilStatus(id, "running");
  expect(getChatSession(id)!.endedAt).toBeUndefined();

  // The run before is over: what it still says reaches nobody.
  fake.sessions[0]!.host.emit({ kind: "assistant", messageId: "stale", turn: 9, blocks: [{ type: "text", text: "late" }], parentToolUseId: null });
  expect(getChatEvents(id).some((e) => e.kind === "assistant" && e.messageId === "stale")).toBe(false);

  again.host.emit({ kind: "assistant", messageId: "m2", turn: again.host.turn(), blocks: [{ type: "text", text: "Fixed too." }], parentToolUseId: null });
  again.host.turnEnded();
  await untilStatus(id, "idle");
  // The log goes on where it stopped.
  const log = getChatEvents(id);
  expect(log.slice(0, before.length)).toEqual(before);
  expect(log.slice(before.length).map((e) => e.kind)).toEqual(["status", "user", "status", "assistant", "status"]);
  expect(log.every((e, i) => i === 0 || e.seq > log[i - 1]!.seq)).toBe(true);
  expect(log.find((e) => e.kind === "assistant" && e.messageId === "m2")).toMatchObject({ turn: 2 });
  // And it is typed into like any session.
  expect((await api(`/api/agent/chat/${id}/message`, "POST", { text: "Thanks" })).status).toBe(200);
  expect(again.sent).toEqual(["Thanks"]);

  expect((await api(`/api/agent/chat/${id}`, "DELETE")).status).toBe(200);
  const record = JSON.parse(await readFile(join(sessionsDir(), id, "session.json"), "utf8"));
  expect(record).toMatchObject({ turns: 3, firstPrompt: "Fix the login bug", status: "ended" });
  // The carried-on turns are kept behind the earlier ones, in the same file.
  const kept = await keptLines(id);
  expect(kept.slice(0, before.length)).toEqual(before);
  expect(kept.filter((e) => e.kind === "user").map((e) => (e as { text: string }).text)).toEqual([
    "Fix the login bug",
    "And the logout?",
    "Thanks",
  ]);
});

test("a session that ended in its tab is carried on the same way", async () => {
  const fake = register({ capabilities: { resume: true } });
  const { id, session } = await ready(fake);
  session.host.update({ agentSessionId: "conv-1" });
  await turn(id, session, "Fix the login bug", "Done.");
  session.host.ended("The agent exited.");
  expect(getChatSession(id)!.status).toBe("ended");

  expect((await api(`/api/agent/chat/${id}/message`, "POST", { text: "Go on" })).status).toBe(200);
  expect(fake.sessions[1]!.opts).toMatchObject({ resume: "conv-1", prompt: "Go on" });
  await untilStatus(id, "running");
});

test("a carried-on run that fails before its start() returns is closed", async () => {
  const options: FakeProviderOptions = { capabilities: { resume: true } };
  const fake = register(options);
  const { id, session } = await ready(fake);
  session.host.update({ agentSessionId: "conv-1" });
  session.host.ended("The agent exited.");

  options.failAtStart = "Could not start Fake: no auth";
  expect((await api(`/api/agent/chat/${id}/message`, "POST", { text: "Go on" })).status).toBe(200);
  await untilStatus(id, "error");
  expect(fake.sessions).toHaveLength(2);
  expect(fake.sessions[1]!.closed).toBe(true);
});

test("an agent that cannot resume, or never said which conversation it had, leaves the ended session read-only", async () => {
  const plain = register();
  const id = await closed(plain, "first");
  expect((await history())[0]).toMatchObject({ canContinue: false });
  await api(`/api/agent/history/${id}/open`, "POST");
  const refused = await api(`/api/agent/chat/${id}/message`, "POST", { text: "Go on" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe("The session has ended");
  expect(plain.sessions).toHaveLength(1);

  const resuming = register({ id: "resumer", capabilities: { resume: true } });
  const quiet = await ready(resuming);
  quiet.session.host.ended("The agent exited.");
  expect((await api(`/api/agent/chat/${quiet.id}/message`, "POST", { text: "Go on" })).status).toBe(409);

  expect(canContinueSession({ status: "ended", agentSessionId: "c" }, { resume: true })).toBe(true);
  expect(canContinueSession({ status: "error", agentSessionId: "c" }, { resume: true })).toBe(true);
  expect(canContinueSession({ status: "idle", agentSessionId: "c" }, { resume: true })).toBe(false);
  expect(canContinueSession({ status: "ended" }, { resume: true })).toBe(false);
  expect(canContinueSession({ status: "ended", agentSessionId: "c" }, {})).toBe(false);
  expect(canContinueSession({ status: "ended", agentSessionId: "c" }, undefined)).toBe(false);
});

test("a start that fails ends the session again and says why; the message stays, and the next one tries again", async () => {
  const options: FakeProviderOptions = { capabilities: { resume: true } };
  const fake = register(options);
  const id = await closed(fake, "first");
  await api(`/api/agent/history/${id}/open`, "POST");

  options.startError = new Error("the conversation is gone");
  expect((await api(`/api/agent/chat/${id}/message`, "POST", { text: "Go on" })).status).toBe(200);
  expect(getChatSession(id)!.status).toBe("error");
  const log = getChatEvents(id);
  expect(log.at(-2)).toMatchObject({ kind: "note", level: "error", text: "Could not carry the session on: the conversation is gone" });
  expect(log.filter((e) => e.kind === "user").at(-1)).toMatchObject({ text: "Go on" });

  delete options.startError;
  expect((await api(`/api/agent/chat/${id}/message`, "POST", { text: "Once more" })).status).toBe(200);
  expect(fake.sessions.at(-1)!.opts).toMatchObject({ resume: "conv-first", prompt: "Once more" });
});

test("a session whose folder is gone is not carried on", async () => {
  const fake = register({ capabilities: { resume: true } });
  const work = join(root, "work");
  await mkdir(work, { recursive: true });
  const { id, session } = await ready(fake, { cwd: work });
  session.host.update({ agentSessionId: "conv-1" });
  await turn(id, session, "Fix the login bug", "Done.");
  await api(`/api/agent/chat/${id}`, "DELETE");
  await api(`/api/agent/history/${id}/open`, "POST");
  await rm(work, { recursive: true, force: true });

  const refused = await api(`/api/agent/chat/${id}/message`, "POST", { text: "Go on" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toContain("is gone — this session cannot be carried on");
  expect(getChatSession(id)!.status).toBe("ended");
  expect(fake.sessions).toHaveLength(1);
});

test("a session the app went down under opens ended, its open card answered and its torn last line dropped", async () => {
  register();
  const id = "crashed-1";
  const dir = join(sessionsDir(), id);
  await mkdir(dir, { recursive: true });
  const at = "2026-11-29T10:00:00.000Z";
  await writeFile(
    join(dir, "session.json"),
    JSON.stringify({
      id,
      name: "crashed",
      startedAt: at,
      agent: "fake",
      dataRepo: data,
      project: data,
      cwd: data,
      permissionMode: "default",
      status: "awaiting_input",
      turns: 1,
      firstPrompt: "Delete the build folder",
    }),
  );
  const lines: ChatEvent[] = [
    { seq: 1, at, kind: "status", status: "starting" },
    { seq: 2, at, kind: "user", id: "u1", text: "Delete the build folder" },
    { seq: 3, at, kind: "status", status: "running" },
    { seq: 4, at, kind: "permission_request", requestId: "r1", toolName: "Bash", input: { command: "rm -rf build" }, suggestions: [] },
    { seq: 5, at, kind: "status", status: "awaiting_input" },
  ];
  await writeFile(join(dir, "events.jsonl"), lines.map((e) => JSON.stringify(e)).join("\n") + '\n{"seq":6,"at":"2026-11-29T10:00:01.000Z","kind":"assis');

  expect((await history()).map((s) => s.id)).toEqual([id]);
  const meta = (await (await api(`/api/agent/history/${id}/open`, "POST")).json()) as ChatSessionMeta;
  expect(meta.status).toBe("ended");
  expect(meta.endedAt).toBeDefined();
  const log = getChatEvents(id);
  expect(log.slice(0, 5)).toEqual(lines);
  expect(log.slice(5).map((e) => e.kind)).toEqual(["permission_resolved", "note", "status"]);
  expect(log[5]).toMatchObject({ requestId: "r1", behavior: "deny", via: "ended", seq: 6 });
  expect(log[6]).toMatchObject({ text: "SpecDriven was closed while this session was open." });
  // What it was closed off with is kept: opened again, it is simply ended.
  await api(`/api/agent/chat/${id}`, "DELETE");
  const record = JSON.parse(await readFile(join(dir, "session.json"), "utf8"));
  expect(record.status).toBe("ended");
  await api(`/api/agent/history/${id}/open`, "POST");
  expect(getChatEvents(id).map((e) => e.kind).slice(5)).toEqual(["permission_resolved", "note", "status"]);
});

test("pasted images of an earlier session are served again", async () => {
  const fake = register({ capabilities: { images: true } });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
  const { id, session } = await ready(fake);
  expect((await api(`/api/agent/chat/${id}/message`, "POST", { text: "See this", images: [{ mediaType: "image/png", data: png }] })).status).toBe(200);
  session.host.turnEnded();
  const shown = getChatEvents(id).find((e) => e.kind === "user") as Extract<ChatEvent, { kind: "user" }>;
  const url = shown.images![0]!.url;
  await api(`/api/agent/chat/${id}`, "DELETE");
  expect((await api(url)).status).toBe(404);

  await api(`/api/agent/history/${id}/open`, "POST");
  const res = await api(url);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/png");
});

test("the kept lines read back as the log, in order, only what parses, a waiting message once", () => {
  const at = "2026-11-29T10:00:00.000Z";
  const line = (e: Record<string, unknown>) => JSON.stringify({ at, ...e });
  const log = logOf(
    [
      line({ seq: 1, kind: "status", status: "starting" }),
      "",
      line({ seq: 2, kind: "queued", id: "a", text: "sent later" }),
      line({ seq: 3, kind: "queued", id: "b", text: "taken back" }),
      line({ seq: 4, kind: "queued", id: "c", text: "never sent" }),
      "not json",
      line({ seq: 5, kind: "user", id: "a", text: "sent later" }),
      line({ seq: 6, kind: "unqueued", id: "b" }),
      // Out of order, or with no sequence: not a line of this log.
      line({ seq: 6, kind: "note", level: "info", code: "init", text: "twice" }),
      line({ kind: "note", level: "info", code: "init", text: "no seq" }),
      '{"seq":7,"at":"2026',
    ].join("\n"),
  );
  expect(log.map((e) => [e.seq, e.kind])).toEqual([
    [1, "status"],
    [4, "queued"],
    [5, "user"],
    [6, "unqueued"],
  ]);
  expect(logOf("")).toEqual([]);

  expect(keptEvent({ kind: "assistant" })).toBe(true);
  expect(keptEvent({ kind: "text_delta" })).toBe(false);
  expect(keptEvent({ kind: "thinking_delta" })).toBe(false);
  expect(keptEvent({ kind: "context" })).toBe(false);
});

test("a first message is cut to one short line, and a session id is nothing that steps out of the folder", () => {
  expect(firstPromptOf("  Fix\n\n the   bug ")).toBe("Fix the bug");
  const long = firstPromptOf("x".repeat(500));
  expect(long).toHaveLength(FIRST_PROMPT_MAX);
  expect(long.endsWith("…")).toBe(true);

  expect(isSessionId("3f2c9c1e-8a1b-4c0e-9f44-0a1b2c3d4e5f")).toBe(true);
  expect(isSessionId("old-one")).toBe(true);
  for (const bad of ["", "..", ".", "../x", "a/b", "a\\b", ".hidden", "x".repeat(200)]) expect(isSessionId(bad)).toBe(false);
});

test("a session started to keep no conversation is not listed once it is closed", async () => {
  const fake = register();
  const { createChatSession } = await import("../src/server/agentChat");
  const meta = await createChatSession({
    place: { dataRepo: data },
    name: "visitor",
    agent: fake.provider.id,
    prompt: "something a demo visitor typed",
    sessionsDir: sessionsDir(),
    ephemeral: true,
  });
  fake.sessions[0]!.host.turnEnded();
  expect((await api(`/api/agent/chat/${meta.id}`, "DELETE")).status).toBe(200);
  // The record is there as before; the words are not.
  const record = JSON.parse(await readFile(join(sessionsDir(), meta.id, "session.json"), "utf8"));
  expect(record.status).toBe("ended");
  expect(record.firstPrompt).toBeUndefined();
  expect(await Bun.file(join(sessionsDir(), meta.id, "events.jsonl")).exists()).toBe(false);
  expect(await history()).toEqual([]);
  expect((await api(`/api/agent/history/${meta.id}/open`, "POST")).status).toBe(404);
});

test("a record reads back as a session only when it says enough to list it", () => {
  const record = {
    id: "3f2c9c1e-8a1b-4c0e-9f44-0a1b2c3d4e5f",
    name: "Fix the login bug",
    startedAt: "2026-11-29T10:00:00.000Z",
    endedAt: "2026-11-29T10:05:00.000Z",
    agent: "claude",
    dataRepo: "/w/data",
    codeRepo: "/w/code",
    project: "/w/data",
    cwd: "/w/code",
    agentSessionId: "conv-1",
    model: "claude-opus-5",
    effort: "high",
    permissionMode: "plan",
    status: "ended",
    turns: 3,
    firstPrompt: "Fix the\nlogin bug",
    lastActiveAt: "2026-11-29T10:04:00.000Z",
    context: { at: "2026-11-29T10:04:00.000Z", totalTokens: 1200, maxTokens: 200000, detail: "measured" },
    mcpUsage: { mcp__wiki__search: { calls: 2, errors: 0, lastAt: "2026-11-29T10:03:00.000Z" } },
  };
  const past = recordOfPast(record)!;
  expect(past.meta).toMatchObject({
    id: record.id,
    name: "Fix the login bug",
    agent: "claude",
    cwd: "/w/code",
    codeRepo: "/w/code",
    project: "/w/data",
    status: "ended",
    agentSessionId: "conv-1",
    model: "claude-opus-5",
    effort: "high",
    permissionMode: "plan",
    lastSeq: 0,
  });
  expect(past.meta.context).toEqual({ at: record.context.at, totalTokens: 1200, maxTokens: 200000, detail: "measured" });
  expect(past).toMatchObject({ turns: 3, firstPrompt: "Fix the login bug", lastActiveAt: record.lastActiveAt });
  expect(past.mcpCounts.mcp__wiki__search).toMatchObject({ calls: 2 });

  // Last active falls back to when it ended, then to when it started; a mode
  // the record does not name is asking every time.
  const bare = recordOfPast({ ...record, lastActiveAt: undefined, permissionMode: "whatever", turns: -1, worktree: { folder: "/w/code" } })!;
  expect(bare.lastActiveAt).toBe(record.endedAt);
  expect(bare.meta.permissionMode).toBe("default");
  expect(bare.turns).toBe(0);
  expect(bare.meta.worktree).toBeUndefined();
  expect(recordOfPast({ ...record, lastActiveAt: undefined, endedAt: undefined })!.lastActiveAt).toBe(record.startedAt);

  // A record from before the app said which folder was open belongs in no
  // folder's list; a desktop launch's has no folder or status at all.
  expect(recordOfPast({ ...record, project: undefined })).toBeNull();
  expect(recordOfPast({ id: record.id, name: "x", startedAt: record.startedAt, agent: "claude-code-desktop", dataRepo: "/w/data", specs: [] })).toBeNull();
  expect(recordOfPast({ ...record, status: "sleeping" })).toBeNull();
  expect(recordOfPast({ ...record, id: "../elsewhere" })).toBeNull();
  for (const not of [null, "text", [], 7]) expect(recordOfPast(not)).toBeNull();
});

test("the sessions folder is read as it stands, a missing one as no sessions", async () => {
  const fake = register({ capabilities: { resume: true } });
  const none = () => undefined;
  expect(await listPastSessions(join(root, "nowhere"), data, new Set(), none)).toEqual([]);
  expect(await loadPastSession(join(root, "nowhere"), "some-id")).toBeNull();

  const id = await closed(fake, "first");
  const resumes = (agent: string) => (agent === "fake" ? { resume: true } : undefined);
  expect(await listPastSessions(sessionsDir(), data, new Set(), resumes)).toMatchObject([{ id, canContinue: true }]);
  // Whether it can be carried on is the agent's to say; an open session is left out.
  expect(await listPastSessions(sessionsDir(), data, new Set(), none)).toMatchObject([{ id, canContinue: false }]);
  expect(await listPastSessions(sessionsDir(), data, new Set([id]), resumes)).toEqual([]);
  expect(await listPastSessions(sessionsDir(), join(root, "other"), new Set(), resumes)).toEqual([]);

  const loaded = (await loadPastSession(sessionsDir(), id))!;
  expect(loaded.events).toEqual(await keptLines(id));
  expect(loaded.meta.lastSeq).toBe(loaded.events.at(-1)!.seq);
  expect(loaded).toMatchObject({ turns: 1, firstPrompt: "Fix the login bug", torn: false, images: [] });
  expect(await loadPastSession(sessionsDir(), "../data")).toBeNull();
  // A record with no conversation beside it is nothing to open.
  await rm(join(sessionsDir(), id, EVENTS_FILE));
  expect(await loadPastSession(sessionsDir(), id)).toBeNull();
});

test("an earlier session opened twice at once is one tab", async () => {
  const fake = register();
  const id = await closed(fake, "first");
  const place = { sessionsDir: sessionsDir(), project: data };
  expect((await listEarlierSessions(place)).map((s) => s.id)).toEqual([id]);

  const [a, b] = await Promise.all([reopenChatSession(id, place), reopenChatSession(id, place)]);
  expect(a.id).toBe(id);
  expect(b.id).toBe(id);
  expect(a.status).toBe("ended");
  const listed = (await (await api("/api/agent/chat")).json()) as { sessions: ChatSessionMeta[] };
  expect(listed.sessions.map((s) => s.id)).toEqual([id]);
  expect(await listEarlierSessions(place)).toEqual([]);
  // Another folder's place neither lists it nor opens it.
  await api(`/api/agent/chat/${id}`, "DELETE");
  const elsewhere = { sessionsDir: sessionsDir(), project: join(root, "other") };
  expect(await listEarlierSessions(elsewhere)).toEqual([]);
  expect(reopenChatSession(id, elsewhere)).rejects.toThrow("No earlier session by that id in this folder");
});
