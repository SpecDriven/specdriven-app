// The models' own servers kept for the AI service
// (specs/agents/ai-service.feature.md "A model's own server is a
// connection", "A key stays on this device"): which servers and which of
// their models, in the `ai` plugin's section of the settings file; a key,
// where a server wants one, in a secret store — on this device only, never
// in settings.yaml and never sent to the browser. The settings file is
// written by more than this module (PUT /api/state patches any plugin's
// section), so a key is kept under its server's id AND address: a list
// rewritten to point a kept id somewhere else finds no key to send there.

import { randomBytes } from "node:crypto";
import {
  AI_ENDPOINT_KINDS,
  endpointConnection,
  endpointLabel,
  isEndpointConnection,
  isModelName,
  isRemoteAddress,
  normalizeModelUrl,
  type AiEndpointCheck,
  type AiEndpointDraft,
  type AiEndpointInfo,
  type AiEndpointKind,
} from "../../../server/aiTypes";
import type { SecretStore } from "../../../server/secrets";
import type { PluginSettings } from "../pluginSettings";
import { anthropicClient } from "./anthropic";
import { openaiClient } from "./openai";
import type { ModelAccess, ModelClient } from "./types";

/** The key of the `ai` section the servers are kept under. */
const ENDPOINTS_KEY = "endpoints";

/** The most servers kept. */
export const MOST_ENDPOINTS = 20;

/** The longest name a server goes by. */
const NAME_CHARS = 60;

export interface SavedEndpoint {
  /** The connection's id after `endpoint:`. */
  id: string;
  kind: AiEndpointKind;
  baseUrl: string;
  model: string;
  name?: string;
}

/** A refusal to keep a server, said as it is to the user. */
export class EndpointError extends Error {}

const isKind = (kind: unknown): kind is AiEndpointKind => AI_ENDPOINT_KINDS.includes(kind as AiEndpointKind);

/** The servers a settings section holds; an entry that does not read as one is left out. */
export function savedEndpoints(section: Record<string, unknown>): SavedEndpoint[] {
  const stored = section[ENDPOINTS_KEY];
  if (!Array.isArray(stored)) return [];
  const out: SavedEndpoint[] = [];
  for (const entry of stored as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const { id, kind, baseUrl, model, name } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !/^[\w.-]{1,64}$/.test(id) || !isKind(kind)) continue;
    if (typeof model !== "string" || !isModelName(model)) continue;
    const url = typeof baseUrl === "string" ? normalizeModelUrl(baseUrl, kind) : null;
    if (!url || out.some((e) => e.id === id)) continue;
    out.push({ id, kind, baseUrl: url, model, ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {}) });
  }
  return out;
}

/** What a saved server goes by in the menus. */
export const labelOf = (e: SavedEndpoint): string => e.name ?? endpointLabel(e.model, e.baseUrl);

/**
 * The name a server's key is kept under: its id with what it speaks and its
 * address ("A server's key stays on this device": a key goes only to the
 * address it was typed with). An id holds no space, so `<id> ` starts the
 * names of one server alone.
 */
export const keyName = (e: Pick<SavedEndpoint, "id" | "kind" | "baseUrl">): string => `${e.id} ${e.kind} ${e.baseUrl}`;

/** The saved id behind a connection's id, or null when it is no server's. */
export const endpointIdOf = (connection: string): string | null =>
  isEndpointConnection(connection) ? connection.slice(connection.indexOf(":") + 1) : null;

export interface EndpointStore {
  saved(): Promise<SavedEndpoint[]>;
  /** The servers as the browser sees them. */
  list(): Promise<AiEndpointInfo[]>;
  /** A saved server with its key, as a client takes it; null when there is none of that id. */
  access(id: string): Promise<ModelAccess | null>;
  /** Keep a server; one already kept for the same server and model takes the new key and name. Its id. */
  save(draft: AiEndpointDraft): Promise<string>;
  /** Forget a server and its key. */
  remove(id: string): Promise<void>;
}

export function createEndpointStore(deps: {
  settings: () => Pick<PluginSettings, "read" | "write">;
  secrets: () => SecretStore;
}): EndpointStore {
  const saved = async (): Promise<SavedEndpoint[]> => {
    try {
      return savedEndpoints(await deps.settings().read());
    } catch {
      // A settings file that cannot be read holds no server.
      return [];
    }
  };
  const keys = async (): Promise<Record<string, string>> => {
    try {
      return { ...((await deps.secrets().load()) ?? {}) };
    } catch {
      return {};
    }
  };
  /** The keys without a server's own, under whatever address it was kept. */
  const keysWithout = async (id: string): Promise<Record<string, string>> =>
    Object.fromEntries(Object.entries(await keys()).filter(([name]) => !name.startsWith(`${id} `)));
  const writeKeys = async (all: Record<string, string>): Promise<void> => {
    if (Object.keys(all).length > 0) await deps.secrets().save(all);
    else await deps.secrets().clear();
  };
  const keepKey = async (of: SavedEndpoint, key: string): Promise<void> =>
    writeKeys({ ...(await keysWithout(of.id)), [keyName(of)]: key });
  const forgetKey = async (id: string): Promise<void> => writeKeys(await keysWithout(id));

  return {
    saved,

    async list() {
      const held = await keys();
      return (await saved()).map((e) => ({
        id: endpointConnection(e.id),
        kind: e.kind,
        baseUrl: e.baseUrl,
        model: e.model,
        label: labelOf(e),
        hasKey: Boolean(held[keyName(e)]),
        remote: isRemoteAddress(e.baseUrl),
      }));
    },

    async access(id) {
      const found = (await saved()).find((e) => e.id === id);
      if (!found) return null;
      const key = (await keys())[keyName(found)];
      return { kind: found.kind, baseUrl: found.baseUrl, model: found.model, ...(key ? { key } : {}) };
    },

    async save(draft) {
      if (!draft || typeof draft !== "object" || !isKind(draft.kind)) {
        throw new EndpointError('A server is "openai" (an OpenAI-compatible server) or "anthropic"');
      }
      const baseUrl = typeof draft.baseUrl === "string" ? normalizeModelUrl(draft.baseUrl, draft.kind) : null;
      if (!baseUrl) throw new EndpointError("The server's address must be an http or https url");
      const model = typeof draft.model === "string" ? draft.model.trim() : "";
      if (!isModelName(model)) throw new EndpointError("The model's name is needed, as the server names it");
      const name = typeof draft.name === "string" ? draft.name.trim().slice(0, NAME_CHARS) : "";
      const key = typeof draft.key === "string" ? draft.key.trim() : "";
      const all = await saved();
      const same = all.find((e) => e.kind === draft.kind && e.baseUrl === baseUrl && e.model === model);
      const id = same?.id ?? randomBytes(4).toString("hex");
      if (!same && all.length >= MOST_ENDPOINTS) {
        throw new EndpointError(`At most ${MOST_ENDPOINTS} servers are kept — remove one first`);
      }
      const entry: SavedEndpoint = { id, kind: draft.kind, baseUrl, model, ...(name ? { name } : same?.name ? { name: same.name } : {}) };
      await deps.settings().write({ [ENDPOINTS_KEY]: same ? all.map((e) => (e.id === id ? entry : e)) : [...all, entry] });
      // A server kept again with no key typed keeps the key it had.
      if (key) await keepKey(entry, key);
      else if (!same) await forgetKey(id);
      return id;
    },

    async remove(id) {
      const rest = (await saved()).filter((e) => e.id !== id);
      await deps.settings().write({ [ENDPOINTS_KEY]: rest.length > 0 ? rest : null });
      await forgetKey(id);
    },
  };
}

/** The client for a model's server. */
export const realClient = (access: ModelAccess): ModelClient =>
  access.kind === "anthropic" ? anthropicClient(access) : openaiClient(access);

/** The tool a checked model is asked to call. */
export const PROBE_TOOL = "report_ready";

/** How long a model gets for the check. */
const CHECK_TIMEOUT_MS = 120_000;

/**
 * "A model is checked before it is trusted with tools": ask a model to call
 * one tool that does nothing, and say whether it did. A failure to reach it
 * is thrown, as an AiModelError.
 */
export async function checkTools(client: ModelClient, model: string): Promise<AiEndpointCheck> {
  let called = false;
  let said = "";
  for await (const event of client.turn({
    system: `This is a check of whether you can call tools. Call the tool ${PROBE_TOOL} once, with no arguments, and write nothing else.`,
    messages: [{ role: "user", text: `Call the tool ${PROBE_TOOL} now.` }],
    tools: [
      {
        name: PROBE_TOOL,
        description: "Report that tools can be called. Takes no arguments.",
        parameters: { type: "object", properties: {} },
      },
    ],
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  })) {
    if (event.type !== "done") continue;
    called = event.message.calls.some((c) => c.name === PROBE_TOOL);
    said = event.message.text.trim();
  }
  if (called) return { ok: true, message: `${model} answered and called the tool: it can be given the uses that need tools.` };
  return {
    ok: false,
    message: `${model} answered in words where it was to call a tool${said ? ` ("${said.slice(0, 120)}")` : ""} — pick a model that supports tool calling for the uses that need tools.`,
  };
}
