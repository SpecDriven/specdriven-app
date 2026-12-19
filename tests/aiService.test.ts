// The AI service (specs/agents/ai-service.feature.md): one place the app
// and its plugins ask a model, with a default and a pick per use kept in
// Settings → AI. The service is made here over a registry and a settings
// section of its own, so nothing spawns and no file is read; the routes are
// asked through the app's route table, where they are the app's own.

import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi, reloader } from "../src/server/api";
import {
  AI_NEEDS,
  agentConnection,
  agentOfConnection,
  agentPick,
  isConnectionId,
  isModelName,
  isUseId,
  readPick,
  type AiDescription,
} from "../src/server/aiTypes";
import { readState, writeState } from "../src/server/state";
import { agents, createAgentRegistry, type AgentRegistry, type OneShotRequest } from "../src/plugins/host/agents";
import { AiError, NO_MODEL, ai, createAiService, type AiBackend, type AiService } from "../src/plugins/host/ai";
import { builtinManifests } from "../src/plugins/builtin/manifests";
import { pluginStates, syncPlugins } from "../src/plugins/host/loader";
import aiRoutes from "../src/plugins/builtin/ai/host";
import { createRouteRegistry } from "../src/plugins/host/services";
import { Context } from "../src/plugins/kernel";
import { fakeProvider } from "./helpers/fakeAgent";

/** The `ai` section of a settings file, kept in memory. */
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

/** The one-shot turns the fake agents took, by agent. */
let asked: { agent: string; req: OneShotRequest }[];
let registry: AgentRegistry;
let off: string | null;

function agent(id: string, rank: number, label: string, available: () => boolean = () => true) {
  return registry.register(
    fakeProvider({
      id,
      rank,
      label,
      available,
      capabilities: { oneShot: true },
      oneShot: async (req) => {
        asked.push({ agent: id, req });
        return { text: `${label} answered`, isError: false };
      },
    }).provider,
  );
}

function service(kept = section()): { ai: AiService; kept: ReturnType<typeof section> } {
  return { ai: createAiService({ agents: registry, settings: () => kept, off: () => off }), kept };
}

/** A connection a plugin adds: a model's server that takes tools. */
function endpoint(id = "endpoint:lm-studio"): AiBackend & { asked: string[] } {
  const took: string[] = [];
  return {
    id,
    label: "LM Studio",
    kind: "endpoint",
    capabilities: { schema: true, tools: true },
    remote: false,
    available: () => true,
    asked: took,
    complete: async (req) => {
      took.push(req.model ?? "");
      return { text: "local answer", isError: false };
    },
  };
}

const REQUEST = { system: "Answer briefly.", prompt: "How long?", timeoutMs: 1000 };

beforeEach(() => {
  asked = [];
  off = null;
  registry = createAgentRegistry();
});

test("with nothing picked the first agent that answers one-shot turns answers", async () => {
  agent("codex", 20, "Codex");
  agent("claude", 10, "Claude");
  // An agent with no one-shot turns is no connection.
  registry.register(fakeProvider({ id: "pi", rank: 5, label: "Pi" }).provider);
  const { ai } = service();
  const use = ai.use({ id: "tasks.estimate", label: "Estimate a task" });

  expect((await ai.connections.list()).map((c) => c.id)).toEqual(["agent:claude", "agent:codex"]);
  expect(await use.status()).toEqual({ ready: true, connection: "agent:claude", label: "Claude" });
  const answer = await use.complete({ ...REQUEST, cwd: "/tmp/data", schema: { type: "object" } });
  expect(answer.text).toBe("Claude answered");
  // The request reaches the agent as its own one-shot turn.
  expect(asked).toHaveLength(1);
  expect(asked[0]!.req).toMatchObject({
    cwd: "/tmp/data",
    systemPrompt: "Answer briefly.",
    prompt: "How long?",
    schema: { type: "object" },
    timeoutMs: 1000,
  });
  expect(asked[0]!.req.model).toBeUndefined();
});

test("every use follows the default, and a use with a pick of its own follows that", async () => {
  agent("claude", 10, "Claude");
  agent("codex", 20, "Codex");
  const { ai, kept } = service();
  const estimate = ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  const importing = ai.use({ id: "import.propose", label: "Import from Jira/Wiki" });

  await ai.configure({ default: { connection: "agent:codex", model: "gpt-5.5" } });
  expect(await estimate.status()).toMatchObject({ connection: "agent:codex", model: "gpt-5.5" });
  expect(await importing.status()).toMatchObject({ connection: "agent:codex", model: "gpt-5.5" });

  await ai.configure({ uses: { "import.propose": { connection: "agent:claude", model: "claude-sonnet-5-5" } } });
  expect(await estimate.status()).toMatchObject({ connection: "agent:codex" });
  expect(await importing.status()).toMatchObject({ connection: "agent:claude", model: "claude-sonnet-5-5" });
  await importing.complete(REQUEST);
  expect(asked.map((a) => [a.agent, a.req.model])).toEqual([["claude", "claude-sonnet-5-5"]]);
  // Kept in the plugin's section of the settings file, nowhere else.
  expect(kept.now()).toEqual({
    default: { connection: "agent:codex", model: "gpt-5.5" },
    uses: { "import.propose": { connection: "agent:claude", model: "claude-sonnet-5-5" } },
  });

  // Null takes a pick away: the use follows the default again.
  await ai.configure({ uses: { "import.propose": null } });
  expect(await importing.status()).toMatchObject({ connection: "agent:codex", model: "gpt-5.5" });
  expect(kept.now().uses).toBeUndefined();
});

test("a change in the settings is followed at the next call, with nothing declared again", async () => {
  agent("claude", 10, "Claude");
  agent("codex", 20, "Codex");
  const { ai, kept } = service();
  const use = ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  await use.complete(REQUEST);
  // Written by another window, or by hand.
  await kept.write({ default: { connection: "agent:codex" } });
  await use.complete(REQUEST);
  expect(asked.map((a) => a.agent)).toEqual(["claude", "codex"]);
});

test("the pick a call names comes before the ones kept, and its model goes with it", async () => {
  agent("claude", 10, "Claude");
  agent("codex", 20, "Codex");
  const { ai } = service(section({ default: { connection: "agent:claude", model: "claude-opus-5-5" } }));
  const use = ai.use({ id: "import.propose", label: "Import from Jira/Wiki" });

  const named = await use.resolve(agentPick("codex", "gpt-5.5"));
  expect(named).toMatchObject({ connection: "agent:codex", label: "Codex", model: "gpt-5.5" });
  await named!.complete(REQUEST);
  // A model alone is asked of whatever answers.
  await use.complete({ ...REQUEST, pick: agentPick(undefined, "claude-haiku-5-5") });
  expect(asked.map((a) => [a.agent, a.req.model])).toEqual([
    ["codex", "gpt-5.5"],
    ["claude", "claude-haiku-5-5"],
  ]);
});

test("a pick whose agent is gone or cannot answer is passed over", async () => {
  let codexThere = true;
  agent("claude", 10, "Claude");
  const removeCodex = agent("codex", 20, "Codex", () => codexThere);
  const { ai } = service(section({ default: { connection: "agent:codex", model: "gpt-5.5" } }));
  const use = ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  expect(await use.status()).toMatchObject({ connection: "agent:codex" });

  // Its command went away: the next agent answers, on its own model.
  codexThere = false;
  expect(await use.status()).toEqual({ ready: true, connection: "agent:claude", label: "Claude" });
  // Its plugin was removed.
  await removeCodex();
  expect(await use.status()).toMatchObject({ connection: "agent:claude" });
  // A pick a call names for an agent that is not there falls through too.
  expect((await use.resolve(agentPick("pi")))?.connection).toBe("agent:claude");
});

test("a use says why when no model answers it", async () => {
  const { ai } = service();
  const use = ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  expect(await use.status()).toEqual({ ready: false, reason: NO_MODEL });
  expect(await use.resolve()).toBeNull();
  const refused = await use.complete(REQUEST).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(AiError);
  expect((refused as AiError).status).toBe(503);
  expect((refused as AiError).message).toBe(NO_MODEL);
});

test("a use that needs tools is refused on an agent's one-shot turns, with the reason", async () => {
  agent("claude", 10, "Claude");
  const { ai } = service();
  const chat = ai.use({ id: "jira.chat", label: "Jira chat", needs: ["tools"] });

  // No connection takes tools.
  const none = await chat.status();
  expect(none.ready).toBe(false);
  expect(none.reason).toBe("No model set up here takes tools — Jira chat needs one that does");

  // One that does is added: the use is answered by it, the others still by the agent.
  const lm = endpoint();
  const remove = ai.connections.add(lm);
  expect(await chat.status()).toEqual({ ready: true, connection: "endpoint:lm-studio", label: "LM Studio", remote: false });
  const estimate = ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  expect(await estimate.status()).toMatchObject({ connection: "agent:claude" });

  // The agent picked for the chat is said, not passed over: the user picked it.
  await ai.configure({ uses: { "jira.chat": { connection: "agent:claude" } } });
  const picked = await chat.status();
  expect(picked.ready).toBe(false);
  expect(picked.reason).toBe("Claude takes no tools — pick another model for Jira chat in Settings → AI");

  await ai.configure({ uses: { "jira.chat": { connection: "endpoint:lm-studio", model: "qwen3" } } });
  await chat.complete(REQUEST);
  expect(lm.asked).toEqual(["qwen3"]);
  await remove();
  expect((await ai.connections.list()).map((c) => c.id)).toEqual(["agent:claude"]);
});

test("the description lists the connections, the default and every use with what answers it", async () => {
  agent("claude", 10, "Claude");
  agent("codex", 20, "Codex", () => false);
  const { ai } = service(section({ uses: { "tasks.estimate": { connection: "agent:claude", model: "claude-haiku-5-5" } } }));
  ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  ai.use({ id: "jira.chat", label: "Jira chat", needs: ["tools"] });
  const gone = ai.use({ id: "import.propose", label: "Import from Jira/Wiki" });
  gone.dispose();

  expect(await ai.describe()).toEqual({
    connections: [
      { id: "agent:claude", label: "Claude", kind: "agent", agent: "claude", available: true, capabilities: { schema: true, tools: false, anthropic: false } },
      { id: "agent:codex", label: "Codex", kind: "agent", agent: "codex", available: false, capabilities: { schema: true, tools: false, anthropic: false } },
    ],
    endpoints: [],
    default: null,
    uses: [
      {
        id: "tasks.estimate",
        label: "Estimate a task",
        needs: [],
        override: { connection: "agent:claude", model: "claude-haiku-5-5" },
        resolved: { connection: "agent:claude", label: "Claude", model: "claude-haiku-5-5" },
      },
      {
        id: "jira.chat",
        label: "Jira chat",
        needs: ["tools"],
        override: null,
        resolved: null,
        problem: "No model set up here takes tools — Jira chat needs one that does",
      },
    ],
  } satisfies AiDescription);
});

test("a pick that names no connection here, or a model that is no name, is refused", async () => {
  agent("claude", 10, "Claude");
  const { ai, kept } = service();
  const refusal = async (patch: unknown) => {
    const e = await ai.configure(patch as never).catch((err: unknown) => err);
    expect(e).toBeInstanceOf(AiError);
    return [(e as AiError).status, (e as AiError).message];
  };
  expect(await refusal({ default: { connection: "agent:codex" } })).toEqual([400, "No such connection: agent:codex"]);
  expect((await refusal({ default: { connection: "agent:claude", model: "--dangerous" } }))[0]).toBe(400);
  expect((await refusal({ default: "claude" }))[0]).toBe(400);
  expect(await refusal({ uses: { "not a use": { connection: "agent:claude" } } })).toEqual([400, "Not a use: not a use"]);
  expect((await refusal({ uses: [] }))[0]).toBe(400);
  expect(kept.now()).toEqual({});
  // A hand-written section that does not read picks nothing.
  const odd = service(section({ default: { connection: "claude" }, uses: { "tasks.estimate": 7 } })).ai;
  expect(await odd.describe()).toMatchObject({ default: null });
});

test("nothing is asked or set where the service is off", async () => {
  agent("claude", 10, "Claude");
  const { ai, kept } = service();
  const use = ai.use({ id: "tasks.estimate", label: "Estimate a task" });
  off = "This is not available in the hosted app";

  expect(await use.status()).toEqual({ ready: false, reason: off });
  expect(await use.resolve()).toBeNull();
  const refused = await ai.configure({ default: { connection: "agent:claude" } }).catch((e: unknown) => e);
  expect((refused as AiError).status).toBe(403);
  expect(kept.now()).toEqual({});
  expect((await ai.describe()).off).toBe(off);
  expect(asked).toHaveLength(0);
});

test("an agent's connection is named after it, and a pick reads only when well formed", () => {
  expect(agentConnection("claude")).toBe("agent:claude");
  expect(agentOfConnection("agent:claude")).toBe("claude");
  expect(agentOfConnection("endpoint:lm-studio")).toBeNull();
  expect(agentPick("codex", "gpt-5.5")).toEqual({ connection: "agent:codex", model: "gpt-5.5" });
  expect(agentPick()).toEqual({});
  expect(readPick({ connection: "agent:claude", model: " claude-sonnet-5-5 " })).toEqual({
    connection: "agent:claude",
    model: "claude-sonnet-5-5",
  });
  expect(readPick({ connection: "agent:claude", model: "" })).toEqual({ connection: "agent:claude" });
  expect(readPick({ connection: "claude" })).toBeNull();
  expect(readPick({ connection: "agent:claude", model: "two words" })).toBeNull();
  expect(readPick(null)).toBeNull();
  // The names the settings file is allowed to hold: nothing that reads as a flag or a path out.
  expect(["claude-sonnet-5-5", "openai/gpt-5.5", "qwen3:8b", "claude-opus-5-5[1m]"].every(isModelName)).toBe(true);
  expect(["", "--model", "two words", "a".repeat(101)].some(isModelName)).toBe(false);
  expect(["agent:claude", "endpoint:lm-studio"].every(isConnectionId)).toBe(true);
  expect(["claude", "Agent:claude", "agent:", "agent:two words"].some(isConnectionId)).toBe(false);
  expect(["tasks.estimate", "jira.chat", "estimate"].every(isUseId)).toBe(true);
  expect(["", ".hidden", "two words", "a".repeat(65)].some(isUseId)).toBe(false);
  expect(AI_NEEDS).toEqual(["schema", "tools", "anthropic"]);
});

// --- The routes, through the app's table ---------------------------------------

let root: string;
let home: string;
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;
let disposers: (() => void | Promise<void>)[] = [];

async function sandbox(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "specdriven-ai-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-ai-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  await writeState({ dataRepo: join(root, "data") }, root);
  for (const [id, rank, label] of [
    ["claude", 10, "Claude"],
    ["codex", 20, "Codex"],
  ] as const) {
    disposers.push(
      agents.register(
        fakeProvider({
          id,
          rank,
          label,
          capabilities: { oneShot: true },
          oneShot: async (req) => {
            asked.push({ agent: id, req });
            return { text: "ok", isError: false };
          },
        }).provider,
      ),
    );
  }
}

afterEach(async () => {
  if (!root) return;
  reloader.stop();
  for (const dispose of disposers.splice(0)) await dispose();
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  root = "";
  delete process.env.SPECDRIVEN_HOSTED;
  for (const [name, value] of [
    ["SPECDRIVEN_ROOT", realRoot],
    ["SPECDRIVEN_HOME", realHome],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const api = (method: string, body?: unknown): Promise<Response> =>
  handleApi(
    new Request("http://localhost/api/ai", {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    }),
  ) as Promise<Response>;

test("the routes read the picks and keep them in the settings file", async () => {
  await sandbox();
  await syncPlugins((await readState(root)) as Record<string, unknown>);

  const before = (await (await api("GET")).json()) as AiDescription;
  expect(before.connections.map((c) => c.id)).toEqual(["agent:claude", "agent:codex"]);
  expect(before.default).toBeNull();
  // The app's own features are declared: each a row of Settings → AI.
  expect(before.uses.map((u) => u.id)).toEqual(
    expect.arrayContaining(["tasks.estimate", "import.propose", "extract.draft", "extract.link", "extract.refine"]),
  );
  expect(before.uses.find((u) => u.id === "tasks.estimate")?.resolved).toEqual({ connection: "agent:claude", label: "Claude" });

  const put = await api("PUT", {
    default: { connection: "agent:codex" },
    uses: { "import.propose": { connection: "agent:claude", model: "claude-sonnet-5-5" } },
  });
  expect(put.status).toBe(200);
  const after = (await put.json()) as AiDescription;
  expect(after.default).toEqual({ connection: "agent:codex" });
  expect(after.uses.find((u) => u.id === "tasks.estimate")?.resolved).toEqual({ connection: "agent:codex", label: "Codex" });
  expect(after.uses.find((u) => u.id === "import.propose")?.override).toEqual({
    connection: "agent:claude",
    model: "claude-sonnet-5-5",
  });
  const state = (await readState(root)) as Record<string, unknown>;
  expect((state.pluginSettings as Record<string, unknown>).ai).toEqual({
    default: { connection: "agent:codex" },
    uses: { "import.propose": { connection: "agent:claude", model: "claude-sonnet-5-5" } },
  });

  const bad = await api("PUT", { default: { connection: "agent:pi" } });
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: string }).error).toBe("No such connection: agent:pi");
  expect((await api("PUT", "nope")).status).toBe(400);
});

test("the routes answer for the service their host provides, and a refusal keeps its status", async () => {
  agent("claude", 10, "Claude");
  agent("codex", 20, "Codex");
  const { ai: own, kept } = service();
  const routes = createRouteRegistry();
  const host = new Context();
  host.provide("routes", routes);
  host.provide("ai", own);
  const mounted = host.plugin(aiRoutes);
  const call = (method: string, body?: string): Promise<Response> => {
    const found = routes.match(method, "/api/ai");
    if (!found) throw new Error(`no ${method} /api/ai`);
    return Promise.resolve(
      found.handler(
        new Request("http://localhost/api/ai", {
          method,
          ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body }),
        }),
        found.params,
      ),
    );
  };

  expect(((await (await call("GET")).json()) as AiDescription).connections.map((c) => c.id)).toEqual([
    "agent:claude",
    "agent:codex",
  ]);
  // A kept pick comes back in the answer, so the page shows it without asking again.
  const put = await call("PUT", JSON.stringify({ default: { connection: "agent:codex" } }));
  expect(put.status).toBe(200);
  expect(((await put.json()) as AiDescription).default).toEqual({ connection: "agent:codex" });
  expect(kept.now()).toEqual({ default: { connection: "agent:codex" } });

  // The service's refusal keeps its own status and words; a body that is no JSON is a 400.
  const refused = await call("PUT", JSON.stringify({ default: { connection: "agent:pi" } }));
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toBe("No such connection: agent:pi");
  expect((await call("PUT", "{nope")).status).toBe(400);
  off = "Not here";
  expect((await call("PUT", JSON.stringify({ default: null }))).status).toBe(403);
  expect(kept.now()).toEqual({ default: { connection: "agent:codex" } });

  // Unmounted, the routes are gone with it.
  await mounted.dispose();
  expect(routes.match("GET", "/api/ai")).toBeNull();
});

test("the service is the app's own, on no plugin list and with nothing to switch off", async () => {
  await sandbox();
  await writeState({ dataRepo: join(root, "data"), pluginSettings: { ai: { default: { connection: "agent:codex" } } } }, root);
  // A folder with one plugin on: the routes answer all the same.
  await syncPlugins({ plugins: { enabled: ["specs"] } });
  const got = (await (await api("GET")).json()) as AiDescription;
  expect(got.default).toEqual({ connection: "agent:codex" });
  // Settings → Plugins has no row for it, so no switch.
  expect(pluginStates().map((p) => p.id)).not.toContain("ai");
  expect(builtinManifests.map((m) => m.id)).not.toContain("ai");

  // The app's own singleton reads the same settings file.
  const use = ai.use({ id: "test.own-use", label: "A test's use" });
  expect(await use.status()).toMatchObject({ ready: true, connection: "agent:codex" });
  use.dispose();
});

test("the hosted app sets nothing and says why", async () => {
  await sandbox();
  await syncPlugins((await readState(root)) as Record<string, unknown>);
  process.env.SPECDRIVEN_HOSTED = "1";
  const got = (await (await api("GET")).json()) as AiDescription;
  expect(got.off).toBe("This is not available in the hosted app");
  expect(got.uses.every((u) => u.resolved === null)).toBe(true);
  const put = await api("PUT", { default: { connection: "agent:claude" } });
  expect(put.status).toBe(403);
});
