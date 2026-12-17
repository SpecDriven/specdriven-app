// The AI service (specs/agents/ai-service.feature.md, docs/ADR/0001-shared
// -services-for-plugins.md): the one place the app and its plugins ask a
// model. What can answer is a connection — every agent plugin that takes
// one-shot turns is one, through its `oneShot` (./agents.ts), and a plugin
// may add others. What asks is a use: a caller declares it once, and asks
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
  isConnectionId,
  isUseId,
  readPick,
  type AiConnectionInfo,
  type AiDescription,
  type AiNeed,
  type AiPatch,
  type AiPick,
  type AiUseInfo,
} from "../../server/aiTypes";
import { isDemoMode } from "../../server/demoMode";
import { HOSTED_REFUSAL, isHostedMode } from "../../server/hostedMode";
import { getAppRoot } from "../../server/paths";
import { READ_ONLY_REFUSAL, isReadOnlyMode } from "../../server/readOnlyMode";
import { readState, writeState } from "../../server/state";
import type { SpecDrivenState } from "../../server/state";
import { agents as appAgents, type AgentRegistry } from "./agents";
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
  capabilities: Record<AiNeed, boolean>;
  /** The agent behind it, for an agent's connection. */
  agent?: string;
  /** Whether it answers from outside this device, when it knows. */
  remote?: boolean;
  available(): boolean;
  complete(req: AiCompleteRequest & { model?: string }): Promise<AiCompleteResult>;
}

/** The connection and model a use was settled on, ready to ask. */
export interface AiModel extends AiPick {
  /** Who answers, for the caller's words ("Claude could not read the sources"). */
  label: string;
  remote?: boolean;
  complete(req: AiCompleteRequest): Promise<AiCompleteResult>;
}

export interface AiStatus {
  ready: boolean;
  /** Why not, when not. */
  reason?: string;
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
    /** Every connection: the agents' by rank, then the added ones. */
    list(): AiBackend[];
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
}

/** What is said when no connection answers at all. */
export const NO_MODEL = "No model answers here — install an agent plugin such as Claude or Codex in Settings → Plugins";

const LACKS: Record<AiNeed, string> = {
  schema: "cannot hold an answer to a schema",
  tools: "takes no tools",
};

const HAS: Record<AiNeed, string> = {
  schema: "can hold an answer to a schema",
  tools: "takes tools",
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

type Plan = { backend: AiBackend; model?: string } | { reason: string };

export function createAiService(deps: AiDeps): AiService {
  const uses = new Map<string, AiUseSpec>();
  const added: AiBackend[] = [];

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
        capabilities: { schema: true, tools: false },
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

  const backends = (): AiBackend[] => {
    const fromAgents = agentBackends();
    return [...fromAgents, ...added.filter((b) => !fromAgents.some((a) => a.id === b.id))];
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
   * connection that can.
   */
  const plan = async (spec: AiUseSpec, pick?: Partial<AiPick>): Promise<Plan> => {
    const off = deps.off?.() ?? null;
    if (off) return { reason: off };
    const kept = await stored();
    const all = backends();
    const needs = spec.needs ?? [];
    for (const named of [pick, kept.uses[spec.id], kept.default]) {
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
    };
  };

  const info = (b: AiBackend): AiConnectionInfo => ({
    id: b.id,
    label: b.label,
    kind: b.kind,
    available: b.available(),
    capabilities: { schema: b.capabilities.schema, tools: b.capabilities.tools },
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
          if ("reason" in settled) return { ready: false, reason: settled.reason };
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
          ...("reason" in settled ? { problem: settled.reason } : {}),
        });
      }
      return {
        ...(off ? { off } : {}),
        connections: backends().map(info),
        default: kept.default,
        uses: rows,
      };
    },

    async configure(patch) {
      const off = deps.off?.() ?? null;
      if (off) throw new AiError(403, off);
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        throw new AiError(400, "A JSON object body is required");
      }
      const known = backends();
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
          writeState: (state) => writeState(state as SpecDrivenState, getAppRoot()),
        }),
      off: offHere,
    });
  }
  return g[SERVICE] as AiService;
})();

declare module "../kernel" {
  interface Services {
    ai: AiService;
  }
}
