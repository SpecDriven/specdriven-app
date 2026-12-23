// The AI service (specs/agents/ai-service.feature.md, docs/ADR/0001-shared
// -services-for-plugins.md): the one place the app and its plugins ask a
// model. What can answer is a connection — every agent plugin that takes
// one-shot turns is one, through its `oneShot` (./agents.ts), and a plugin
// may add others; a model's own server the user adds in Settings → AI — an
// OpenAI-compatible one, or Anthropic's API — is one too (./aiModels). What
// asks is a use: a caller declares it once, and asks
// its handle. Which connection answers a use is settled when it is asked:
// the pick the call names, else the one kept for the use, else the default,
// else the first connection that can — all kept in the `ai` plugin's
// section of the settings file, so Settings → AI changes it with nothing
// remounted.
//
// The service is the app's, like the agents registry, and provided at the
// kernel's root: Import, Extract specs and Estimate ask it whatever a
// folder has switched on. Its routes and its Settings section are the `ai`
// plugin (src/plugins/builtin/ai), which both loaders mount for good.

import { tmpdir } from "node:os";
import type { Disposer } from "../kernel";
import {
  AI_NEEDS,
  agentConnection,
  endpointConnection,
  isConnectionId,
  isRemoteAddress,
  isUseId,
  normalizeModelUrl,
  readPick,
  type AiConnectionInfo,
  type AiDescription,
  type AiEndpointCheck,
  type AiEndpointDraft,
  type AiNeed,
  type AiPatch,
  type AiPick,
  type AiServerAccess,
  type AiUseInfo,
} from "../../server/aiTypes";
import { isDemoMode } from "../../server/demoMode";
import { HOSTED_REFUSAL, isHostedMode } from "../../server/hostedMode";
import { getAppRoot } from "../../server/paths";
import { READ_ONLY_REFUSAL, isReadOnlyMode } from "../../server/readOnlyMode";
import { secretStore, type SecretStore } from "../../server/secrets";
import { readState, updateState } from "../../server/state";
import type { SpecDrivenState } from "../../server/state";
import { agents as appAgents, type AgentRegistry } from "./agents";
import {
  EndpointError,
  checkTools,
  createEndpointStore,
  endpointIdOf,
  labelOf,
  realClient,
} from "./aiModels/endpoints";
import { AiModelError, type AiTurnEvent, type AiTurnRequest, type ModelAccess, type ModelClient } from "./aiModels/types";
import { createPluginSettings, type PluginSettings } from "./pluginSettings";

/** The plugin whose section of the settings file holds the picks. */
const AI_PLUGIN_ID = "ai";

/** What a caller asks the model for; listed in Settings → AI. */
export interface AiUseSpec {
  /** `<plugin>.<use>`: `jira.chat`, `import.propose`. */
  id: string;
  /** The row's name in Settings → AI. */
  label: string;
  /** What the model must be able to do; a connection that cannot is refused with the reason. */
  needs?: readonly AiNeed[];
  /**
   * Set, the use is answered only by a pick of its own — never the default
   * or the first connection that can — and this says what the caller does
   * while it has none ("Claude Code's own sign-in"): the first entry of its
   * menu in Settings → AI.
   */
  unpicked?: string;
}

export interface AiCompleteRequest {
  system: string;
  prompt: string;
  /** A JSON schema the answer must fit, where the connection can hold it to one. */
  schema?: Record<string, unknown>;
  /** Where an agent that can read files runs; a temporary folder when absent. */
  cwd?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface AiCompleteResult {
  text: string;
  structured?: unknown;
  isError: boolean;
}

/** Something that can answer: an agent's one-shot turns, or what a plugin adds. */
export interface AiBackend {
  id: string;
  label: string;
  kind: "agent" | "endpoint";
  /** What it can do; a need it does not name, it lacks. */
  capabilities: Partial<Record<AiNeed, boolean>>;
  /** The agent behind it, for an agent's connection. */
  agent?: string;
  /** Whether it answers from outside this device, when it knows. */
  remote?: boolean;
  available(): boolean;
  complete(req: AiCompleteRequest & { model?: string }): Promise<AiCompleteResult>;
  /** One turn of a conversation asked with the caller's tools, where the connection takes one. */
  turn?(req: AiTurnRequest & { model?: string }): AsyncGenerator<AiTurnEvent>;
}

/** The connection and model a use was settled on, ready to ask. */
export interface AiModel extends AiPick {
  /** Who answers, for the caller's words ("Claude could not read the sources"). */
  label: string;
  remote?: boolean;
  complete(req: AiCompleteRequest): Promise<AiCompleteResult>;
  /** Absent where the connection takes no conversation (an agent's one-shot turns). */
  turn?(req: AiTurnRequest): AsyncGenerator<AiTurnEvent>;
}

export interface AiStatus {
  ready: boolean;
  /** Why not, when not. */
  reason?: string;
  /** Not answered because a use answered only by its own pick has none: the caller does without. */
  unset?: boolean;
  connection?: string;
  label?: string;
  model?: string;
  remote?: boolean;
}

export interface AiHandle {
  readonly spec: AiUseSpec;
  /** Whether a model answers this use now, and which. */
  status(pick?: Partial<AiPick>): Promise<AiStatus>;
  /** What answers this use now — `pick` first, where the call names one — or null. */
  resolve(pick?: Partial<AiPick>): Promise<AiModel | null>;
  /** One answer; an AiError(503) with the reason when nothing answers. */
  complete(req: AiCompleteRequest & { pick?: Partial<AiPick> }): Promise<AiCompleteResult>;
  /**
   * One turn of a conversation: the model's words as they arrive, then the
   * whole turn with the tools it asked for. An AiError(503) with the reason
   * when nothing answers or what answers takes no conversation; a failed
   * call to the model's server is an AiModelError.
   */
  turn(req: AiTurnRequest & { pick?: Partial<AiPick> }): AsyncGenerator<AiTurnEvent>;
  /**
   * The model's own server that answers this use now — its address, its key
   * and the model — for a caller that asks it through a client of its own
   * (Claude Code, handed an Anthropic server). Only for a use answered by a
   * pick of its own (`unpicked`), and only by the pick kept in Settings →
   * AI: a key goes only where the user picked its server. Null otherwise,
   * and where what answers is no server of Settings → AI's.
   */
  access(): Promise<AiServerAccess | null>;
  /** Take the use out of Settings → AI. */
  dispose(): void;
}

/** A refusal with the status a route answers. */
export class AiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface AiService {
  /** Declare a use; the same id again replaces the earlier declaration. */
  use(spec: AiUseSpec): AiHandle;
  connections: {
    /** Add something that answers; the same id again replaces the earlier one. */
    add(backend: AiBackend): Disposer;
    /** Every connection: the agents' by rank, the models' own servers, then the added ones. */
    list(): Promise<AiBackend[]>;
  };
  /** The models' own servers kept in Settings → AI; each is a connection `endpoint:<id>`. */
  endpoints: {
    /** Keep a server and its key; the connection it is. An AiError(400 | 403) says why not. */
    save(draft: AiEndpointDraft): Promise<string>;
    /** Forget a server, its key and the picks that named it. */
    remove(connection: string): Promise<void>;
    /** Ask a kept server's model to call a tool, and say whether it did. */
    check(connection: string): Promise<AiEndpointCheck>;
    /** The models a server lists, before or after it is kept; a key not given is the kept one's. */
    models(draft: Partial<AiEndpointDraft> & { connection?: string }): Promise<string[]>;
  };
  /** The connections, the default and every declared use, as Settings → AI shows them. */
  describe(): Promise<AiDescription>;
  /** Keep a default or a use's pick; an AiError(400 | 403) says why not. */
  configure(patch: AiPatch): Promise<void>;
}

export interface AiDeps {
  agents: AgentRegistry;
  /** The `ai` plugin's section of the settings file. */
  settings: () => Pick<PluginSettings, "read" | "write">;
  /** Why nothing is asked or set here, or null. */
  off?: () => string | null;
  /** Where the servers' keys are kept; nowhere when absent. */
  secrets?: () => SecretStore;
  /** How a server's client is made (tests); the real ones when absent. */
  client?: (access: ModelAccess) => ModelClient;
}

const NO_SECRETS: SecretStore = { load: async () => null, save: async () => {}, clear: async () => {} };

/** What is said when no connection answers at all. */
export const NO_MODEL =
  "No model answers here — install an agent plugin such as Claude or Codex in Settings → Plugins, or add a model's own server in Settings → AI";

const LACKS: Record<AiNeed, string> = {
  schema: "cannot hold an answer to a schema",
  tools: "takes no tools",
  anthropic: "is no Anthropic API server",
};

const HAS: Record<AiNeed, string> = {
  schema: "can hold an answer to a schema",
  tools: "takes tools",
  anthropic: "speaks Anthropic's API",
};

interface Stored {
  default: AiPick | null;
  uses: Record<string, AiPick>;
}

function storedIn(section: Record<string, unknown>): Stored {
  const uses: Record<string, AiPick> = {};
  const raw = section.uses;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      const pick = readPick(value);
      if (pick && isUseId(id)) uses[id] = pick;
    }
  }
  return { default: readPick(section.default), uses };
}

type Plan = { backend: AiBackend; model?: string } | { reason: string; unset?: true };

export function createAiService(deps: AiDeps): AiService {
  const uses = new Map<string, AiUseSpec>();
  const added: AiBackend[] = [];
  const servers = createEndpointStore({ settings: deps.settings, secrets: () => deps.secrets?.() ?? NO_SECRETS });
  const clientFor = (access: ModelAccess): ModelClient => (deps.client ?? realClient)(access);

  /** The client for a kept server, on the model the call names or the server's own. */
  const clientOf = async (id: string, model?: string): Promise<ModelClient> => {
    const access = await servers.access(id);
    if (!access) throw new AiError(503, "That model's server is no longer set up in Settings → AI");
    return clientFor({ ...access, ...(model ? { model } : {}) });
  };

  /** A model's own server as a connection: it holds an answer to a schema and takes tools; Anthropic's speaks its API. */
  const endpointBackends = async (): Promise<AiBackend[]> =>
    (await servers.saved()).map((e) => ({
      id: endpointConnection(e.id),
      label: labelOf(e),
      kind: "endpoint" as const,
      capabilities: { schema: true, tools: true, anthropic: e.kind === "anthropic" },
      remote: isRemoteAddress(e.baseUrl),
      available: () => true,
      complete: async (req) => {
        try {
          return await (await clientOf(e.id, req.model)).complete({
            system: req.system,
            prompt: req.prompt,
            ...(req.schema ? { schema: req.schema } : {}),
            timeoutMs: req.timeoutMs,
            ...(req.signal ? { signal: req.signal } : {}),
          });
        } catch (err) {
          // The server's refusal in its one sentence, as an agent's failed turn is.
          if (err instanceof AiModelError) return { text: err.message, isError: true };
          throw err;
        }
      },
      turn: async function* ({ model, ...req }) {
        yield* (await clientOf(e.id, model)).turn(req);
      },
    }));

  /** An agent plugin's one-shot turns as a connection. */
  const agentBackends = (): AiBackend[] =>
    deps.agents
      .list()
      .filter((p) => p.oneShot)
      .map((p) => ({
        id: agentConnection(p.id),
        label: p.label,
        kind: "agent" as const,
        agent: p.id,
        // A schema is passed on and held to where the agent can; a one-shot
        // turn runs no tools of the caller's.
        capabilities: { schema: true, tools: false, anthropic: false },
        available: () => p.available(),
        complete: (req) =>
          p.oneShot!({
            cwd: req.cwd ?? tmpdir(),
            systemPrompt: req.system,
            prompt: req.prompt,
            ...(req.schema ? { schema: req.schema } : {}),
            ...(req.model ? { model: req.model } : {}),
            timeoutMs: req.timeoutMs,
            ...(req.signal ? { signal: req.signal } : {}),
          }),
      }));

  const backends = async (): Promise<AiBackend[]> => {
    const own = [...agentBackends(), ...(await endpointBackends())];
    return [...own, ...added.filter((b) => !own.some((a) => a.id === b.id))];
  };

  const stored = async (): Promise<Stored> => {
    try {
      return storedIn(await deps.settings().read());
    } catch {
      // A settings file that cannot be read picks nothing.
      return { default: null, uses: {} };
    }
  };

  /**
   * Settle a use: the first pick — the call's, the use's own, the default —
   * that names a connection able to answer now; a pick whose connection is
   * gone or cannot answer is passed over, as an agent that is not installed
   * always was. A connection picked that lacks what the use needs is said,
   * not passed over: the user picked it. With no pick left, the first
   * connection that can — except for a use answered only by its own pick,
   * which then goes unanswered and says what the caller does instead.
   */
  const plan = async (spec: AiUseSpec, pick?: Partial<AiPick>): Promise<Plan> => {
    const off = deps.off?.() ?? null;
    if (off) return { reason: off };
    const kept = await stored();
    const all = await backends();
    const needs = spec.needs ?? [];
    const own = spec.unpicked !== undefined;
    for (const named of own ? [pick, kept.uses[spec.id]] : [pick, kept.uses[spec.id], kept.default]) {
      if (!named?.connection) continue;
      const backend = all.find((b) => b.id === named.connection);
      if (!backend || !backend.available()) continue;
      const lacks = needs.find((n) => !backend.capabilities[n]);
      if (lacks) {
        return { reason: `${backend.label} ${LACKS[lacks]} — pick another model for ${spec.label} in Settings → AI` };
      }
      const model = pick?.model ?? named.model;
      return { backend, ...(model ? { model } : {}) };
    }
    if (own) return { reason: spec.unpicked!, unset: true };
    const able = all.filter((b) => b.available());
    const backend = able.find((b) => needs.every((n) => b.capabilities[n]));
    if (!backend) {
      const lacks = needs.find((n) => able.some((b) => !b.capabilities[n]));
      return {
        reason:
          able.length > 0 && lacks
            ? `No model set up here ${HAS[lacks]} — ${spec.label} needs one that does`
            : NO_MODEL,
      };
    }
    return { backend, ...(pick?.model ? { model: pick.model } : {}) };
  };

  const modelOf = (settled: Extract<Plan, { backend: AiBackend }>): AiModel => {
    const { backend, model } = settled;
    return {
      connection: backend.id,
      label: backend.label,
      ...(model ? { model } : {}),
      ...(backend.remote === undefined ? {} : { remote: backend.remote }),
      complete: (req) => backend.complete({ ...req, ...(model ? { model } : {}) }),
      ...(backend.turn ? { turn: (req) => backend.turn!({ ...req, ...(model ? { model } : {}) }) } : {}),
    };
  };

  const refuseOff = (): void => {
    const off = deps.off?.() ?? null;
    if (off) throw new AiError(403, off);
  };

  const info = (b: AiBackend): AiConnectionInfo => ({
    id: b.id,
    label: b.label,
    kind: b.kind,
    available: b.available(),
    capabilities: {
      schema: b.capabilities.schema === true,
      tools: b.capabilities.tools === true,
      anthropic: b.capabilities.anthropic === true,
    },
    ...(b.agent ? { agent: b.agent } : {}),
    ...(b.remote === undefined ? {} : { remote: b.remote }),
  });

  return {
    use(spec) {
      if (!isUseId(spec.id)) throw new Error(`"${spec.id}" is not a use id`);
      uses.set(spec.id, spec);
      return {
        spec,
        async status(pick) {
          const settled = await plan(spec, pick);
          if ("reason" in settled) return { ready: false, reason: settled.reason, ...(settled.unset ? { unset: true } : {}) };
          const { connection, label, model, remote } = modelOf(settled);
          return {
            ready: true,
            connection,
            label,
            ...(model ? { model } : {}),
            ...(remote === undefined ? {} : { remote }),
          };
        },
        async resolve(pick) {
          const settled = await plan(spec, pick);
          return "reason" in settled ? null : modelOf(settled);
        },
        async complete({ pick, ...req }) {
          const settled = await plan(spec, pick);
          if ("reason" in settled) throw new AiError(503, settled.reason);
          return modelOf(settled).complete(req);
        },
        async *turn({ pick, ...req }) {
          const settled = await plan(spec, pick);
          if ("reason" in settled) throw new AiError(503, settled.reason);
          const model = modelOf(settled);
          if (!model.turn) {
            throw new AiError(503, `${model.label} takes no conversation — pick another model for ${spec.label} in Settings → AI`);
          }
          yield* model.turn(req);
        },
        async access() {
          if (spec.unpicked === undefined) return null;
          const settled = await plan(spec);
          if ("reason" in settled) return null;
          const id = endpointIdOf(settled.backend.id);
          const found = id ? await servers.access(id) : null;
          if (!found) return null;
          return {
            connection: settled.backend.id,
            label: settled.backend.label,
            kind: found.kind,
            baseUrl: found.baseUrl,
            model: settled.model ?? found.model,
            ...(found.key ? { key: found.key } : {}),
          };
        },
        dispose() {
          if (uses.get(spec.id) === spec) uses.delete(spec.id);
        },
      };
    },

    connections: {
      add(backend) {
        if (!isConnectionId(backend.id)) throw new Error(`"${backend.id}" is not a connection id`);
        const earlier = added.findIndex((b) => b.id === backend.id);
        if (earlier >= 0) added.splice(earlier, 1);
        added.push(backend);
        return () => {
          const i = added.indexOf(backend);
          if (i >= 0) added.splice(i, 1);
        };
      },
      list: backends,
    },

    endpoints: {
      async save(draft) {
        refuseOff();
        try {
          return endpointConnection(await servers.save(draft));
        } catch (e) {
          if (e instanceof EndpointError) throw new AiError(400, e.message);
          throw e;
        }
      },

      async remove(connection) {
        refuseOff();
        const id = endpointIdOf(connection);
        if (!id || !(await servers.saved()).some((e) => e.id === id)) throw new AiError(404, `No such server: ${connection.slice(0, 80)}`);
        await servers.remove(id);
        // A pick that named it would only ever be passed over: taken away with it.
        const kept = await stored();
        const rest = Object.fromEntries(Object.entries(kept.uses).filter(([, pick]) => pick.connection !== connection));
        const write: Record<string, unknown> = {};
        if (kept.default?.connection === connection) write.default = null;
        if (Object.keys(rest).length !== Object.keys(kept.uses).length) write.uses = Object.keys(rest).length > 0 ? rest : null;
        if (Object.keys(write).length > 0) await deps.settings().write(write);
      },

      async check(connection) {
        refuseOff();
        const id = endpointIdOf(connection);
        const access = id ? await servers.access(id) : null;
        if (!access) throw new AiError(404, `No such server: ${connection.slice(0, 80)}`);
        return checkTools(clientFor(access), access.model);
      },

      async models(draft) {
        refuseOff();
        const id = draft.connection ? endpointIdOf(draft.connection) : null;
        const kept = id ? await servers.access(id) : null;
        if (draft.connection && !kept) throw new AiError(404, `No such server: ${draft.connection.slice(0, 80)}`);
        const kind = kept?.kind ?? draft.kind;
        if (kind !== "openai" && kind !== "anthropic") throw new AiError(400, 'A server is "openai" or "anthropic"');
        const baseUrl = kept?.baseUrl ?? normalizeModelUrl(typeof draft.baseUrl === "string" ? draft.baseUrl : "", kind);
        if (!baseUrl) throw new AiError(400, "The server's address must be an http or https url");
        const key = (typeof draft.key === "string" && draft.key.trim()) || kept?.key;
        return clientFor({ kind, baseUrl, model: kept?.model ?? "", ...(key ? { key } : {}) }).models();
      },
    },

    async describe() {
      const off = deps.off?.() ?? null;
      const kept = await stored();
      const rows: AiUseInfo[] = [];
      for (const spec of [...uses.values()].sort((a, b) => a.label.localeCompare(b.label))) {
        const settled = await plan(spec);
        const resolved = "reason" in settled ? null : modelOf(settled);
        rows.push({
          id: spec.id,
          label: spec.label,
          needs: AI_NEEDS.filter((n) => spec.needs?.includes(n)),
          override: kept.uses[spec.id] ?? null,
          resolved: resolved
            ? {
                connection: resolved.connection,
                label: resolved.label,
                ...(resolved.model ? { model: resolved.model } : {}),
              }
            : null,
          ...("reason" in settled && !settled.unset ? { problem: settled.reason } : {}),
          ...(spec.unpicked !== undefined ? { unpicked: spec.unpicked } : {}),
        });
      }
      return {
        ...(off ? { off } : {}),
        connections: (await backends()).map(info),
        endpoints: await servers.list(),
        default: kept.default,
        uses: rows,
      };
    },

    async configure(patch) {
      refuseOff();
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        throw new AiError(400, "A JSON object body is required");
      }
      const known = await backends();
      const checked = (raw: unknown, what: string): AiPick | null => {
        if (raw === null) return null;
        const pick = readPick(raw);
        if (!pick) throw new AiError(400, `${what} needs a connection, and a model name where it names a model`);
        if (!known.some((b) => b.id === pick.connection)) {
          throw new AiError(400, `No such connection: ${pick.connection}`);
        }
        return pick;
      };
      const write: Record<string, unknown> = {};
      if (patch.default !== undefined) write.default = checked(patch.default, "The default");
      if (patch.uses !== undefined) {
        if (!patch.uses || typeof patch.uses !== "object" || Array.isArray(patch.uses)) {
          throw new AiError(400, '"uses" must map a use to its pick');
        }
        const next: Record<string, AiPick> = { ...(await stored()).uses };
        for (const [id, raw] of Object.entries(patch.uses)) {
          if (!isUseId(id)) throw new AiError(400, `Not a use: ${id.slice(0, 64)}`);
          const pick = checked(raw, uses.get(id)?.label ?? id);
          if (pick) next[id] = pick;
          else delete next[id];
        }
        write.uses = Object.keys(next).length > 0 ? next : null;
      }
      if (Object.keys(write).length > 0) await deps.settings().write(write);
    },
  };
}

/** Why the service is off here, or null: nothing is asked of a model in the demo, the hosted app or the read-only site. */
function offHere(): string | null {
  if (isHostedMode()) return HOSTED_REFUSAL;
  if (isReadOnlyMode()) return READ_ONLY_REFUSAL;
  if (isDemoMode()) return "The demo asks no model";
  return null;
}

const SERVICE = Symbol.for("specdriven.ai.service");

/** The one service: `bun --hot` keeps globalThis, so the declared uses survive a reload. */
export const ai: AiService = (() => {
  const g = globalThis as Record<symbol, unknown>;
  if (!g[SERVICE]) {
    g[SERVICE] = createAiService({
      agents: appAgents,
      // Read through the app's root each time: a test, or a window, may
      // have moved it since the service was made.
      settings: () =>
        createPluginSettings(AI_PLUGIN_ID, {
          readState: async () => (await readState(getAppRoot())) as Record<string, unknown>,
          updateState: (change) => updateState(change as (state: SpecDrivenState) => SpecDrivenState | null, getAppRoot()),
        }),
      off: offHere,
      // The keys of the models' own servers: this device's secret store, never the settings file.
      secrets: () => secretStore(`${AI_PLUGIN_ID}.keys`),
    });
  }
  return g[SERVICE] as AiService;
})();

declare module "../kernel" {
  interface Services {
    ai: AiService;
  }
}
