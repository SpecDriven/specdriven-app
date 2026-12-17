// The AI service's vocabulary (specs/agents/ai-service.feature.md,
// docs/ADR/0001-shared-services-for-plugins.md), shared by the server, the
// plugins' host halves and the browser: what can answer (a connection),
// what asks (a use), and which connection and model a use is answered by
// (a pick). Pure on purpose — the browser imports it, so it names nothing
// of the server's.

/** What a use may need of the model that answers it. */
export type AiNeed = "schema" | "tools";

export const AI_NEEDS: readonly AiNeed[] = ["schema", "tools"];

/** A connection and, where one is named, the model asked of it. */
export interface AiPick {
  /** A connection's id: `agent:claude` for an agent plugin's one-shot turns. */
  connection: string;
  /** The model as the connection names it; absent, the connection's own default. */
  model?: string;
}

/** A connection as the browser sees it. */
export interface AiConnectionInfo {
  id: string;
  label: string;
  kind: "agent" | "endpoint";
  /** Whether it can answer now (an agent whose command is there). */
  available: boolean;
  capabilities: Record<AiNeed, boolean>;
  /** The agent behind an agent connection: whose models the picker lists. */
  agent?: string;
  /** Whether it answers from outside this device, when the connection knows. */
  remote?: boolean;
}

/** A use as Settings → AI lists it. */
export interface AiUseInfo {
  id: string;
  label: string;
  needs: AiNeed[];
  /** The pick kept for this use alone; null while it follows the default. */
  override: AiPick | null;
  /** What answers it now, or null when nothing does. */
  resolved: (AiPick & { label: string }) | null;
  /** Why nothing answers it, when nothing does. */
  problem?: string;
}

/** `GET /api/ai`. */
export interface AiDescription {
  /** Why nothing can be set or asked here (the demo, the hosted app, the read-only site). */
  off?: string;
  connections: AiConnectionInfo[];
  /** The pick every use follows unless it has its own; null: the first connection that answers. */
  default: AiPick | null;
  uses: AiUseInfo[];
}

/** `PUT /api/ai`: null takes a pick away. */
export interface AiPatch {
  default?: AiPick | null;
  uses?: Record<string, AiPick | null>;
}

const AGENT_PREFIX = "agent:";

/** The connection an agent plugin's one-shot turns are. */
export const agentConnection = (agent: string): string => `${AGENT_PREFIX}${agent}`;

/** The agent behind a connection's id, or null when it is not an agent's. */
export function agentOfConnection(connection: string): string | null {
  return connection.startsWith(AGENT_PREFIX) && connection.length > AGENT_PREFIX.length
    ? connection.slice(AGENT_PREFIX.length)
    : null;
}

/** The pick a caller names when it was handed an agent and a model (a dialog's fields, a saved job). */
export function agentPick(agent?: string, model?: string): Partial<AiPick> {
  return { ...(agent ? { connection: agentConnection(agent) } : {}), ...(model ? { model } : {}) };
}

/** A model's name as an agent's command or an API takes it. */
export const isModelName = (model: string): boolean => /^(?!-)[\w.:/@[\]-]{1,100}$/.test(model);

/** A connection's id: a kind, a colon, a name. */
export const isConnectionId = (id: string): boolean => /^[a-z][a-z0-9-]{0,31}:[\w.@/-]{1,100}$/.test(id);

/** A use's id: `<plugin>.<use>`, or one word. */
export const isUseId = (id: string): boolean => /^[a-z0-9][\w.-]{0,63}$/i.test(id);

/** A stored or sent pick that reads as one, or null. */
export function readPick(raw: unknown): AiPick | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { connection, model } = raw as Record<string, unknown>;
  if (typeof connection !== "string" || !isConnectionId(connection)) return null;
  if (model === undefined || model === null || model === "") return { connection };
  if (typeof model !== "string" || !isModelName(model.trim())) return null;
  return { connection, model: model.trim() };
}
