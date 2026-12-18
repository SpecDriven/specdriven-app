// The AI service's vocabulary (specs/agents/ai-service.feature.md,
// docs/ADR/0001-shared-services-for-plugins.md), shared by the server, the
// plugins' host halves and the browser: what can answer (a connection),
// what asks (a use), and which connection and model a use is answered by
// (a pick). Pure on purpose — the browser imports it, so it names nothing
// of the server's.

/**
 * What a use may need of the model that answers it: an answer held to a
 * schema, tools of the caller's, or Anthropic's Messages API itself — a
 * server a caller hands its own client, as Claude Code is handed one.
 */
export type AiNeed = "schema" | "tools" | "anthropic";

export const AI_NEEDS: readonly AiNeed[] = ["schema", "tools", "anthropic"];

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
  /** Why nothing answers it, when nothing does — not said while a use answered only by its own pick has none. */
  problem?: string;
  /**
   * Set for a use answered only by a pick of its own, never the default or
   * the first that answers: what happens while it has none ("Claude Code's
   * own sign-in"), the first entry of its menu.
   */
  unpicked?: string;
}

/** `GET /api/ai`. */
export interface AiDescription {
  /** Why nothing can be set or asked here (the demo, the hosted app, the read-only site). */
  off?: string;
  connections: AiConnectionInfo[];
  /** The models' own servers added here; each is one of the connections too. */
  endpoints: AiEndpointInfo[];
  /** The pick every use follows unless it has its own; null: the first connection that answers. */
  default: AiPick | null;
  uses: AiUseInfo[];
}

/** What a model's own server speaks: an OpenAI-compatible API (LM Studio, Ollama), or Anthropic's Messages API. */
export type AiEndpointKind = "openai" | "anthropic";

export const AI_ENDPOINT_KINDS: readonly AiEndpointKind[] = ["openai", "anthropic"];

/** A model's own server as Settings → AI lists it. The key never leaves the server: only whether one is held. */
export interface AiEndpointInfo {
  /** The connection it is: `endpoint:<id>`. */
  id: string;
  kind: AiEndpointKind;
  baseUrl: string;
  model: string;
  /** The name it goes by in the menus. */
  label: string;
  hasKey: boolean;
  /** Whether the address is somewhere other than this device. */
  remote: boolean;
}

/**
 * A model's own server as a caller that asks it through its own client is
 * handed it (`AiHandle.access`): where it is and its key. Never sent to the
 * browser.
 */
export interface AiServerAccess {
  /** The connection it is: `endpoint:<id>`. */
  connection: string;
  label: string;
  kind: AiEndpointKind;
  baseUrl: string;
  /** The model the pick names, else the server's own. */
  model: string;
  key?: string;
}

/** `POST /api/ai/endpoints`: a server to add. One already kept for the same server and model takes the new key. */
export interface AiEndpointDraft {
  kind: AiEndpointKind;
  /** Empty for Anthropic: its own API. */
  baseUrl: string;
  model: string;
  /** What it goes by; empty, the model's name and the server's host. */
  name?: string;
  /** Kept on this device only, in the secret store. */
  key?: string;
}

/** `POST /api/ai/endpoints/:id/check`: whether the model called the tool it was offered. */
export interface AiEndpointCheck {
  ok: boolean;
  message: string;
}

/** LM Studio's own address, the form's until another is typed. */
export const LM_STUDIO_BASE_URL = "http://localhost:1234/v1";

/** Where Anthropic's API is, until another address is given. */
export const ANTHROPIC_API_URL = "https://api.anthropic.com";

/** A server's address as typed — http(s), without what follows the path — or null when it is none. */
export function normalizeModelUrl(raw: string, kind: AiEndpointKind): string | null {
  const typed = raw.trim() || (kind === "anthropic" ? ANTHROPIC_API_URL : "");
  try {
    const url = new URL(typed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    url.search = "";
    url.username = "";
    url.password = "";
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** Whether an address is somewhere other than this machine. */
export function isRemoteAddress(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return !(host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host));
  } catch {
    return true;
  }
}

/** What a server goes by where it was given no name: its model and where it is. */
export function endpointLabel(model: string, baseUrl: string): string {
  try {
    return `${model} (${new URL(baseUrl).host})`;
  } catch {
    return model;
  }
}

/** `PUT /api/ai`: null takes a pick away. */
export interface AiPatch {
  default?: AiPick | null;
  uses?: Record<string, AiPick | null>;
}

const AGENT_PREFIX = "agent:";
const ENDPOINT_PREFIX = "endpoint:";

/** The connection a model's own server is, by the id it was saved under. */
export const endpointConnection = (id: string): string => `${ENDPOINT_PREFIX}${id}`;

/** Whether a connection is a model's own server. */
export const isEndpointConnection = (connection: string): boolean =>
  connection.startsWith(ENDPOINT_PREFIX) && connection.length > ENDPOINT_PREFIX.length;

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
