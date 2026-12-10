// The generic coding agent engine (src/server/agentChat.ts, specs/agents/
// agent-plugins.feature.md "A plugin supplies a coding agent"): driven here
// by a fake provider (tests/helpers/fakeAgent.ts), so what is pinned is the
// contract every provider gets — the AgentHost — and what the routes say
// when no plugin, or the wrong one, is there.

import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi, reloader } from "../src/server/api";
import {
  ChatError,
  changeChatMcpServer,
  chatMcpServers,
  endAllChatSessions,
  getChatEvents,
  getChatSession,
} from "../src/server/agentChat";
import {
  MAX_OPEN_SESSIONS,
  MCP_SERVER_ACTIONS,
  type ChatEvent,
  type ChatMcpServer,
  type ChatSessionMeta,
  type McpServersAnswer,
} from "../src/server/agentTypes";
import { AgentError, agents } from "../src/plugins/host/agents";
import type { Disposer } from "../src/plugins/kernel";
import { readState, writeState } from "../src/server/state";
import { createConfluenceFileBackend, saveConfluenceToken, setConfluenceTokenBackend } from "../src/server/confluenceTokens";
import { fakeProvider, type FakeProviderOptions, type FakeSession } from "./helpers/fakeAgent";

let root: string;
let data: string;
const disposers: Disposer[] = [];
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;

/** Register a fake provider for the test, gone again after it. */
function register(options: FakeProviderOptions = {}) {
  const fake = fakeProvider(options);
  disposers.push(agents.register(fake.provider));
  return fake;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-agent-engine-"));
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

const untilStatus = (id: string, status: string) =>
  until(() => getChatSession(id), (m) => m?.status === status);

/** A session on the fake, ready to type into. */
async function ready(fake: ReturnType<typeof register>, body: Record<string, unknown> = {}): Promise<{ id: string; session: FakeSession }> {
  const res = await api("/api/agent/chat", "POST", { name: "chat", agent: fake.provider.id, ...body });
  expect(res.status).toBe(200);
  const meta = (await res.json()) as ChatSessionMeta;
  await untilStatus(meta.id, "idle");
  return { id: meta.id, session: fake.sessions.at(-1)! };
}

test("a plugin's provider drives a session from start to end", async () => {
  const fake = register({ id: "gemini", label: "Gemini", rank: 15, defaultPermissionMode: "plan" });
  const state = (await (await api("/api/state")).json()) as { agents: { id: string; available: boolean }[]; canEstimate: boolean };
  expect(state.agents.map((a) => a.id)).toEqual(["gemini"]);
  expect(state.agents.find((a) => a.id === "gemini")).toMatchObject({ available: true, plugin: "core" });
  expect(state.canEstimate).toBe(false);

  const { id, session } = await ready(fake);
  expect(session.opts).toMatchObject({ sessionId: id, name: "chat", cwd: data, dataRepo: data, permissionMode: "plan" });
  expect(getChatSession(id)).toMatchObject({ agent: "gemini", model: "fake-1", permissionMode: "plan" });

  const sent = await api(`/api/agent/chat/${id}/message`, "POST", { text: "hello" });
  expect(sent.status).toBe(200);
  expect(session.sent).toEqual(["hello"]);
  expect(getChatSession(id)!.status).toBe("running");
  session.host.emit({ kind: "assistant", messageId: "m1", turn: session.host.turn(), blocks: [{ type: "text", text: "Hi." }], parentToolUseId: null });
  session.host.emit({ kind: "result", turn: 1, subtype: "success", isError: false, costUsd: null, durationMs: 5, numTurns: 1, denials: 0 });
  session.host.turnEnded();
  expect(getChatSession(id)!.status).toBe("idle");
  expect(getChatEvents(id).map((e) => e.kind)).toEqual(["status", "status", "user", "status", "assistant", "result", "status"]);
  expect(getChatEvents(id).find((e) => e.kind === "assistant")).toMatchObject({ turn: 1 });

  // The record names the provider.
  const record = JSON.parse(await readFile(join(root, ".specdriven", "sessions", id, "session.json"), "utf8"));
  expect(record).toMatchObject({ agent: "gemini", permissionMode: "plan" });

  session.host.ended("Gemini exited.");
  expect(getChatSession(id)!.status).toBe("ended");
  expect(session.closed).toBe(true);
  expect((await api(`/api/agent/chat/${id}/message`, "POST", { text: "x" })).status).toBe(409);
});

test("at most five sessions are open at once, an ended one holding its tab until it is closed", async () => {
  const fake = register();
  const ids: string[] = [];
  for (let i = 0; i < MAX_OPEN_SESSIONS; i++) ids.push((await ready(fake, { name: `chat ${i}` })).id);
  expect(MAX_OPEN_SESSIONS).toBe(5);

  const refused = await api("/api/agent/chat", "POST", { name: "sixth", agent: fake.provider.id });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe(
    "At most 5 coding agent sessions can be open at once — close one first",
  );

  // An ended session still has its tab: no room yet.
  fake.sessions[0]!.host.ended("Done.");
  expect(getChatSession(ids[0]!)!.status).toBe("ended");
  expect((await api("/api/agent/chat", "POST", { name: "sixth", agent: fake.provider.id })).status).toBe(409);

  // Closing its tab frees the slot.
  expect((await api(`/api/agent/chat/${ids[0]}`, "DELETE")).status).toBe(200);
  const sixth = await api("/api/agent/chat", "POST", { name: "sixth", agent: fake.provider.id });
  expect(sixth.status).toBe(200);
  expect(((await (await api("/api/agent/chat")).json()) as { sessions: unknown[] }).sessions).toHaveLength(5);
});

test("the pane's permission card answers the provider, and a withdrawn or ended question is denied", async () => {
  const fake = register({ id: "gemini" });
  const { id, session } = await ready(fake);
  await api(`/api/agent/chat/${id}/message`, "POST", { text: "go" });
  const asked = session.host.requestPermission({
    toolName: "Bash",
    input: { command: "ls" },
    suggestions: [{ type: "addRules" }],
    title: "Gemini wants to run a command",
  });
  await untilStatus(id, "awaiting_input");
  const request = getChatEvents(id).find((e) => e.kind === "permission_request") as ChatEvent & { kind: "permission_request" };
  expect(request).toMatchObject({ toolName: "Bash", title: "Gemini wants to run a command" });
  await api(`/api/agent/chat/${id}/permission`, "POST", { requestId: request.requestId, behavior: "allow", remember: true });
  expect(await asked).toEqual({ decision: { behavior: "allow", updatedInput: { command: "ls" }, remember: true }, via: "user" });
  expect(getChatSession(id)!.status).toBe("running");

  // "Allow always" without a rule to keep is a plain allow.
  const plain = session.host.requestPermission({ toolName: "Write", input: { file_path: "x" }, suggestions: [] });
  await untilStatus(id, "awaiting_input");
  const r2 = (getChatEvents(id).filter((e) => e.kind === "permission_request").at(-1) as { requestId: string }).requestId;
  await api(`/api/agent/chat/${id}/permission`, "POST", { requestId: r2, behavior: "allow", remember: true });
  expect((await plain).decision).toMatchObject({ behavior: "allow", remember: false });

  // The provider withdraws its own question.
  const withdrawn = new AbortController();
  const gone = session.host.requestPermission({ toolName: "Bash", input: {}, suggestions: [], signal: withdrawn.signal });
  await untilStatus(id, "awaiting_input");
  withdrawn.abort();
  expect(await gone).toMatchObject({ decision: { behavior: "deny", message: "Cancelled" }, via: "interrupt" });

  // A turn that ends with a card open closes it; a session that ends denies it.
  const stale = session.host.requestPermission({ toolName: "Bash", input: {}, suggestions: [] });
  await untilStatus(id, "awaiting_input");
  session.host.turnEnded();
  expect(await stale).toMatchObject({ decision: { behavior: "deny", message: "The turn ended" }, via: "interrupt" });
  expect(getChatSession(id)!.status).toBe("idle");
  await api(`/api/agent/chat/${id}/message`, "POST", { text: "again" });
  const last = session.host.requestPermission({ toolName: "Bash", input: {}, suggestions: [] });
  await untilStatus(id, "awaiting_input");
  await api(`/api/agent/chat/${id}`, "DELETE");
  expect(await last).toMatchObject({ decision: { behavior: "deny" }, via: "ended" });
  expect(await session.host.requestPermission({ toolName: "Bash", input: {}, suggestions: [] })).toMatchObject({ via: "ended" });
});

test("an approved plan switches the session to the mode picked before the call runs", async () => {
  const fake = register({ id: "gemini" });
  const { id, session } = await ready(fake, { permissionMode: "plan" });
  await api(`/api/agent/chat/${id}/message`, "POST", { text: "plan it" });
  const asked = session.host.requestPermission({ toolName: "ExitPlanMode", input: { plan: "1. Do it" }, suggestions: [] });
  await untilStatus(id, "awaiting_input");
  const requestId = (getChatEvents(id).find((e) => e.kind === "permission_request") as { requestId: string }).requestId;

  // Not a mode: refused, and the plan still waits.
  const bogus = await api(`/api/agent/chat/${id}/permission`, "POST", { requestId, behavior: "allow", permissionMode: "yolo" });
  expect(bogus.status).toBe(400);
  expect(session.modes).toEqual([]);
  expect(getChatSession(id)!.status).toBe("awaiting_input");

  let modesWhenAnswered: string[] = [];
  void asked.then(() => (modesWhenAnswered = [...session.modes]));
  const ok = await api(`/api/agent/chat/${id}/permission`, "POST", { requestId, behavior: "allow", permissionMode: "acceptEdits" });
  expect(ok.status).toBe(200);
  expect(await asked).toEqual({ decision: { behavior: "allow", updatedInput: { plan: "1. Do it" }, remember: false }, via: "user" });
  // The switch reached the agent before the answer did.
  expect(modesWhenAnswered).toEqual(["acceptEdits"]);
  expect(getChatSession(id)!.permissionMode).toBe("acceptEdits");
  const kinds = getChatEvents(id).map((e) => e.kind);
  expect(kinds.indexOf("mode")).toBeLessThan(kinds.indexOf("permission_resolved"));

  // Keeping it planning changes no mode and tells the agent why.
  const again = session.host.requestPermission({ toolName: "ExitPlanMode", input: { plan: "2" }, suggestions: [] });
  await untilStatus(id, "awaiting_input");
  const r2 = (getChatEvents(id).filter((e) => e.kind === "permission_request").at(-1) as { requestId: string }).requestId;
  await api(`/api/agent/chat/${id}/permission`, "POST", { requestId: r2, behavior: "deny", message: "Not yet", permissionMode: "auto" });
  expect(await again).toMatchObject({ decision: { behavior: "deny", message: "Not yet" } });
  expect(session.modes).toEqual(["acceptEdits"]);
});

test("Stop and the mode go to the provider, and are refused where it declares neither", async () => {
  const fake = register({ id: "gemini" });
  const { id, session } = await ready(fake);
  await api(`/api/agent/chat/${id}/message`, "POST", { text: "go" });
  expect((await api(`/api/agent/chat/${id}/interrupt`, "POST")).status).toBe(200);
  expect(session.interrupts).toBe(1);
  expect(getChatEvents(id).some((e) => e.kind === "note" && e.code === "interrupted")).toBe(true);
  const mode = await api(`/api/agent/chat/${id}/mode`, "PUT", { permissionMode: "acceptEdits" });
  expect(mode.status).toBe(200);
  expect(session.modes).toEqual(["acceptEdits"]);
  expect(getChatSession(id)!.permissionMode).toBe("acceptEdits");

  // A provider with no permission gate and no Stop.
  const bare = register({
    id: "bare",
    label: "Bare",
    defaultPermissionMode: "bypassPermissions",
    capabilities: { permissionModes: [], canInterrupt: false },
  });
  const started = await ready(bare, { permissionMode: "plan" });
  // The mode asked for is ignored: the provider's default stands.
  expect(getChatSession(started.id)!.permissionMode).toBe("bypassPermissions");
  expect(started.session.opts.permissionMode).toBe("bypassPermissions");
  const noModes = await api(`/api/agent/chat/${started.id}/mode`, "PUT", { permissionMode: "plan" });
  expect(noModes.status).toBe(409);
  expect((await noModes.json()).error).toContain("Bare has no permission modes");
  await api(`/api/agent/chat/${started.id}/message`, "POST", { text: "go" });
  const noStop = await api(`/api/agent/chat/${started.id}/interrupt`, "POST");
  expect(noStop.status).toBe(409);
  expect((await noStop.json()).error).toContain("Bare cannot be interrupted");

  // A provider that offers some modes refuses the others.
  const few = register({ id: "few", label: "Few", capabilities: { permissionModes: ["default", "plan"] } });
  const some = await ready(few);
  const outside = await api(`/api/agent/chat/${some.id}/mode`, "PUT", { permissionMode: "auto" });
  expect(outside.status).toBe(400);
  expect((await outside.json()).error).toContain("Few offers only default, plan");
});

test("a session starts on the model and effort the pane picked, and refuses ones that are none", async () => {
  const fake = register({ id: "gemini", capabilities: { effort: true } });
  const { id, session } = await ready(fake, { model: "opus", effort: "high" });
  expect(session.opts).toMatchObject({ model: "opus", effort: "high" });
  // The agent's own word on the model (its init) replaces the alias.
  expect(getChatSession(id)).toMatchObject({ model: "fake-1", effort: "high" });
  const record = JSON.parse(await readFile(join(root, ".specdriven", "sessions", id, "session.json"), "utf8"));
  expect(record.effort).toBe("high");

  const badModel = await api("/api/agent/chat", "POST", { name: "x", agent: "gemini", model: "two words" });
  expect(badModel.status).toBe(400);
  expect((await badModel.json()).error).toContain("model must be");
  const badEffort = await api("/api/agent/chat", "POST", { name: "x", agent: "gemini", effort: "extreme" });
  expect(badEffort.status).toBe(400);
  expect((await badEffort.json()).error).toContain("effort must be one of low, medium, high, xhigh, max");

  // An agent with no effort setting is never handed one.
  const plain = register({ id: "plain" });
  const started = await ready(plain, { effort: "max" });
  expect(started.session.opts.effort).toBeUndefined();
  expect(getChatSession(started.id)!.effort).toBeUndefined();
});

test("the pane switches a running session's model and effort, and the pick becomes the agent's default", async () => {
  const defaults: object[] = [];
  const fake = register({
    id: "gemini",
    label: "Gemini",
    capabilities: { effort: true, canChangeModelMidSession: true },
    setDefaults: async (patch) => {
      defaults.push(patch);
    },
  });
  const { id, session } = await ready(fake);
  const model = await api(`/api/agent/chat/${id}/model`, "PUT", { model: "sonnet" });
  expect(model.status).toBe(200);
  expect((await model.json()).meta.model).toBe("sonnet");
  const effort = await api(`/api/agent/chat/${id}/effort`, "PUT", { effort: "xhigh" });
  expect(effort.status).toBe(200);
  expect(session.models).toEqual(["sonnet"]);
  expect(session.efforts).toEqual(["xhigh"]);
  expect(getChatSession(id)).toMatchObject({ model: "sonnet", effort: "xhigh" });
  expect(getChatEvents(id).filter((e) => e.kind === "model" || e.kind === "effort")).toMatchObject([
    { kind: "model", model: "sonnet" },
    { kind: "effort", effort: "xhigh" },
  ]);
  // null is the agent's own default again.
  await api(`/api/agent/chat/${id}/effort`, "PUT", { effort: null });
  expect(getChatSession(id)!.effort).toBeUndefined();
  expect(defaults).toEqual([{ model: "sonnet" }, { effort: "xhigh" }, { effort: null }]);
  expect((await api(`/api/agent/chat/${id}/effort`, "PUT", { effort: "huge" })).status).toBe(400);
  expect((await api(`/api/agent/chat/${id}/model`, "PUT", { model: "a b" })).status).toBe(400);

  // An agent that declares neither refuses both.
  const plain = register({ id: "plain", label: "Plain" });
  const other = await ready(plain);
  const noModel = await api(`/api/agent/chat/${other.id}/model`, "PUT", { model: "sonnet" });
  expect(noModel.status).toBe(409);
  expect((await noModel.json()).error).toContain("Plain cannot switch models in a running session");
  const noEffort = await api(`/api/agent/chat/${other.id}/effort`, "PUT", { effort: "low" });
  expect(noEffort.status).toBe(409);
  expect((await noEffort.json()).error).toContain("Plain has no effort setting");
});

test("an agent's choices and defaults are listed for the pane and kept through the provider", async () => {
  let current: { model: string | null; effort: "low" | "high" | null } = { model: "opus", effort: null };
  const seen: (string | null)[] = [];
  register({
    id: "gemini",
    capabilities: { effort: true },
    choices: async ({ dataRepo }) => {
      seen.push(dataRepo);
      return { models: [{ value: "opus", displayName: "Opus", efforts: ["low", "high"] }], ...current };
    },
    setDefaults: async (patch) => {
      current = { ...current, ...(patch as typeof current) };
    },
  });
  const listed = await api("/api/agent/agents/gemini/choices");
  expect(listed.status).toBe(200);
  expect((await listed.json()).choices).toEqual({
    models: [{ value: "opus", displayName: "Opus", efforts: ["low", "high"] }],
    model: "opus",
    effort: null,
  });
  expect(seen[0]).toBe(data);
  const saved = await api("/api/agent/agents/gemini/defaults", "PUT", { model: null, effort: "high" });
  expect(saved.status).toBe(200);
  expect((await saved.json()).choices).toMatchObject({ model: null, effort: "high" });
  expect((await api("/api/agent/agents/gemini/defaults", "PUT", {})).status).toBe(400);
  expect((await api("/api/agent/agents/gemini/defaults", "PUT", { effort: "huge" })).status).toBe(400);

  // An agent with no choices answers null; it keeps no defaults either.
  register({ id: "plain" });
  expect((await (await api("/api/agent/agents/plain/choices")).json()).choices).toBeNull();
  expect((await api("/api/agent/agents/plain/defaults", "PUT", { model: "opus" })).status).toBe(409);
  expect((await api("/api/agent/agents/nobody/choices")).status).toBe(404);
});

test("a turn the provider refuses is noted and the composer freed; a provider that dies ends the session", async () => {
  const fake = register({ id: "gemini", label: "Gemini", sendError: new Error("Gemini refused the turn: busy") });
  const { id, session } = await ready(fake);
  await api(`/api/agent/chat/${id}/message`, "POST", { text: "go" });
  await untilStatus(id, "idle");
  expect(getChatEvents(id).find((e) => e.kind === "note" && e.level === "error")).toMatchObject({
    code: "api",
    text: "Gemini refused the turn: busy",
  });
  session.host.failed("Gemini exited with code 3.");
  expect(getChatSession(id)).toMatchObject({ status: "error" });
  expect(getChatEvents(id).at(-2)).toMatchObject({ kind: "note", level: "error", text: "Gemini exited with code 3." });
  // Anything the provider says after its end is dropped.
  session.host.emit({ kind: "text_delta", messageId: "m", index: 0, text: "late" });
  expect(getChatEvents(id).some((e) => e.kind === "text_delta")).toBe(false);
});

// A provider can fail before its start() resolves — Codex answers
// thread/start after start() has returned — and its process must not
// outlive the session it failed.
test("a provider that fails before start() returns has its session closed", async () => {
  const fake = register({ id: "gemini", label: "Gemini", failAtStart: "Could not start Gemini: no auth" });
  const res = await api("/api/agent/chat", "POST", { name: "chat", agent: "gemini" });
  expect(res.status).toBe(200);
  const meta = (await res.json()) as ChatSessionMeta;
  expect(meta.status).toBe("error");
  expect(getChatEvents(meta.id).filter((e) => e.kind === "note").at(-1)).toMatchObject({
    code: "spawn_failed",
    text: "Could not start Gemini: no auth",
  });
  expect(fake.sessions.at(-1)!.closed).toBe(true);
});

// specs/agents/agent-plugins.feature.md "A provider reports the agent's
// thinking": deltas while it streams, then the block that carries all of it.
test("a provider's thinking reaches the log, and the settled block replaces its deltas", async () => {
  const fake = register({ id: "gemini", label: "Gemini" });
  const { id, session } = await ready(fake);
  const thinking = () => getChatEvents(id).filter((e) => e.kind === "thinking_delta");
  session.host.emit({ kind: "thinking_delta", messageId: "m1", index: 0, text: "Read the " });
  session.host.emit({ kind: "thinking_delta", messageId: "m1", index: 0, text: "spec first." });
  session.host.emit({ kind: "thinking_delta", messageId: "m2", index: 0, text: "Still going" });
  expect(thinking()).toHaveLength(3);
  session.host.emit({
    kind: "assistant",
    messageId: "m1",
    turn: session.host.turn(),
    blocks: [{ type: "thinking", text: "Read the spec first." }],
    parentToolUseId: null,
  });
  // m1's deltas are dead weight for a replay now; m2 is still streaming.
  expect(thinking().map((e) => e.messageId)).toEqual(["m2"]);
  expect(getChatEvents(id).at(-1)).toMatchObject({
    kind: "assistant",
    blocks: [{ type: "thinking", text: "Read the spec first." }],
  });
  // The message's words, when they come, leave the thinking in the log.
  session.host.emit({ kind: "text_delta", messageId: "m1", index: 1, text: "On it." });
  session.host.emit({
    kind: "assistant",
    messageId: "m1",
    turn: session.host.turn(),
    blocks: [{ type: "text", text: "On it." }],
    parentToolUseId: null,
  });
  expect(getChatEvents(id).filter((e) => e.kind === "assistant" && e.messageId === "m1")).toHaveLength(2);
  expect(getChatEvents(id).some((e) => e.kind === "text_delta")).toBe(false);
});

test("the provider's facts reach the pane through ready and update, and quiet keeps them off the log", async () => {
  const fake = register({ id: "gemini", readyAtStart: false });
  const res = await api("/api/agent/chat", "POST", { name: "chat", agent: "gemini", prompt: "implement it" });
  const { id } = (await res.json()) as ChatSessionMeta;
  const session = fake.sessions.at(-1)!;
  // The prompt is turn 1, echoed before the provider has said a word.
  expect(session.opts.prompt).toBe("implement it");
  expect(getChatSession(id)!.status).toBe("starting");
  expect(getChatEvents(id).map((e) => e.kind)).toEqual(["status", "user"]);
  expect((await api(`/api/agent/chat/${id}/mode`, "PUT", { permissionMode: "plan" })).status).toBe(409);
  session.host.ready({ agentSessionId: "g-1", model: "gemini-2", tools: ["Read"], commands: [{ name: "help", description: "", argumentHint: "" }] });
  expect(getChatSession(id)).toMatchObject({ status: "running", agentSessionId: "g-1", model: "gemini-2" });
  expect(getChatEvents(id).at(-1)).toMatchObject({ kind: "status", status: "running", tools: ["Read"], commands: [{ name: "help" }] });
  expect(((await (await api(`/api/agent/chat/${id}`)).json()) as { commands: unknown[] }).commands).toHaveLength(1);
  session.host.update({ model: "gemini-3" }, { quiet: true });
  expect(getChatSession(id)!.model).toBe("gemini-3");
  expect(getChatEvents(id).at(-1)).toMatchObject({ kind: "status", status: "running", tools: ["Read"] });
  session.host.update({ account: { billing: "api", label: "API billing", detail: "" } });
  expect(getChatEvents(id).at(-1)).toMatchObject({ kind: "status", account: { billing: "api" } });
  // turnStarted is for turns the agent begins by itself; idempotent.
  session.host.turnEnded();
  expect(getChatSession(id)!.status).toBe("idle");
  session.host.turnStarted();
  session.host.turnStarted();
  expect(getChatSession(id)!.status).toBe("running");
  expect(session.host.busy()).toBe(true);
  expect(session.host.permissionMode()).toBe("default");
});

// specs/agents/agent-pane.feature.md "The pane says the agent is working
// whenever it works": Claude picks work up by itself when a background task
// of its own finishes or a wake-up it scheduled comes due, and its provider
// says nothing of a new turn.
test("an agent that speaks outside a turn is working until that turn's result", async () => {
  const fake = register();
  const { id, session } = await ready(fake);
  const says = (messageId: string, parentToolUseId: string | null = null) =>
    session.host.emit({ kind: "assistant", messageId, turn: session.host.turn(), blocks: [{ type: "text", text: "On it." }], parentToolUseId });
  const result = () => {
    session.host.emit({ kind: "result", turn: session.host.turn(), subtype: "success", isError: false, costUsd: null, durationMs: 5, numTurns: 1, denials: 0 });
    session.host.turnEnded();
  };
  const statuses = () => getChatEvents(id).flatMap((e) => (e.kind === "status" ? [e.status] : []));

  // The turn the pane sent ends; the subagents it left behind go on, which
  // is no turn of the agent's own.
  await api(`/api/agent/chat/${id}/message`, "POST", { text: "hello" });
  says("m1");
  result();
  expect(getChatSession(id)!.status).toBe("idle");
  says("sub-1", "tool-1");
  session.host.emit({ kind: "text_delta", messageId: "sub-2", index: 0, text: "…", parentToolUseId: "tool-1" });
  session.host.emit({ kind: "tool_result", toolUseId: "tool-9", content: "ok", isError: false, parentToolUseId: null });
  expect(getChatSession(id)!.status).toBe("idle");
  expect(session.host.busy()).toBe(false);

  // The agent's own words start a turn nobody sent: the session works, and
  // says so once.
  const before = statuses().length;
  says("m2");
  says("m3");
  expect(getChatSession(id)!.status).toBe("running");
  expect(session.host.busy()).toBe(true);
  expect(statuses().slice(before)).toEqual(["running"]);
  // The turn counts the messages the user sent, as before.
  expect(session.host.turn()).toBe(1);

  // A message sent now waits for that turn, and goes when it ends.
  await api(`/api/agent/chat/${id}/message`, "POST", { text: "and then this" });
  expect(session.sent).toEqual(["hello"]);
  expect(getChatEvents(id).at(-1)).toMatchObject({ kind: "queued", text: "and then this" });
  result();
  await until(() => session.sent, (sent) => sent.length === 2);
  expect(session.sent).toEqual(["hello", "and then this"]);
  expect(getChatSession(id)!.status).toBe("running");
  result();
  expect(getChatSession(id)!.status).toBe("idle");

  // Words as they stream, or thinking, start one as well.
  session.host.emit({ kind: "text_delta", messageId: "m4", index: 0, text: "Back" });
  expect(getChatSession(id)!.status).toBe("running");
  result();
  session.host.emit({ kind: "thinking_delta", messageId: "m5", index: 0, text: "Hm" });
  expect(getChatSession(id)!.status).toBe("running");
  result();
  expect(getChatSession(id)!.status).toBe("idle");

  // An ended session stays ended, whatever its agent still says.
  session.host.ended("Fake exited.");
  says("m6");
  expect(getChatSession(id)!.status).toBe("ended");
});

// The session popover's context meter (specs/agents/agent-pane.feature.md
// S10): a provider counts its window through host.context, any time before
// the end, and the pane's Refresh asks it again.
test("a provider's context count reaches the pane, the log keeps the newest, and the record its totals", async () => {
  const fake = register({ id: "gemini", readyAtStart: false, capabilities: { contextUsage: "breakdown" } });
  const res = await api("/api/agent/chat", "POST", { name: "chat", agent: "gemini" });
  const { id } = (await res.json()) as ChatSessionMeta;
  const session = fake.sessions.at(-1)!;
  const slices = [
    { id: "mcp_tools", label: "MCP tools", tokens: 900, kind: "used" as const, items: [{ name: "search", detail: "wiki", tokens: 900 }] },
    { id: "messages", label: "Messages", tokens: 100, kind: "used" as const },
  ];
  // A count while starting is shown, and does not make the session ready.
  session.host.context({ totalTokens: 1_000, maxTokens: 200_000, slices, detail: "estimate" });
  expect(getChatSession(id)!.status).toBe("starting");
  const first = getChatSession(id)!.context!;
  expect(first).toMatchObject({ totalTokens: 1_000, maxTokens: 200_000, detail: "estimate" });
  expect(Number.isNaN(Date.parse(first.at))).toBe(false);
  expect(getChatEvents(id).at(-1)).toMatchObject({ kind: "context", context: { totalTokens: 1_000 } });

  session.host.ready({ model: "gemini-2" });
  session.host.context({ at: "2026-11-07T10:00:00.000Z", model: "gemini-2", totalTokens: 5_000, maxTokens: 200_000, slices, detail: "estimate" });
  // One count in the log: the newest.
  expect(getChatEvents(id).filter((e) => e.kind === "context")).toEqual([
    expect.objectContaining({ context: expect.objectContaining({ totalTokens: 5_000, at: "2026-11-07T10:00:00.000Z" }) }),
  ]);
  // The list leaves the count out; the session's own answer has it.
  const list = (await (await api("/api/agent/chat")).json()) as { sessions: ChatSessionMeta[] };
  expect(list.sessions.find((m) => m.id === id)).not.toHaveProperty("context");
  const one = (await (await api(`/api/agent/chat/${id}`)).json()) as { meta: ChatSessionMeta };
  expect(one.meta.context).toMatchObject({ totalTokens: 5_000, slices });
  // The record keeps the totals, not the breakdown.
  const recordPath = join(root, ".specdriven", "sessions", id, "session.json");
  let record: { context?: Record<string, unknown> } = {};
  for (const end = Date.now() + 3000; record.context?.totalTokens !== 5_000 && Date.now() < end; await Bun.sleep(5)) {
    record = JSON.parse(await readFile(recordPath, "utf8").catch(() => "{}"));
  }
  expect(record.context).toEqual({
    at: "2026-11-07T10:00:00.000Z",
    model: "gemini-2",
    totalTokens: 5_000,
    maxTokens: 200_000,
    detail: "estimate",
  });

  // Nothing after the end.
  session.host.ended("Gemini exited.");
  session.host.context({ totalTokens: 9_000, maxTokens: 200_000, detail: "estimate" });
  expect(getChatSession(id)!.context!.totalTokens).toBe(5_000);
});

test("the pane's Refresh asks the provider to count again, and is refused where it cannot", async () => {
  const asked: string[] = [];
  let answer: (() => Promise<unknown>) | null = null;
  const counting = register({
    id: "gemini",
    capabilities: { contextUsage: "breakdown" },
    contextUsage: async (detail) => {
      asked.push(detail);
      return (await answer!()) as never;
    },
  });
  const { id } = await ready(counting);
  answer = async () => ({ at: "2026-11-07T10:00:00.000Z", totalTokens: 7_400, maxTokens: 1_000_000, detail: "measured" });
  const res = await api(`/api/agent/chat/${id}/context`, "POST", { detail: "full" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ context: { at: "2026-11-07T10:00:00.000Z", totalTokens: 7_400, maxTokens: 1_000_000, detail: "measured" } });
  expect(asked).toEqual(["full"]);
  expect(getChatSession(id)!.context).toMatchObject({ totalTokens: 7_400, detail: "measured" });
  expect(getChatEvents(id).at(-1)).toMatchObject({ kind: "context" });
  // Anything but "full" is the cheap count.
  await api(`/api/agent/chat/${id}/context`, "POST", { detail: "everything" });
  expect(asked).toEqual(["full", "summary"]);

  // An agent that cannot say leaves the last count as it was.
  answer = async () => null;
  expect(await (await api(`/api/agent/chat/${id}/context`, "POST", {})).json()).toEqual({ context: null });
  expect(getChatSession(id)!.context).toMatchObject({ totalTokens: 7_400 });
  // An agent that fails says so.
  answer = async () => {
    throw new Error("control request timed out");
  };
  const failed = await api(`/api/agent/chat/${id}/context`, "POST", {});
  expect(failed.status).toBe(502);
  expect(((await failed.json()) as { error: string }).error).toContain("control request timed out");

  // An agent with only totals, or none, has nothing to count on request.
  const totals = register({ id: "codexish", capabilities: { contextUsage: "totals" } });
  const other = await ready(totals);
  expect((await api(`/api/agent/chat/${other.id}/context`, "POST", {})).status).toBe(409);
  // Nor has a session still starting.
  const slow = register({ id: "slow", readyAtStart: false, capabilities: { contextUsage: "breakdown" }, contextUsage: async () => null });
  const started = (await (await api("/api/agent/chat", "POST", { name: "chat", agent: "slow" })).json()) as ChatSessionMeta;
  expect(getChatSession(started.id)!.status).toBe("starting");
  expect((await api(`/api/agent/chat/${started.id}/context`, "POST", {})).status).toBe(409);
  expect(slow.sessions).toHaveLength(1);
  expect((await api("/api/agent/chat/nope/context", "POST", {})).status).toBe(404);
});

// The session popover's MCP servers (specs/agents/agent-pane.feature.md "MCP
// servers"): the list is the provider's answer at that moment, each action
// goes to the provider and is answered with the list as it stands afterwards.
test("the popover's MCP servers are the provider's, and each action is relayed and answered with the list", async () => {
  const servers: ChatMcpServer[] = [
    { name: "specdriven-confluence", status: "connected", source: "SpecDriven", tools: 3, canToggle: true, canAuthenticate: false },
    { name: "plugin:design:figma", status: "needs-auth", source: "user", canToggle: true, canAuthenticate: true },
    { name: "claude.ai Slack", status: "failed", source: "claude.ai", error: "connection refused", canToggle: false, canAuthenticate: false },
  ];
  const named = (name: string) => servers.find((s) => s.name === name)!;
  const calls: string[] = [];
  let failWith: Error | null = null;
  const fake = register({
    id: "gemini",
    capabilities: { mcpServers: true },
    mcp: {
      mcpServers: async () => servers.map((s) => ({ ...s })),
      setMcpServerEnabled: async (name, enabled) => {
        if (failWith) throw failWith;
        calls.push(`${enabled ? "enable" : "disable"} ${name}`);
        named(name).status = enabled ? "connected" : "disabled";
      },
      reconnectMcpServer: async (name) => {
        calls.push(`reconnect ${name}`);
        Object.assign(named(name), { status: "connected", tools: 9 });
        delete named(name).error;
      },
      authenticateMcpServer: async (name) => {
        calls.push(`authenticate ${name}`);
        return { url: "https://auth.example/authorize?state=abc" };
      },
    },
  });
  const { id } = await ready(fake);
  const mcp = `/api/agent/chat/${id}/mcp`;

  const listed = await api(mcp);
  expect(listed.status).toBe(200);
  expect(await listed.json()).toEqual({ servers });
  // The route says what the engine says.
  expect(await chatMcpServers(id)).toEqual(servers);

  // Off and on again: the answer is the list afterwards.
  const off = await api(mcp, "POST", { server: "specdriven-confluence", action: "disable" });
  expect(off.status).toBe(200);
  expect(((await off.json()) as McpServersAnswer).servers[0]).toMatchObject({ name: "specdriven-confluence", status: "disabled" });
  const on = (await (await api(mcp, "POST", { server: "specdriven-confluence", action: "enable" })).json()) as McpServersAnswer;
  expect(on.servers[0]!.status).toBe("connected");
  expect(on).not.toHaveProperty("url");

  // A sign-in answers with the page to open; the name travels in the body, colons and all.
  const signIn = (await (await api(mcp, "POST", { server: "plugin:design:figma", action: "authenticate" })).json()) as McpServersAnswer;
  expect(signIn.url).toBe("https://auth.example/authorize?state=abc");
  expect(signIn.servers.map((s) => s.name)).toEqual(servers.map((s) => s.name));

  const again = (await (await api(mcp, "POST", { server: "claude.ai Slack", action: "reconnect" })).json()) as McpServersAnswer;
  expect(again.servers[2]).toMatchObject({ status: "connected", tools: 9 });
  expect(calls).toEqual([
    "disable specdriven-confluence",
    "enable specdriven-confluence",
    "authenticate plugin:design:figma",
    "reconnect claude.ai Slack",
  ]);

  // Only a listed server, only what it offers, only a known action.
  expect((await api(mcp, "POST", { server: "nope", action: "disable" })).status).toBe(404);
  expect((await api(mcp, "POST", { server: "claude.ai Slack", action: "disable" })).status).toBe(409);
  expect((await api(mcp, "POST", { server: "specdriven-confluence", action: "authenticate" })).status).toBe(409);
  expect((await api(mcp, "POST", { server: "specdriven-confluence", action: "restart" })).status).toBe(400);
  expect((await api(mcp, "POST", { action: "disable" })).status).toBe(400);
  expect(calls).toHaveLength(4);
  // The engine's own refusals carry the status the route answers with.
  const unknown = await changeChatMcpServer(id, "nope", "reconnect").catch((e: unknown) => e);
  expect(unknown).toBeInstanceOf(ChatError);
  expect(unknown).toMatchObject({ status: 404, message: 'This session has no MCP server named "nope"' });
  expect(calls).toHaveLength(4);

  // A provider's refusal keeps its words; any other failure is the agent's.
  failWith = new AgentError(409, "figma is managed by your organization");
  const refused = await api(mcp, "POST", { server: "plugin:design:figma", action: "disable" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe("figma is managed by your organization");
  failWith = new Error("control request timed out");
  const failed = await api(mcp, "POST", { server: "plugin:design:figma", action: "disable" });
  expect(failed.status).toBe(502);
  expect(((await failed.json()) as { error: string }).error).toBe(
    'Fake could not disable "plugin:design:figma": control request timed out',
  );

  // Nothing of the list is in the event log or the session's meta.
  expect(getChatEvents(id).some((e) => JSON.stringify(e).includes("figma"))).toBe(false);
  expect(JSON.stringify(getChatSession(id))).not.toContain("figma");
});

test("MCP servers are refused for an agent that does not list them, a session still starting, and an ended one", async () => {
  // No capability, or the capability without the method: nothing to list.
  const plain = register({ id: "plain" });
  const one = await ready(plain);
  const refused = await api(`/api/agent/chat/${one.id}/mcp`);
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe("Fake does not list its MCP servers");
  const flagOnly = register({ id: "flag", capabilities: { mcpServers: true } });
  const two = await ready(flagOnly);
  expect((await api(`/api/agent/chat/${two.id}/mcp`, "POST", { server: "a", action: "enable" })).status).toBe(409);

  // A provider that lists but offers no actions: the list is there, the actions are not.
  const listOnly = register({
    id: "lister",
    capabilities: { mcpServers: true },
    mcp: { mcpServers: async () => [{ name: "a", status: "failed", canToggle: true, canAuthenticate: true }] },
  });
  const three = await ready(listOnly);
  expect((await api(`/api/agent/chat/${three.id}/mcp`)).status).toBe(200);
  expect(MCP_SERVER_ACTIONS).toEqual(["enable", "disable", "reconnect", "authenticate"]);
  for (const action of MCP_SERVER_ACTIONS) {
    expect((await api(`/api/agent/chat/${three.id}/mcp`, "POST", { server: "a", action })).status).toBe(409);
  }

  const slow = register({ id: "slow", readyAtStart: false, capabilities: { mcpServers: true }, mcp: { mcpServers: async () => [] } });
  const started = (await (await api("/api/agent/chat", "POST", { name: "chat", agent: "slow" })).json()) as ChatSessionMeta;
  expect((await api(`/api/agent/chat/${started.id}/mcp`)).status).toBe(409);
  expect(slow.sessions).toHaveLength(1);

  three.session.host.ended("The agent exited");
  const ended = await api(`/api/agent/chat/${three.id}/mcp`);
  expect(ended.status).toBe(409);
  expect(((await ended.json()) as { error: string }).error).toBe("The session has ended");
  expect((await api("/api/agent/chat/nope/mcp")).status).toBe(404);
});

test("no plugin, the wrong plugin, or a missing CLI is a clear refusal, and the default is the first by rank", async () => {
  const none = await api("/api/agent/chat", "POST", { name: "chat" });
  expect(none.status).toBe(502);
  expect((await none.json()).error).toContain("No coding agent is installed");
  const unknown = await api("/api/agent/chat", "POST", { name: "chat", agent: "gemini" });
  expect(unknown.status).toBe(400);
  expect((await unknown.json()).error).toContain("agent must be (no agent plugin is installed)");

  const slow = register({ id: "zed", rank: 40 });
  const fast = register({ id: "gemini", rank: 15, available: () => false, missingMessage: "Gemini CLI not found — install the `gemini` command" });
  const missing = await api("/api/agent/chat", "POST", { name: "chat", agent: "gemini" });
  expect(missing.status).toBe(502);
  expect((await missing.json()).error).toBe("Gemini CLI not found — install the `gemini` command");
  // No agent named: the first one that can run.
  const picked = await api("/api/agent/chat", "POST", { name: "chat" });
  expect(picked.status).toBe(200);
  expect(((await picked.json()) as ChatSessionMeta).agent).toBe("zed");
  expect(slow.sessions).toHaveLength(1);
  expect(fast.sessions).toHaveLength(0);

  const broken = register({ id: "broken", label: "Broken", rank: 1, startError: new Error("spawn broken ENOENT") });
  const failed = await api("/api/agent/chat", "POST", { name: "chat", agent: "broken" });
  expect(failed.status).toBe(502);
  expect((await failed.json()).error).toBe("Could not start Broken: spawn broken ENOENT");
  expect(broken.sessions).toHaveLength(0);
  const list = (await (await api("/api/agent/chat")).json()) as { sessions: ChatSessionMeta[] };
  expect(list.sessions.map((s) => s.agent)).toEqual(["zed"]);
});

test("a provider's sign-in change refreshes its live sessions, and a failed refresh is a note", async () => {
  // Signed in to Claude while a session ran: without the refresh, the
  // session kept the account it started with until the app was restarted.
  const fake = register({ id: "claude", label: "Claude" });
  const first = await ready(fake);
  const second = await ready(fake);
  const other = register({ id: "zed" });
  const untouched = await ready(other);
  const ended = await ready(fake);
  ended.session.host.ended("Claude exited.");
  await untilStatus(ended.id, "ended");

  agents.changed("claude");
  await until(() => [first.session.refreshes, second.session.refreshes], (n) => n.every((c) => c === 1));
  expect(untouched.session.refreshes).toBe(0);
  expect(ended.session.refreshes).toBe(0);
  expect(getChatSession(first.id)!.status).toBe("idle");
  // Close the ended one's tab: five open sessions is the most there can be.
  expect((await api(`/api/agent/chat/${ended.id}`, "DELETE")).status).toBe(200);

  const failing = register({ id: "gemini", label: "Gemini", refreshError: new Error("keychain locked") });
  const broken = await ready(failing);
  agents.changed("gemini");
  const note = await until(
    () => getChatEvents(broken.id).find((e) => e.kind === "note" && e.level === "error"),
    (e) => e !== undefined,
  );
  expect(note).toMatchObject({ text: "Could not pick up the new Gemini sign-in: keychain locked — start a new session." });
  expect(getChatSession(broken.id)!.status).toBe("idle");

  // A provider whose sessions cannot refresh leaves them as they are.
  const old = register({ id: "pi", noRefresh: true });
  const kept = await ready(old);
  agents.changed("pi");
  await Bun.sleep(10);
  expect(getChatEvents(kept.id).some((e) => e.kind === "note")).toBe(false);
});

test("switching a plugin off ends the sessions its provider was driving", async () => {
  const fake = register({ id: "gemini", label: "Gemini" });
  const { id, session } = await ready(fake);
  const other = register({ id: "zed" });
  const kept = await ready(other);
  await disposers.shift()!();
  await untilStatus(id, "ended");
  expect(session.closed).toBe(true);
  expect(getChatEvents(id).find((e) => e.kind === "note" && e.code === "ended")).toMatchObject({
    text: "The Gemini plugin was switched off.",
  });
  expect(getChatSession(kept.id)!.status).toBe("idle");
});

// A 1×1 PNG, and a byte-for-byte check of what came back.
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("images pasted into a message reach the provider, are kept in the session's folder and served back", async () => {
  const fake = register({ id: "gemini", label: "Gemini", capabilities: { images: true } });
  const { id, session } = await ready(fake);

  const sent = await api(`/api/agent/chat/${id}/message`, "POST", {
    text: "what is this?",
    images: [{ mediaType: "image/png", data: PNG_1X1, name: "shot.png" }],
  });
  expect(sent.status).toBe(200);
  expect(session.sent).toEqual(["what is this?"]);
  const [given] = session.sentImages[0]!;
  expect(given).toMatchObject({ mediaType: "image/png", data: PNG_1X1 });
  // The copy lives in the session's folder, beside its record.
  expect(given!.path.startsWith(join(root, ".specdriven", "sessions", id, "images"))).toBe(true);
  expect(Buffer.from(await readFile(given!.path)).toString("base64")).toBe(PNG_1X1);

  // The transcript shows where to fetch it, not its bytes.
  const user = getChatEvents(id).find((e) => e.kind === "user") as Extract<ChatEvent, { kind: "user" }>;
  expect(user.images).toHaveLength(1);
  expect(user.images![0]).toMatchObject({ mediaType: "image/png", name: "shot.png" });
  expect(JSON.stringify(user)).not.toContain(PNG_1X1);
  const served = await api(user.images![0]!.url);
  expect(served.status).toBe(200);
  expect(served.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await served.arrayBuffer()).toString("base64")).toBe(PNG_1X1);
  expect((await api(`/api/agent/chat/${id}/images/nope`)).status).toBe(404);

  // Images alone are a message.
  session.host.turnEnded();
  const alone = await api(`/api/agent/chat/${id}/message`, "POST", { images: [{ mediaType: "image/png", data: PNG_1X1 }] });
  expect(alone.status).toBe(200);
  expect(session.sent[1]).toBe("");
  expect(session.sentImages[1]).toHaveLength(1);

  // A text-only message hands the provider no images at all.
  session.host.turnEnded();
  await api(`/api/agent/chat/${id}/message`, "POST", { text: "thanks" });
  expect(session.sentImages[2]).toBeUndefined();
});

test("a session started with pasted images hands them to the provider with its first turn", async () => {
  const fake = register({ id: "gemini", label: "Gemini", capabilities: { images: true } });
  const res = await api("/api/agent/chat", "POST", { agent: "gemini", images: [{ mediaType: "image/png", data: PNG_1X1 }] });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as ChatSessionMeta;
  // The first turn is under way: the session runs rather than idles.
  await untilStatus(id, "running");
  const session = fake.sessions.at(-1)!;
  expect(session.opts.prompt).toBe("");
  expect(session.opts.images).toHaveLength(1);
  expect(session.opts.images![0]).toMatchObject({ mediaType: "image/png", data: PNG_1X1 });
  const user = getChatEvents(id).find((e) => e.kind === "user") as Extract<ChatEvent, { kind: "user" }>;
  expect(user).toMatchObject({ text: "" });
  expect(user.images).toHaveLength(1);
});

test("pasted images are refused for an agent that reads none, and when they are not images, too many or too big", async () => {
  const blind = register({ id: "pi", label: "Pi" });
  const { id: piId, session: piSession } = await ready(blind);
  const refused = await api(`/api/agent/chat/${piId}/message`, "POST", {
    text: "look",
    images: [{ mediaType: "image/png", data: PNG_1X1 }],
  });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe("Pi cannot read images — send text only");
  expect(piSession.sent).toEqual([]);
  // Nor can a session on it start with one.
  const start = await api("/api/agent/chat", "POST", { agent: "pi", images: [{ mediaType: "image/png", data: PNG_1X1 }] });
  expect(start.status).toBe(409);

  const fake = register({ id: "gemini", label: "Gemini", capabilities: { images: true } });
  const { id } = await ready(fake);
  const post = (images: unknown) => api(`/api/agent/chat/${id}/message`, "POST", { text: "x", images });
  const error = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
  expect(await error(await post([{ mediaType: "image/tiff", data: PNG_1X1 }]))).toEqual([
    400,
    "Image 1 must be a PNG, JPEG, GIF or WebP image",
  ]);
  expect(await error(await post([{ mediaType: "image/png", data: "not base64!" }]))).toEqual([400, "Image 1 must be base64 data"]);
  expect(await error(await post(Array.from({ length: 11 }, () => ({ mediaType: "image/png", data: PNG_1X1 }))))).toEqual([
    400,
    "At most 10 images go with one message",
  ]);
  const big = Buffer.alloc(3_750_001).toString("base64");
  expect(await error(await post([{ mediaType: "image/jpeg", data: big }]))).toEqual([
    413,
    "Image 1 is 3.8 MB; one image may be at most 3.75 MB",
  ]);
  expect(await error(await post("a picture"))).toEqual([400, "images must be a list"]);
  // None of it started a turn.
  expect(getChatSession(id)!.status).toBe("idle");
});

test("a saved wiki token hands the provider the Confluence MCP server; none, nothing", async () => {
  // The token store is read through the home this test owns (specs/external-links/confluence-wiki.feature.md
  // "An agent session can read the wiki").
  setConfluenceTokenBackend(createConfluenceFileBackend(join(root, "home", "confluence-tokens.json")));
  try {
    const fake = register();
    const bare = await ready(fake);
    expect(bare.session.opts.mcpServers).toBeUndefined();

    // A token alone is not enough: Confluence is off until switched on in Settings.
    await saveConfluenceToken({ base: "https://wiki.acme.com", token: "pat", user: "me" });
    expect((await ready(fake)).session.opts.mcpServers).toBeUndefined();

    await writeState({ dataRepo: data, confluenceEnabled: true }, root);
    const withWiki = await ready(fake);
    expect(withWiki.session.opts.mcpServers).toHaveLength(1);
    expect(withWiki.session.opts.mcpServers![0]).toMatchObject({
      name: "specdriven-confluence",
      command: process.execPath,
      env: { SPECDRIVEN_CONFLUENCE_TOKENS_FILE: join(root, "home", "confluence-tokens.json") },
    });
  } finally {
    setConfluenceTokenBackend(createConfluenceFileBackend());
  }
});

// specs/agents/agent-pane.feature.md "The open feature or file goes with a
// message": the pane names files relative to the open folder; the agent is
// told them relative to where it works.
// (Imported here, not at the top: the specs link to this file's tests by line.)
import { MAX_REFS, checkRefs, resolveRefs, withRefs } from "../src/server/agent";

test("a file is named relative to the agent's folder, or in full outside it", () => {
  const session = { cwd: "/w/code" };
  expect(resolveRefs(["src/a.ts"], "/w/code", session)).toEqual(["src/a.ts"]);
  // A spec, while the session runs in the code repo.
  expect(resolveRefs(["specs/quote.feature.md"], "/w/data", session)).toEqual(["/w/data/specs/quote.feature.md"]);
  // A session in a subfolder: files beside it are outside its folder.
  expect(resolveRefs(["pkg/a.ts", "other/b.ts"], "/w/code", { cwd: "/w/code/pkg" })).toEqual(["a.ts", "/w/code/other/b.ts"]);
  // A worktree session is told its own copy of the file.
  const worktree = { repo: "/w/code", path: "/wt/s1" };
  expect(resolveRefs(["src/a.ts"], "/w/code", { cwd: "/wt/s1", worktree })).toEqual(["src/a.ts"]);
  expect(resolveRefs(["specs/q.feature.md"], "/w/data", { cwd: "/wt/s1", worktree })).toEqual(["/w/data/specs/q.feature.md"]);
});

test("the files follow the user's words in one line; a /command goes as it is", () => {
  expect(withRefs("Fix it", ["src/a.ts"])).toBe("Fix it\n\n[Context — file open in SpecDriven: src/a.ts]");
  expect(withRefs("Fix it", ["a.ts", "/w/b.md"])).toBe("Fix it\n\n[Context — files open in SpecDriven: a.ts, /w/b.md]");
  expect(withRefs("", ["a.ts"])).toBe("[Context — file open in SpecDriven: a.ts]");
  expect(withRefs("Fix it", [])).toBe("Fix it");
  expect(withRefs("/compact now", ["a.ts"])).toBe("/compact now");
});

test("only paths inside the open folder are taken", () => {
  expect(checkRefs(undefined)).toEqual([]);
  expect(checkRefs(["specs/a.feature.md", " src\\b.ts ", "specs/a.feature.md"])).toEqual(["specs/a.feature.md", "src/b.ts"]);
  expect(checkRefs("specs/a.md")).toBe(`refs must be a list of at most ${MAX_REFS} paths`);
  expect(checkRefs(Array.from({ length: MAX_REFS + 1 }, (_, i) => `f${i}`))).toBe(`refs must be a list of at most ${MAX_REFS} paths`);
  expect(checkRefs([7])).toBe("refs must be file paths");
  expect(checkRefs(["a\nb"])).toBe("refs must be file paths");
  expect(checkRefs(["/etc/passwd"])).toBe("refs must be paths inside the open folder or the session's folder");
  expect(checkRefs(["specs/../../secret"])).toBe("refs must be paths inside the open folder or the session's folder");
  expect(checkRefs(["C:\\secret"])).toBe("refs must be paths inside the open folder or the session's folder");
});

test("a message's files are shown under it and told to the agent", async () => {
  const fake = register();
  // The first message starts the session with them.
  const res = await api("/api/agent/chat", "POST", { name: "chat", agent: fake.provider.id, prompt: "Start", refs: ["specs/quote.feature.md"] });
  const { id } = (await res.json()) as ChatSessionMeta;
  const session = fake.sessions.at(-1)!;
  await untilStatus(id, "running");
  expect(session.opts.prompt).toBe("Start\n\n[Context — file open in SpecDriven: specs/quote.feature.md]");
  const first = getChatEvents(id).find((e) => e.kind === "user");
  expect(first).toMatchObject({ text: "Start", refs: ["specs/quote.feature.md"] });
  session.host.turnEnded();
  await untilStatus(id, "idle");

  const sent = await api(`/api/agent/chat/${id}/message`, "POST", { text: "Next", refs: ["specs/quote.feature.md", "roadmap/plan.md"] });
  expect(sent.status).toBe(200);
  expect(session.sent.at(-1)).toBe("Next\n\n[Context — files open in SpecDriven: specs/quote.feature.md, roadmap/plan.md]");
  const { event } = (await sent.json()) as { event: ChatEvent };
  expect(event).toMatchObject({ kind: "user", text: "Next", refs: ["specs/quote.feature.md", "roadmap/plan.md"] });
  session.host.turnEnded();
  await untilStatus(id, "idle");

  // A command is the agent's to parse: nothing is added, nothing is shown.
  const command = await api(`/api/agent/chat/${id}/message`, "POST", { text: "/compact", refs: ["specs/quote.feature.md"] });
  expect(session.sent.at(-1)).toBe("/compact");
  expect(((await command.json()) as { event: ChatEvent }).event).not.toHaveProperty("refs");
  session.host.turnEnded();
  await untilStatus(id, "idle");

  // A path that leaves the open folder is refused, and no turn starts.
  const refused = await api(`/api/agent/chat/${id}/message`, "POST", { text: "x", refs: ["../other/secret"] });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: "refs must be paths inside the open folder or the session's folder" });
  expect((await api("/api/agent/chat", "POST", { name: "x", agent: fake.provider.id, refs: ["/abs"] })).status).toBe(400);
  expect(session.sent.at(-1)).toBe("/compact");
});

// specs/agents/agent-pane.feature.md "@ picks a file for the context": the
// message box lists the session folder's files, then the open folder's,
// and a picked file outside the open folder goes by its full path.
import { agentFiles } from "../src/server/agentFiles";
import { forgetRepoFiles } from "../src/server/codeSearch";

test("an absolute path is taken only inside the session's folder", () => {
  expect(checkRefs(["/w/code/src/a.ts"], ["/w/code"])).toEqual(["/w/code/src/a.ts"]);
  expect(checkRefs(["/w/code/src/../src/a.ts", "specs/q.feature.md"], ["/w/code"])).toEqual([
    "/w/code/src/a.ts",
    "specs/q.feature.md",
  ]);
  const refusal = "refs must be paths inside the open folder or the session's folder";
  expect(checkRefs(["/w/code/../secret"], ["/w/code"])).toBe(refusal);
  expect(checkRefs(["/w/codex/a.ts"], ["/w/code"])).toBe(refusal);
  expect(checkRefs(["/w/code"], ["/w/code"])).toBe(refusal);
  expect(checkRefs(["/w/code/a.ts"])).toBe(refusal);
});

test("the session folder's files come first, then the open folder's, each named for where it goes", async () => {
  const code = join(root, "code");
  await Bun.write(join(code, "src", "quoteService.ts"), "");
  await Bun.write(join(code, "README.md"), "");
  await Bun.write(join(code, "build", "out.js"), "");
  await Bun.write(join(code, ".gitignore"), "build/\n");
  await Bun.write(join(data, "specs", "billing", "quotes.feature.md"), "");
  // The app's own store is never offered.
  await Bun.write(join(data, ".specdriven", "automerge", "quotes", "snapshot.bin"), "");

  const hits = await agentFiles(code, data, "quote");
  expect(hits.map((h) => [h.path, h.ref, h.mention, h.open ?? false])).toEqual([
    ["src/quoteService.ts", join(code, "src", "quoteService.ts"), "src/quoteService.ts", false],
    ["specs/billing/quotes.feature.md", "specs/billing/quotes.feature.md", "specs/billing/quotes.feature.md", true],
  ]);
  expect(hits[0]!.name).toBe("quoteService.ts");
  expect(hits[0]!.indexes.length).toBeGreaterThan(0);

  // Nothing typed: the files nearest the top first; ignored ones never.
  const top = await agentFiles(code, data, "");
  expect(top.filter((h) => !h.open).map((h) => h.path)).toEqual([".gitignore", "README.md", "src/quoteService.ts"]);

  // The session in the open folder: one list, named alike.
  const same = await agentFiles(data, data, "quotes");
  expect(same.map((h) => [h.ref, h.mention, h.open ?? false])).toEqual([
    ["specs/billing/quotes.feature.md", "specs/billing/quotes.feature.md", false],
  ]);

  // At most 20 of the session folder's files and 10 of the open folder's.
  for (let i = 0; i < 25; i++) await Bun.write(join(code, "many", `note${i}.md`), "");
  for (let i = 0; i < 15; i++) await Bun.write(join(data, "many", `note${i}.md`), "");
  forgetRepoFiles();
  const capped = await agentFiles(code, data, "note");
  expect([capped.filter((h) => !h.open).length, capped.filter((h) => h.open).length]).toEqual([20, 10]);

  // Through the route.
  const res = await api(`/api/agent/files?folder=${encodeURIComponent(code)}&q=readme`);
  expect(res.status).toBe(200);
  expect(((await res.json()) as { results: { path: string }[] }).results.map((r) => r.path)).toEqual(["README.md"]);
  expect((await api("/api/agent/files?folder=relative")).status).toBe(400);
  expect((await api(`/api/agent/files?folder=${encodeURIComponent(join(root, "missing"))}`)).status).toBe(404);
});

test("a file picked in the session's folder goes with a message, told relative to it", async () => {
  const fake = register();
  const code = join(root, "code");
  const file = join(code, "src", "quoteService.ts");
  await Bun.write(file, "");
  const res = await api("/api/agent/chat", "POST", { name: "chat", agent: fake.provider.id, prompt: "Fix", cwd: code, refs: [file] });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as ChatSessionMeta;
  const session = fake.sessions.at(-1)!;
  await untilStatus(id, "running");
  expect(session.opts.prompt).toBe("Fix\n\n[Context — file open in SpecDriven: src/quoteService.ts]");
  session.host.turnEnded();
  await untilStatus(id, "idle");

  const sent = await api(`/api/agent/chat/${id}/message`, "POST", { text: "Again", refs: [file] });
  expect(sent.status).toBe(200);
  expect(session.sent.at(-1)).toBe("Again\n\n[Context — file open in SpecDriven: src/quoteService.ts]");
  session.host.turnEnded();
  await untilStatus(id, "idle");

  // Another folder's file is still refused.
  const other = await api(`/api/agent/chat/${id}/message`, "POST", { text: "x", refs: [join(root, "elsewhere", "a.ts")] });
  expect(other.status).toBe(400);
});

// specs/agents/mcp-server-for-specs.feature.md "An agent session gets the
// specs server": a session started while a spec folder is open is handed the
// server over that folder, wherever the agent itself works.
// (Imported here, not at the top: the specs link to this file's tests by line.)
import { mkdir } from "node:fs/promises";
import { setSpecsMcpReadOnly } from "../src/server/agentMcp";

test("a session started in a spec folder is handed the specs MCP server over that folder", async () => {
  // The folder as the app keeps it once opened: its own `.specdriven` beside `specs`.
  await mkdir(join(data, ".specdriven"), { recursive: true });
  await writeState({ dataRepo: data, specsMcp: true }, root);
  setSpecsMcpReadOnly(async () => false);
  try {
    const fake = register();
    const { session } = await ready(fake);
    expect(session.opts.mcpServers).toHaveLength(1);
    const [specs] = session.opts.mcpServers!;
    expect(specs).toMatchObject({ name: "specdriven-specs", command: process.execPath, env: {} });
    expect(specs!.args.at(-1)).toBe(data);
    expect(specs!.args[0]).toEndWith(join("src", "mcp", "specs.ts"));

    // An agent working in a code folder reads the same spec folder.
    const code = join(root, "code");
    await Bun.write(join(code, "src", "a.ts"), "");
    const elsewhere = await ready(fake, { cwd: code });
    expect(elsewhere.session.opts.cwd).toBe(code);
    expect(elsewhere.session.opts.mcpServers!.map((s) => [s.name, s.args.at(-1)])).toEqual([["specdriven-specs", data]]);

    // A folder the user cannot push to: the server is told so when the session starts.
    setSpecsMcpReadOnly(async () => true);
    expect((await ready(fake)).session.opts.mcpServers![0]!.env).toEqual({ SPECDRIVEN_SPECS_READONLY: "1" });
  } finally {
    setSpecsMcpReadOnly(null);
  }
});

test("the specs MCP server is switched on and off in Settings, for the sessions started after", async () => {
  await mkdir(join(data, ".specdriven"), { recursive: true });
  setSpecsMcpReadOnly(async () => false);
  try {
    const fake = register();
    // Off by default: the setting is absent and the state says so.
    expect(((await (await api("/api/state")).json()) as { specsMcp: boolean }).specsMcp).toBe(false);
    expect((await ready(fake)).session.opts.mcpServers).toBeUndefined();

    const on = await api("/api/state", "PUT", { specsMcp: true });
    expect(on.status).toBe(200);
    expect(((await on.json()) as { specsMcp: boolean }).specsMcp).toBe(true);
    expect((await readState(root)).specsMcp).toBe(true);
    const running = await ready(fake);
    expect(running.session.opts.mcpServers!.map((s) => s.name)).toEqual(["specdriven-specs"]);

    // Off again: stored as an absent key, and the next session gets none.
    const off = await api("/api/state", "PUT", { specsMcp: false });
    expect(((await off.json()) as { specsMcp: boolean }).specsMcp).toBe(false);
    expect((await readState(root)).specsMcp).toBeUndefined();
    expect((await ready(fake)).session.opts.mcpServers).toBeUndefined();
    // The session started while it was on keeps the server it started with.
    expect(running.session.opts.mcpServers!.map((s) => s.name)).toEqual(["specdriven-specs"]);

    const bad = await api("/api/state", "PUT", { specsMcp: "on" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("specsMcp must be a boolean");
  } finally {
    setSpecsMcpReadOnly(null);
  }
});

test("the demo and the hosted app cannot switch the specs MCP server on", async () => {
  process.env.DEMO_MODE = "1";
  try {
    expect((await api("/api/state", "PUT", { specsMcp: true })).status).toBe(403);
  } finally {
    delete process.env.DEMO_MODE;
  }
  process.env.SPECDRIVEN_HOSTED = "1";
  try {
    expect((await api("/api/state", "PUT", { specsMcp: true })).status).toBe(403);
  } finally {
    delete process.env.SPECDRIVEN_HOSTED;
  }
  expect((await readState(root)).specsMcp).toBeUndefined();
});
