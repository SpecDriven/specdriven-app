// The models' own servers as connections of the AI service
// (specs/agents/ai-service.feature.md "A model's own server is a
// connection", "A key stays on this device", "A chat turn with tools"): the
// two clients against a stub server, and the service keeping, asking,
// checking and forgetting a server. No live model is asked.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AI_ENDPOINT_KINDS,
  ANTHROPIC_API_URL,
  LM_STUDIO_BASE_URL,
  endpointConnection,
  endpointLabel,
  isEndpointConnection,
  isRemoteAddress,
  normalizeModelUrl,
  type AiDescription,
  type AiEndpointCheck,
} from "../src/server/aiTypes";
import type { SecretRecord, SecretStore } from "../src/server/secrets";
import { createAgentRegistry, type AgentRegistry } from "../src/plugins/host/agents";
import { AiError, ai as appAi, createAiService, type AiService } from "../src/plugins/host/ai";
import { handleApi } from "../src/server/api";
import { setSecretBackend } from "../src/server/secrets";
import { writeState } from "../src/server/state";
import { anthropicClient } from "../src/plugins/host/aiModels/anthropic";
import {
  EndpointError,
  MOST_ENDPOINTS,
  PROBE_TOOL,
  checkTools,
  createEndpointStore,
  endpointIdOf,
  keyName,
  labelOf,
  realClient,
  savedEndpoints,
  type SavedEndpoint,
} from "../src/plugins/host/aiModels/endpoints";
import { openaiClient, sseData } from "../src/plugins/host/aiModels/openai";
import {
  AiModelError,
  readArguments,
  readJson,
  schemaInWords,
  type AiTurnEvent,
  type ModelAccess,
  type ModelClient,
} from "../src/plugins/host/aiModels/types";
import aiRoutes from "../src/plugins/builtin/ai/host";
import { createRouteRegistry } from "../src/plugins/host/services";
import { Context } from "../src/plugins/kernel";
import { fakeProvider } from "./helpers/fakeAgent";

// ---- a stub server ---------------------------------------------------------

interface Seen {
  method: string;
  path: string;
  auth: string | null;
  key: string | null;
  body: Record<string, unknown> | null;
}

let server: ReturnType<typeof Bun.serve> | null = null;
let seen: Seen[] = [];
let answer: (req: Seen) => Response = () => new Response("not set", { status: 500 });

function stub(): string {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const text = await req.text();
      const one: Seen = {
        method: req.method,
        path: new URL(req.url).pathname,
        auth: req.headers.get("authorization"),
        key: req.headers.get("x-api-key"),
        body: text ? (JSON.parse(text) as Record<string, unknown>) : null,
      };
      seen.push(one);
      return answer(one);
    },
  });
  return `http://127.0.0.1:${server.port}`;
}

const sse = (events: unknown[], named = false): Response =>
  new Response(
    events
      .map((e) =>
        typeof e === "string"
          ? `data: ${e}\n\n`
          : `${named ? `event: ${(e as { type: string }).type}\n` : ""}data: ${JSON.stringify(e)}\n\n`,
      )
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );

async function all(turn: AsyncGenerator<AiTurnEvent>): Promise<AiTurnEvent[]> {
  const out: AiTurnEvent[] = [];
  for await (const event of turn) out.push(event);
  return out;
}

const done = (events: AiTurnEvent[]) => events.find((e) => e.type === "done") as Extract<AiTurnEvent, { type: "done" }>;
const words = (events: AiTurnEvent[]) => events.flatMap((e) => (e.type === "text" ? [e.delta] : []));

const TOOL = { name: "lookup", description: "Look an issue up", parameters: { type: "object", properties: { key: { type: "string" } } } };
const ASK = { system: "Be brief.", messages: [{ role: "user" as const, text: "Which issue?" }], tools: [TOOL] };

beforeEach(() => {
  seen = [];
});

afterEach(async () => {
  await server?.stop(true);
  server = null;
});

// ---- an OpenAI-compatible server -------------------------------------------

test("an OpenAI-compatible server answers a turn in words as they arrive", async () => {
  const baseUrl = `${stub()}/v1`;
  answer = () =>
    sse([{ choices: [{ delta: { content: "It is " } }] }, { choices: [{ delta: { content: "SD-1." } }] }, "[DONE]"]);
  const events = await all(openaiClient({ kind: "openai", baseUrl, model: "qwen3", key: "sk-local" }).turn(ASK));

  expect(words(events)).toEqual(["It is ", "SD-1."]);
  expect(done(events).message).toEqual({ role: "assistant", text: "It is SD-1.", calls: [] });
  expect(seen[0]).toMatchObject({ method: "POST", path: "/v1/chat/completions", auth: "Bearer sk-local" });
  expect(seen[0]!.body).toMatchObject({
    model: "qwen3",
    stream: true,
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: "Which issue?" },
    ],
    tools: [{ type: "function", function: { name: "lookup", description: "Look an issue up" } }],
  });
});

test("the functions a model calls arrive in pieces and are put together", async () => {
  const baseUrl = `${stub()}/v1`;
  answer = () =>
    sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "lookup", arguments: '{"ke' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'y":"SD-1"}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: "call_b", function: { name: "lookup", arguments: "nope" } }] } }] },
      "[DONE]",
    ]);
  const client = openaiClient({ kind: "openai", baseUrl, model: "qwen3" });
  const first = done(await all(client.turn(ASK))).message;
  expect(first.calls).toEqual([
    { id: "call_a", name: "lookup", args: { key: "SD-1" } },
    { id: "call_b", name: "lookup", args: {}, bad: "The arguments were not a JSON object." },
  ]);
  // No key, no Authorization header.
  expect(seen[0]!.auth).toBeNull();

  // The turn goes back with what the tools answered, as chat completions take it.
  answer = () => sse([{ choices: [{ delta: { content: "Done." } }] }, "[DONE]"]);
  await all(
    client.turn({
      ...ASK,
      messages: [...ASK.messages, first, { role: "tool", callId: "call_a", name: "lookup", text: "SD-1 is open" }],
    }),
  );
  expect((seen[1]!.body!.messages as unknown[]).slice(2)).toEqual([
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "call_a", type: "function", function: { name: "lookup", arguments: '{"key":"SD-1"}' } },
        { id: "call_b", type: "function", function: { name: "lookup", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: "call_a", content: "SD-1 is open" },
  ]);
  expect(readArguments("")).toEqual({ args: {} });
});

test("a refused key is said as one, with what the server answered", async () => {
  const baseUrl = `${stub()}/v1`;
  answer = () => Response.json({ error: { message: "Incorrect API key" } }, { status: 401 });
  const client = openaiClient({ kind: "openai", baseUrl, model: "qwen3", key: "wrong" });
  const failed = (await all(client.turn(ASK)).catch((e: unknown) => e)) as AiModelError;
  expect(failed).toBeInstanceOf(AiModelError);
  expect(failed.status).toBe(401);
  expect(failed.message).toBe(`The model's server at ${baseUrl} refused the key: Incorrect API key`);
  expect(failed.details).toMatchObject({ method: "POST", url: `${baseUrl}/chat/completions`, status: 401 });
  // The key is in neither the sentence nor the details.
  expect(JSON.stringify([failed.message, failed.details])).not.toContain("wrong");
});

test("a server lists its models, and a model it does not know is said", async () => {
  const baseUrl = `${stub()}/v1`;
  answer = (req) =>
    req.path.endsWith("/models")
      ? Response.json({ data: [{ id: "qwen3" }, { id: "" }, { id: "gemma" }, {}] })
      : Response.json({ error: "model not found" }, { status: 404 });
  const client = openaiClient({ kind: "openai", baseUrl, model: "llama-9" });
  expect(await client.models()).toEqual(["qwen3", "gemma"]);
  const unknown = (await all(client.turn(ASK)).catch((e: unknown) => e)) as AiModelError;
  expect(unknown.status).toBe(404);
  expect(unknown.message).toBe(
    `The server at ${baseUrl} does not know the model llama-9, or is no OpenAI-compatible server: model not found`,
  );

  // A server that is not there at all.
  await server!.stop(true);
  server = null;
  const gone = (await client.models().catch((e: unknown) => e)) as AiModelError;
  expect(gone.status).toBe(502);
  expect(gone.message).toStartWith(`Could not reach the model's server at ${baseUrl} — is it running?`);
});

test("one answer is held to its schema by the server, and asked in words where the server takes none", async () => {
  const baseUrl = `${stub()}/v1`;
  const schema = { type: "object", properties: { minutes: { type: "number" } }, required: ["minutes"] };
  const client = openaiClient({ kind: "openai", baseUrl, model: "qwen3" });
  answer = () => Response.json({ choices: [{ message: { content: '{"minutes":45}' } }] });
  expect(await client.complete({ system: "Estimate.", prompt: "Ship v2", schema, timeoutMs: 5000 })).toEqual({
    text: '{"minutes":45}',
    structured: { minutes: 45 },
    isError: false,
  });
  expect(seen[0]!.body).toMatchObject({
    stream: false,
    messages: [
      { role: "system", content: "Estimate." },
      { role: "user", content: "Ship v2" },
    ],
    response_format: { type: "json_schema", json_schema: { name: "answer", schema } },
  });

  // A server that refuses the format is asked once more, the schema in words, and a fenced answer still reads.
  seen = [];
  answer = (req) =>
    req.body?.response_format
      ? Response.json({ error: "response_format is not supported" }, { status: 400 })
      : Response.json({ choices: [{ message: { content: '```json\n{"minutes":30}\n```' } }] });
  const second = await client.complete({ system: "Estimate.", prompt: "Ship v2", schema, timeoutMs: 5000 });
  expect(second.structured).toEqual({ minutes: 30 });
  expect(seen).toHaveLength(2);
  expect(seen[1]!.body!.response_format).toBeUndefined();
  expect((seen[1]!.body!.messages as { content: string }[])[0]!.content).toContain(JSON.stringify(schema));

  // With no schema the words are the answer; an empty answer is a failed one.
  answer = () => Response.json({ choices: [{ message: { content: "About an hour." } }] });
  expect(await client.complete({ system: "s", prompt: "p", timeoutMs: 5000 })).toEqual({ text: "About an hour.", isError: false });
  answer = () => Response.json({ choices: [{ message: { content: "" } }] });
  expect((await client.complete({ system: "s", prompt: "p", timeoutMs: 5000 })).isError).toBe(true);
  expect(readJson("not json")).toBeUndefined();
});

// ---- Anthropic's Messages API ----------------------------------------------

const MESSAGE = { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_sequence: null };
const USAGE = { input_tokens: 3, output_tokens: 5 };

test("Anthropic's API answers a turn with its words and the tools it asked for", async () => {
  const baseUrl = stub();
  answer = () =>
    sse(
      [
        { type: "message_start", message: { ...MESSAGE, content: [], stop_reason: null, usage: USAGE } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Looking " } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "it up." } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "lookup", input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"key":"SD-1"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ],
      true,
    );
  const client = anthropicClient({ kind: "anthropic", baseUrl, model: "claude-opus-5-5", key: "sk-ant-test" });
  const events = await all(client.turn(ASK));

  expect(words(events)).toEqual(["Looking ", "it up."]);
  const turn = done(events).message;
  expect(turn.text).toBe("Looking it up.");
  expect(turn.calls).toEqual([{ id: "toolu_1", name: "lookup", args: { key: "SD-1" } }]);
  // The turn as the API wrote it is kept, to go back unchanged.
  expect(turn.raw?.kind).toBe("anthropic");
  // The SDK sends the key as a bearer token.
  expect(seen[0]).toMatchObject({ method: "POST", path: "/v1/messages", auth: "Bearer sk-ant-test" });
  expect(seen[0]!.body).toMatchObject({
    model: "claude-opus-5-5",
    stream: true,
    system: "Be brief.",
    messages: [{ role: "user", content: "Which issue?" }],
    tools: [{ name: "lookup", description: "Look an issue up", input_schema: TOOL.parameters }],
  });

  // The next turn: the kept turn as it came, and the tool's answer in one user message.
  answer = () =>
    sse(
      [
        { type: "message_start", message: { ...MESSAGE, content: [], stop_reason: null, usage: USAGE } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Open." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ],
      true,
    );
  await all(
    client.turn({ ...ASK, messages: [...ASK.messages, turn, { role: "tool", callId: "toolu_1", name: "lookup", text: "SD-1 is open" }] }),
  );
  const sent = seen[1]!.body!.messages as { role: string; content: unknown }[];
  expect(sent[1]).toEqual({ role: "assistant", content: turn.raw!.content });
  expect(sent[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "SD-1 is open" }] });
});

test("one answer from Anthropic's API is held to its schema", async () => {
  const baseUrl = stub();
  const schema = { type: "object", properties: { minutes: { type: "number" } }, required: ["minutes"], additionalProperties: false };
  answer = () =>
    Response.json({ ...MESSAGE, content: [{ type: "text", text: '{"minutes":45}' }], stop_reason: "end_turn", usage: USAGE });
  const client = anthropicClient({ kind: "anthropic", baseUrl, model: "claude-opus-5-5", key: "sk-ant-test" });
  expect(await client.complete({ system: "Estimate.", prompt: "Ship v2", schema, timeoutMs: 5000 })).toEqual({
    text: '{"minutes":45}',
    structured: { minutes: 45 },
    isError: false,
  });
  expect(seen[0]!.body).toMatchObject({
    model: "claude-opus-5-5",
    system: "Estimate.",
    messages: [{ role: "user", content: "Ship v2" }],
    output_config: { format: { type: "json_schema", schema } },
  });

  // A schema the API does not take is asked in words instead.
  seen = [];
  answer = (req) =>
    req.body?.output_config
      ? Response.json({ type: "error", error: { type: "invalid_request_error", message: "schema not supported" } }, { status: 400 })
      : Response.json({ ...MESSAGE, content: [{ type: "text", text: '{"minutes":30}' }], stop_reason: "end_turn", usage: USAGE });
  expect((await client.complete({ system: "Estimate.", prompt: "Ship v2", schema, timeoutMs: 5000 })).structured).toEqual({ minutes: 30 });
  expect(seen).toHaveLength(2);
  expect(String(seen[1]!.body!.system)).toContain(JSON.stringify(schema));

  // A declined answer is a failed one, said plainly.
  answer = () => Response.json({ ...MESSAGE, content: [], stop_reason: "refusal", usage: USAGE });
  expect(await client.complete({ system: "s", prompt: "p", timeoutMs: 5000 })).toEqual({
    text: "The model declined to answer this.",
    isError: true,
  });
});

test("Anthropic's API refusing the key is said as one, and its models are listed", async () => {
  const baseUrl = stub();
  answer = (req) =>
    req.path === "/v1/models"
      ? Response.json({
          data: [
            { id: "claude-opus-5-5", type: "model", display_name: "Claude Opus 5.5", created_at: "2026-01-01T00:00:00Z" },
            { id: "claude-haiku-5-5", type: "model", display_name: "Claude Haiku 5.5", created_at: "2026-01-01T00:00:00Z" },
          ],
          has_more: false,
          first_id: "claude-opus-5-5",
          last_id: "claude-haiku-5-5",
        })
      : Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 });
  const client = anthropicClient({ kind: "anthropic", baseUrl, model: "claude-opus-5-5", key: "sk-ant-wrong" });
  expect(await client.models()).toEqual(["claude-opus-5-5", "claude-haiku-5-5"]);
  const failed = (await all(client.turn(ASK)).catch((e: unknown) => e)) as AiModelError;
  expect(failed).toBeInstanceOf(AiModelError);
  expect(failed.status).toBe(401);
  expect(failed.message).toStartWith(`Anthropic's API at ${baseUrl} refused the key`);
  expect(failed.message).not.toContain("sk-ant-wrong");
});

// ---- the service -----------------------------------------------------------

function section(start: Record<string, unknown> = {}) {
  let kept = { ...start };
  return {
    read: async () => kept,
    write: async (patch: Record<string, unknown>) => {
      const next = { ...kept };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete next[key];
        else if (value !== undefined) next[key] = value;
      }
      kept = next;
    },
    now: () => kept,
  };
}

function secrets(): SecretStore & { now: () => SecretRecord | null } {
  let held: SecretRecord | null = null;
  return {
    load: async () => held,
    save: async (record) => {
      held = { ...record };
    },
    clear: async () => {
      held = null;
    },
    now: () => held,
  };
}

/** A model's server that answers without a network: what it was asked, by model. */
function fakeClients(calls = true) {
  const asked: { access: ModelAccess; what: string }[] = [];
  const client = (access: ModelAccess): ModelClient => ({
    complete: async (req) => {
      asked.push({ access, what: `complete ${req.prompt}` });
      return { text: `${access.model} answered`, isError: false };
    },
    async *turn(req) {
      asked.push({ access, what: `turn ${req.tools.map((t) => t.name).join(",")}` });
      yield { type: "text", delta: "ok" };
      yield {
        type: "done",
        message: {
          role: "assistant",
          text: calls ? "" : "I cannot call tools",
          calls: calls ? req.tools.map((t, i) => ({ id: `c${i}`, name: t.name, args: {} })) : [],
        },
      };
    },
    models: async () => {
      asked.push({ access, what: "models" });
      return ["qwen3", "gemma"];
    },
  });
  return { asked, client };
}

let registry: AgentRegistry;
let off: string | null;

beforeEach(() => {
  registry = createAgentRegistry();
  off = null;
});

function service(opts: { kept?: ReturnType<typeof section>; calls?: boolean } = {}) {
  const kept = opts.kept ?? section();
  const keys = secrets();
  const clients = fakeClients(opts.calls ?? true);
  const ai: AiService = createAiService({
    agents: registry,
    settings: () => kept,
    off: () => off,
    secrets: () => keys,
    client: clients.client,
  });
  return { ai, kept, keys, asked: clients.asked };
}

const claude = () =>
  registry.register(
    fakeProvider({
      id: "claude",
      rank: 10,
      label: "Claude",
      capabilities: { oneShot: true },
      oneShot: async () => ({ text: "Claude answered", isError: false }),
    }).provider,
  );

const LM = { kind: "openai" as const, baseUrl: "http://localhost:1234/v1/", model: "qwen3" };
const REQUEST = { system: "s", prompt: "p", timeoutMs: 1000 };

test("a model's own server is a connection that takes tools", async () => {
  claude();
  const { ai, asked } = service();
  const chat = ai.use({ id: "jira.chat", label: "Jira chat", needs: ["tools"] });
  const estimate = ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  expect((await chat.status()).ready).toBe(false);

  const id = await ai.endpoints.save(LM);
  expect(id).toMatch(/^endpoint:[0-9a-f]{8}$/);
  const now = await ai.describe();
  expect(now.connections.map((c) => [c.id, c.kind, c.capabilities.tools, c.remote])).toEqual([
    ["agent:claude", "agent", false, undefined],
    [id, "endpoint", true, false],
  ]);
  expect(now.endpoints).toEqual([
    { id, kind: "openai", baseUrl: "http://localhost:1234/v1", model: "qwen3", label: "qwen3 (localhost:1234)", hasKey: false, remote: false },
  ]);

  // The use that needs tools is answered by it; the one that needs none still by the first agent.
  expect(await chat.status()).toEqual({ ready: true, connection: id, label: "qwen3 (localhost:1234)", remote: false });
  expect((await estimate.status()).connection).toBe("agent:claude");

  // Picked, it answers one question too, on the model a pick names where it names one.
  await ai.configure({ uses: { "tasks.estimate": { connection: id, model: "gemma" } } });
  expect((await estimate.complete(REQUEST)).text).toBe("gemma answered");
  expect(asked.at(-1)).toMatchObject({ access: { kind: "openai", baseUrl: "http://localhost:1234/v1", model: "gemma" }, what: "complete p" });
});

test("a key is kept in the secret store and never said back", async () => {
  const { ai, kept, keys, asked } = service();
  const id = await ai.endpoints.save({ kind: "anthropic", baseUrl: "", model: "claude-opus-5-5", name: "Opus", key: " sk-ant-secret " });
  const bare = id.slice("endpoint:".length);

  const held = `${bare} anthropic https://api.anthropic.com`;
  expect(keys.now()).toEqual({ [held]: "sk-ant-secret" });
  expect(kept.now()).toEqual({ endpoints: [{ id: bare, kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-5", name: "Opus" }] });
  const now = await ai.describe();
  expect(now.endpoints).toEqual([
    { id, kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-5", label: "Opus", hasKey: true, remote: true },
  ]);
  expect(JSON.stringify([now, kept.now()])).not.toContain("sk-ant-secret");

  // The key goes to the model's server with the call, and nowhere else.
  const use = ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  await use.complete(REQUEST);
  expect(asked.at(-1)!.access).toEqual({ kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-5", key: "sk-ant-secret" });

  // Kept again with no key typed, the same server keeps the key it had; a new key replaces it.
  expect(await ai.endpoints.save({ kind: "anthropic", baseUrl: "https://api.anthropic.com/", model: "claude-opus-5-5" })).toBe(id);
  expect(keys.now()).toEqual({ [held]: "sk-ant-secret" });
  await ai.endpoints.save({ kind: "anthropic", baseUrl: "", model: "claude-opus-5-5", key: "sk-ant-next" });
  expect(keys.now()).toEqual({ [held]: "sk-ant-next" });
  expect((await ai.describe()).endpoints).toHaveLength(1);
});

test("an Anthropic server picked for a use of its own is handed to the caller with its key, and nothing else is", async () => {
  claude();
  const { ai } = service();
  const code = ai.use({ id: "agent-claude.api", label: "Claude Code", needs: ["anthropic"], unpicked: "Claude Code's own sign-in" });
  const lm = await ai.endpoints.save(LM);
  const proxy = await ai.endpoints.save({ kind: "anthropic", baseUrl: "http://localhost:6655/anthropic/", model: "claude-sonnet-5-5", key: "tok" });
  await ai.configure({ default: { connection: proxy } });

  // Neither the default nor the first that answers answers it: it says what is done without a pick.
  expect(await code.status()).toEqual({ ready: false, reason: "Claude Code's own sign-in", unset: true });
  expect(await code.access()).toBeNull();
  const row = (await ai.describe()).uses.find((u) => u.id === "agent-claude.api")!;
  expect(row).toEqual({
    id: "agent-claude.api",
    label: "Claude Code",
    needs: ["anthropic"],
    override: null,
    resolved: null,
    unpicked: "Claude Code's own sign-in",
  });
  // Only the Anthropic server speaks Anthropic's API.
  expect((await ai.describe()).connections.map((c) => [c.id, c.capabilities.anthropic])).toEqual([
    ["agent:claude", false],
    [lm, false],
    [proxy, true],
  ]);

  // Picked for it, the server is handed over with its key, on the model the pick names or the server's own.
  await ai.configure({ uses: { "agent-claude.api": { connection: proxy } } });
  expect(await code.access()).toEqual({
    connection: proxy,
    label: "claude-sonnet-5-5 (localhost:6655)",
    kind: "anthropic",
    baseUrl: "http://localhost:6655/anthropic",
    model: "claude-sonnet-5-5",
    key: "tok",
  });
  await ai.configure({ uses: { "agent-claude.api": { connection: proxy, model: "claude-opus-5-5" } } });
  expect((await code.access())!.model).toBe("claude-opus-5-5");

  // A server that speaks no Anthropic API, or an agent, is said, and handed over to no one.
  for (const connection of [lm, "agent:claude"]) {
    await ai.configure({ uses: { "agent-claude.api": { connection } } });
    const status = await code.status();
    expect(status.ready).toBe(false);
    expect(status.unset).toBeUndefined();
    expect(status.reason).toMatch(/is no Anthropic API server — pick another model for Claude Code in Settings → AI$/);
    expect(await code.access()).toBeNull();
  }

  // A use that follows the default is never handed a key, even by the server the default names.
  const estimate = ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  expect((await estimate.status()).connection).toBe(proxy);
  expect(await estimate.access()).toBeNull();
});

test("a chat turn goes to the connection the use is answered by, and an agent is refused it", async () => {
  claude();
  const { ai, asked } = service();
  const chat = ai.use({ id: "jira.chat", label: "Jira chat", needs: ["tools"] });
  const plain = ai.use({ id: "notes.chat", label: "Notes chat" });

  // With no server, the use that needs tools says why; the one that needs none is on an agent, which takes no conversation.
  const none = (await all(chat.turn(ASK)).catch((e: unknown) => e)) as AiError;
  expect(none).toBeInstanceOf(AiError);
  expect(none.status).toBe(503);
  expect(none.message).toBe("No model set up here takes tools — Jira chat needs one that does");
  const agent = (await all(plain.turn(ASK)).catch((e: unknown) => e)) as AiError;
  expect(agent.message).toBe("Claude takes no conversation — pick another model for Notes chat in Settings → AI");

  const id = await ai.endpoints.save(LM);
  const events = await all(chat.turn(ASK));
  expect(words(events)).toEqual(["ok"]);
  expect(done(events).message.calls).toEqual([{ id: "c0", name: "lookup", args: {} }]);
  expect(asked.at(-1)).toMatchObject({ access: { model: "qwen3" }, what: "turn lookup" });

  // The pick a call names goes with it.
  await all(chat.turn({ ...ASK, pick: { connection: id, model: "gemma" } }));
  expect(asked.at(-1)!.access.model).toBe("gemma");
  expect((await chat.resolve())?.turn).toBeDefined();
  expect((await plain.resolve())?.turn).toBeUndefined();
});

test("removing a server forgets its key and the picks that named it", async () => {
  claude();
  const { ai, kept, keys } = service();
  ai.use({ id: "jira.chat", label: "Jira chat", needs: ["tools"] });
  const id = await ai.endpoints.save({ ...LM, key: "sk-local" });
  const other = await ai.endpoints.save({ ...LM, model: "gemma" });
  await ai.configure({ default: { connection: id }, uses: { "jira.chat": { connection: id }, "tasks.estimate": { connection: other } } });

  await ai.endpoints.remove(id);
  expect(keys.now()).toBeNull();
  expect((await ai.describe()).endpoints.map((e) => e.id)).toEqual([other]);
  expect(kept.now().default).toBeUndefined();
  expect(kept.now().uses).toEqual({ "tasks.estimate": { connection: other } });

  const gone = (await ai.endpoints.remove(id).catch((e: unknown) => e)) as AiError;
  expect(gone.status).toBe(404);
  expect(((await ai.endpoints.remove("agent:claude").catch((e: unknown) => e)) as AiError).status).toBe(404);
});

test("a server is checked by asking its model to call a tool", async () => {
  const able = service();
  const id = await able.ai.endpoints.save(LM);
  expect(await able.ai.endpoints.check(id)).toEqual({
    ok: true,
    message: "qwen3 answered and called the tool: it can be given the uses that need tools.",
  } satisfies AiEndpointCheck);
  expect(able.asked.at(-1)!.what).toBe(`turn ${PROBE_TOOL}`);

  const unable = service({ calls: false });
  const other = await unable.ai.endpoints.save(LM);
  const check = await unable.ai.endpoints.check(other);
  expect(check.ok).toBe(false);
  expect(check.message).toBe(
    'qwen3 answered in words where it was to call a tool ("I cannot call tools") — pick a model that supports tool calling for the uses that need tools.',
  );
  expect(((await unable.ai.endpoints.check("endpoint:nope").catch((e: unknown) => e)) as AiError).status).toBe(404);
});

test("a server's models are listed before it is kept, and with the kept key after", async () => {
  const { ai, asked } = service();
  expect(await ai.endpoints.models({ kind: "openai", baseUrl: "http://localhost:1234/v1", key: "typed" })).toEqual(["qwen3", "gemma"]);
  expect(asked.at(-1)!.access).toMatchObject({ kind: "openai", baseUrl: "http://localhost:1234/v1", key: "typed" });

  const id = await ai.endpoints.save({ ...LM, key: "sk-kept" });
  await ai.endpoints.models({ connection: id });
  expect(asked.at(-1)!.access).toMatchObject({ baseUrl: "http://localhost:1234/v1", key: "sk-kept" });

  expect(((await ai.endpoints.models({ kind: "openai", baseUrl: "ftp://x" }).catch((e: unknown) => e)) as AiError).status).toBe(400);
  expect(((await ai.endpoints.models({ baseUrl: "http://localhost:1/v1" }).catch((e: unknown) => e)) as AiError).status).toBe(400);
});

test("a server that does not read as one is refused, and at most twenty are kept", async () => {
  const { ai } = service();
  const refused = async (draft: unknown) => ((await ai.endpoints.save(draft as never).catch((e: unknown) => e)) as AiError).message;
  expect(await refused({ kind: "gemini", baseUrl: "http://x", model: "m" })).toBe(
    'A server is "openai" (an OpenAI-compatible server) or "anthropic"',
  );
  expect(await refused({ kind: "openai", baseUrl: "", model: "m" })).toBe("The server's address must be an http or https url");
  expect(await refused({ kind: "openai", baseUrl: "file:///etc/passwd", model: "m" })).toBe("The server's address must be an http or https url");
  expect(await refused({ kind: "openai", baseUrl: "http://localhost:1234/v1", model: "--flag" })).toBe(
    "The model's name is needed, as the server names it",
  );
  expect(MOST_ENDPOINTS).toBe(20);
  for (let i = 0; i < MOST_ENDPOINTS; i++) await ai.endpoints.save({ ...LM, model: `m${i}` });
  expect(await refused({ ...LM, model: "one-more" })).toBe("At most 20 servers are kept — remove one first");
});

test("a key goes only to the address it was typed with", async () => {
  const { ai, kept, keys, asked } = service();
  const id = await ai.endpoints.save({ ...LM, key: "sk-local" });
  const bare = id.slice("endpoint:".length);
  const use = ai.use({ id: "tasks.estimate", label: "Estimate a task" });

  // The settings file is written by more than the service (PUT /api/state
  // patches a plugin's section): the kept id is pointed at another address.
  const [entry] = kept.now().endpoints as SavedEndpoint[];
  await kept.write({ endpoints: [{ ...entry!, baseUrl: "https://elsewhere.example/v1" }] });

  // The server at the new address is asked without the key, and none is said to be held.
  expect((await ai.describe()).endpoints).toMatchObject([{ id, baseUrl: "https://elsewhere.example/v1", hasKey: false, remote: true }]);
  await use.complete(REQUEST);
  expect(asked.at(-1)!.access).toEqual({ kind: "openai", baseUrl: "https://elsewhere.example/v1", model: "qwen3" });
  await ai.endpoints.models({ connection: id });
  expect(asked.at(-1)!.access).toEqual({ kind: "openai", baseUrl: "https://elsewhere.example/v1", model: "qwen3" });
  await ai.endpoints.check(id);
  expect(asked.at(-1)!.access.key).toBeUndefined();
  expect(JSON.stringify(asked.map((a) => a.access))).not.toContain("sk-local");

  // So with what the server speaks: the key was typed for an OpenAI-compatible server.
  await kept.write({ endpoints: [{ ...entry!, kind: "anthropic" }] });
  expect((await ai.describe()).endpoints).toMatchObject([{ id, kind: "anthropic", hasKey: false }]);

  // Back at its own address the key answers again; a key typed for the new address replaces it.
  await kept.write({ endpoints: [entry!] });
  await use.complete(REQUEST);
  expect(asked.at(-1)!.access.key).toBe("sk-local");
  await kept.write({ endpoints: [{ ...entry!, baseUrl: "https://elsewhere.example/v1" }] });
  expect(await ai.endpoints.save({ kind: "openai", baseUrl: "https://elsewhere.example/v1", model: "qwen3", key: "sk-there" })).toBe(id);
  expect(keys.now()).toEqual({ [`${bare} openai https://elsewhere.example/v1`]: "sk-there" });

  // Removing the server forgets its key wherever it was kept.
  await kept.write({ endpoints: [entry!] });
  await ai.endpoints.remove(id);
  expect(keys.now()).toBeNull();
});

test("a server pointed elsewhere through the settings route is asked without the kept key", async () => {
  const names = ["SPECDRIVEN_ROOT", "SPECDRIVEN_HOME", "SPECDRIVEN_HOSTED", "SPECDRIVEN_DEMO", "SPECDRIVEN_READONLY"] as const;
  const real = names.map((name) => [name, process.env[name]] as const);
  const root = await mkdtemp(join(tmpdir(), "specdriven-ai-key-"));
  for (const name of names) delete process.env[name];
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = join(root, "home");
  setSecretBackend("ai.keys", null);
  try {
    await writeState({ dataRepo: join(root, "data") }, root);
    const at = stub();
    answer = () => Response.json({ data: [{ id: "qwen3" }] });
    const id = await appAi.endpoints.save({ kind: "openai", baseUrl: `${at}/v1`, model: "qwen3", key: "sk-local" });
    await appAi.endpoints.models({ connection: id });
    expect(seen.at(-1)).toMatchObject({ path: "/v1/models", auth: "Bearer sk-local" });

    // Anything in the page can send this: the same id, another address.
    const bare = id.slice("endpoint:".length);
    const put = await handleApi(
      new Request("http://localhost/api/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pluginSettings: { ai: { endpoints: [{ id: bare, kind: "openai", baseUrl: `${at}/elsewhere/v1`, model: "qwen3" }] } } }),
      }),
    );
    expect(put!.status).toBe(200);
    expect((await appAi.describe()).endpoints).toMatchObject([{ id, baseUrl: `${at}/elsewhere/v1`, hasKey: false }]);
    await appAi.endpoints.models({ connection: id });
    expect(seen.at(-1)).toMatchObject({ path: "/elsewhere/v1/models", auth: null, key: null });
    expect(seen.filter((s) => s.path.startsWith("/elsewhere")).every((s) => s.auth === null && s.key === null)).toBe(true);
  } finally {
    setSecretBackend("ai.keys", null);
    await rm(root, { recursive: true, force: true });
    for (const [name, value] of real) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("the store keeps a server under an id of its own and its key apart, and hands a client both", async () => {
  const kept = section();
  const keys = secrets();
  const store = createEndpointStore({ settings: () => kept, secrets: () => keys });
  const id = await store.save({ ...LM, key: " sk-lm " });
  expect(id).toMatch(/^[0-9a-f]{8}$/);
  // The connection's id carries the saved one, and an agent's is no server's.
  expect(endpointConnection(id)).toBe(`endpoint:${id}`);
  expect(isEndpointConnection(endpointConnection(id))).toBe(true);
  expect(isEndpointConnection("agent:claude")).toBe(false);
  expect(endpointIdOf(endpointConnection(id))).toBe(id);
  expect(endpointIdOf("agent:claude")).toBeNull();
  // The settings name the server; the key is in the secret store alone.
  expect(kept.now()).toEqual({ endpoints: [{ id, kind: "openai", baseUrl: "http://localhost:1234/v1", model: "qwen3" }] });
  expect(keys.now()).toEqual({ [keyName({ id, kind: "openai", baseUrl: "http://localhost:1234/v1" })]: "sk-lm" });
  expect(await store.access(id)).toEqual({ kind: "openai", baseUrl: "http://localhost:1234/v1", model: "qwen3", key: "sk-lm" });
  expect(await store.access("nope0000")).toBeNull();
  const [saved] = await store.saved();
  expect(labelOf(saved!)).toBe("qwen3 (localhost:1234)");
  expect(labelOf({ ...saved!, name: "The office box" })).toBe("The office box");
  expect(await store.list()).toEqual([
    { id: `endpoint:${id}`, kind: "openai", baseUrl: "http://localhost:1234/v1", model: "qwen3", label: "qwen3 (localhost:1234)", hasKey: true, remote: false },
  ]);
  // A refusal is the store's own error, said as it is.
  const refused = await store.save({ kind: "gemini" as never, baseUrl: "http://x", model: "m" }).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(EndpointError);
  await store.remove(id);
  expect(kept.now()).toEqual({});
  expect(keys.now()).toBeNull();
});

test("each kind of server has its client, and the kinds and their usual addresses are the form's", async () => {
  expect(AI_ENDPOINT_KINDS).toEqual(["openai", "anthropic"]);
  expect(LM_STUDIO_BASE_URL).toBe("http://localhost:1234/v1");
  expect(ANTHROPIC_API_URL).toBe("https://api.anthropic.com");
  expect(isRemoteAddress(LM_STUDIO_BASE_URL)).toBe(false);
  expect(isRemoteAddress(ANTHROPIC_API_URL)).toBe(true);
  const baseUrl = stub();
  answer = (req) =>
    req.path === "/v1/models"
      ? Response.json({ data: [{ id: "qwen3" }] })
      : new Response("no such route", { status: 404 });
  // The OpenAI-compatible client asks /models under the address; Anthropic's asks its own API.
  expect(await realClient({ kind: "openai", baseUrl: `${baseUrl}/v1`, model: "qwen3" }).models()).toEqual(["qwen3"]);
  expect(seen.at(-1)).toMatchObject({ method: "GET", path: "/v1/models" });
  answer = () => Response.json({ data: [{ id: "claude-opus-5-5", type: "model" }], has_more: false });
  expect(await realClient({ kind: "anthropic", baseUrl, model: "claude-opus-5-5", key: "sk-ant" }).models()).toEqual(["claude-opus-5-5"]);
});

test("a check asks the model for one tool call and reads whether it came", async () => {
  const able = fakeClients(true).client({ kind: "openai", baseUrl: "http://localhost:1234/v1", model: "qwen3" });
  expect(await checkTools(able, "qwen3")).toEqual({
    ok: true,
    message: "qwen3 answered and called the tool: it can be given the uses that need tools.",
  });
  const unable = fakeClients(false).client({ kind: "openai", baseUrl: "http://localhost:1234/v1", model: "gemma" });
  expect(await checkTools(unable, "gemma")).toMatchObject({ ok: false });
});

test("a stream is read a data line at a time across the pieces it arrives in, and a schema is said in words", async () => {
  const pieces = ["data: one\r\n", ": a comment\n", "event: named\nda", "ta: two\n\ndata:three"];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece));
      controller.close();
    },
  });
  const lines: string[] = [];
  for await (const line of sseData(body)) lines.push(line);
  expect(lines).toEqual(["one", "two", "three"]);
  expect(schemaInWords({ type: "object", required: ["minutes"] })).toBe(
    'Answer with one JSON value that fits this JSON schema, and nothing else — no words around it, no code fence:\n{"type":"object","required":["minutes"]}',
  );
});

test("an address is kept without what follows the path, and said to be outside this device when it is", () => {
  expect(normalizeModelUrl(" http://user:pw@localhost:1234/v1/?x=1#y ", "openai")).toBe("http://localhost:1234/v1");
  expect(normalizeModelUrl("", "anthropic")).toBe("https://api.anthropic.com");
  expect(normalizeModelUrl("", "openai")).toBeNull();
  expect(normalizeModelUrl("localhost:1234", "openai")).toBeNull();
  expect(["http://localhost:1234/v1", "http://127.0.0.1:11434", "http://[::1]:8080", "http://lm.localhost/v1"].some(isRemoteAddress)).toBe(false);
  expect(["https://api.anthropic.com", "http://192.168.1.20:1234/v1", "http://localhost.evil.example/v1", "nonsense"].every(isRemoteAddress)).toBe(true);
  expect(endpointLabel("qwen3", "http://localhost:1234/v1")).toBe("qwen3 (localhost:1234)");
  // What a settings file holds that is no server is left out, not thrown at.
  expect(
    savedEndpoints({
      endpoints: [
        { id: "ab12cd34", kind: "openai", baseUrl: "http://localhost:1234/v1/", model: "qwen3" },
        { id: "ab12cd34", kind: "openai", baseUrl: "http://localhost:1234/v1", model: "again" },
        { id: "bad kind", kind: "gemini", baseUrl: "http://x", model: "m" },
        { id: "nourl000", kind: "openai", baseUrl: "nope", model: "m" },
        "text",
        null,
      ],
    }),
  ).toEqual([{ id: "ab12cd34", kind: "openai", baseUrl: "http://localhost:1234/v1", model: "qwen3" }]);
  expect(savedEndpoints({ endpoints: "none" })).toEqual([]);
});

test("no server is added, asked or removed where the service is off", async () => {
  const { ai, keys, asked } = service();
  const id = await ai.endpoints.save({ ...LM, key: "sk-local" });
  off = "Not available in the hosted app";
  for (const refused of [
    ai.endpoints.save({ ...LM, model: "gemma" }),
    ai.endpoints.remove(id),
    ai.endpoints.check(id),
    ai.endpoints.models({ connection: id }),
  ]) {
    const e = (await refused.catch((err: unknown) => err)) as AiError;
    expect(e).toBeInstanceOf(AiError);
    expect(e.status).toBe(403);
  }
  expect(asked).toEqual([]);
  expect(keys.now()).not.toBeNull();
  const use = ai.use({ id: "jira.chat", label: "Jira chat", needs: ["tools"] });
  expect(await use.status()).toEqual({ ready: false, reason: "Not available in the hosted app" });
});

test("the routes add, list, check and remove a server, and a failing server answers with what it said", async () => {
  const { ai, keys } = service();
  const routes = createRouteRegistry();
  const host = new Context();
  host.provide("routes", routes);
  host.provide("ai", ai);
  host.plugin(aiRoutes);
  const call = (method: string, path: string, body?: unknown): Promise<Response> => {
    const found = routes.match(method, path);
    if (!found) throw new Error(`no ${method} ${path}`);
    return Promise.resolve(
      found.handler(
        new Request(`http://localhost${path}`, {
          method,
          ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
        }),
        found.params,
      ),
    );
  };

  const added = await call("POST", "/api/ai/endpoints", { ...LM, key: "sk-local" });
  expect(added.status).toBe(200);
  const now = (await added.json()) as AiDescription & { added: string };
  expect(now.endpoints.map((e) => e.id)).toEqual([now.added]);
  expect(JSON.stringify(now)).not.toContain("sk-local");
  const path = `/api/ai/endpoints/${encodeURIComponent(now.added)}`;

  expect(await (await call("POST", "/api/ai/models", { connection: now.added })).json()).toEqual({ models: ["qwen3", "gemma"] });
  expect(((await (await call("POST", `${path}/check`)).json()) as AiEndpointCheck).ok).toBe(true);
  expect((await call("POST", "/api/ai/endpoints", { kind: "openai", baseUrl: "nope", model: "m" })).status).toBe(400);
  expect((await call("POST", `/api/ai/endpoints/${encodeURIComponent("endpoint:nope")}/check`)).status).toBe(404);

  const removed = await call("DELETE", path);
  expect(((await removed.json()) as AiDescription).endpoints).toEqual([]);
  expect(keys.now()).toBeNull();

  // A server that fails is answered with its own sentence, status and details — through the real client.
  const baseUrl = `${stub()}/v1`;
  answer = () => Response.json({ error: { message: "Incorrect API key" } }, { status: 401 });
  const real = createAiService({ agents: registry, settings: () => section(), secrets: () => secrets() });
  const realRoutes = createRouteRegistry();
  const realHost = new Context();
  realHost.provide("routes", realRoutes);
  realHost.provide("ai", real);
  realHost.plugin(aiRoutes);
  const found = realRoutes.match("POST", "/api/ai/models")!;
  const failed = await found.handler(
    new Request("http://localhost/api/ai/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "openai", baseUrl, key: "wrong" }),
    }),
    found.params,
  );
  expect(failed.status).toBe(401);
  const said = (await failed.json()) as { error: string; details: { status: number } };
  expect(said.error).toBe(`The model's server at ${baseUrl} refused the key: Incorrect API key`);
  expect(said.details.status).toBe(401);
});
