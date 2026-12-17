// The AI service in the browser (specs/agents/ai-service.feature.md): what
// `GET /api/ai` says — the connections, the default and every use — kept
// for the page, and the pick a dialog's agent and model fields make. A
// dialog that asks a model shows the agent and model Settings → AI keeps
// for its use, and a change in the dialog is kept there for that use; it
// is no longer remembered in the browser.

import { useEffect, useState, useSyncExternalStore } from "react";
import type { AgentChoices, AgentDescriptor } from "../server/agentTypes";
import {
  agentConnection,
  agentOfConnection,
  isModelName,
  type AiDescription,
  type AiEndpointCheck,
  type AiEndpointDraft,
  type AiPatch,
  type AiPick,
} from "../server/aiTypes";
import { chosenModel, type AgentModels, type ModelRow } from "./AgentModels";
import { useAgentChoices } from "./agentChat";

let description: AiDescription | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: AiDescription | null): void {
  description = next;
  for (const l of [...listeners]) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** What the server answered, when it reads as the service's description. */
function described(data: unknown): AiDescription | null {
  const d = data as Partial<AiDescription> | null;
  return d && typeof d === "object" && Array.isArray(d.connections) && Array.isArray(d.uses) ? (d as AiDescription) : null;
}

export const aiStore = {
  get: (): AiDescription | null => description,
  /** For tests, and for a server answer the caller already holds. */
  set,
  subscribe,
  /** Ask the server again; an answer that is not the service's description leaves what there is. */
  load(): Promise<void> {
    loading ??= (async () => {
      try {
        const res = await fetch("/api/ai");
        const next = res.ok ? described(await res.json()) : null;
        if (next) set(next);
      } catch {
        // No server, or an answer that is not the service's: nothing kept.
      } finally {
        loading = null;
      }
    })();
    return loading;
  },
  /** Keep a default or a use's pick; the refusal's words when it was refused, else null. */
  async patch(patch: AiPatch): Promise<string | null> {
    try {
      const res = await fetch("/api/ai", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => null)) as (AiDescription & { error?: string }) | null;
      if (!res.ok) return data?.error ?? `Saving failed (HTTP ${res.status})`;
      const next = described(data);
      if (next) set(next);
      return null;
    } catch {
      return "Could not reach the server — is it running?";
    }
  },
  /** Keep a model's own server; the refusal's words when it was refused, else null. */
  async addEndpoint(draft: AiEndpointDraft): Promise<string | null> {
    const res = await send("POST", "/api/ai/endpoints", draft);
    if (typeof res === "string") return res;
    const next = described(res);
    if (next) set(next);
    return null;
  },
  /** Forget a model's own server; the refusal's words when it was refused, else null. */
  async removeEndpoint(connection: string): Promise<string | null> {
    const res = await send("DELETE", `/api/ai/endpoints/${encodeURIComponent(connection)}`);
    if (typeof res === "string") return res;
    const next = described(res);
    if (next) set(next);
    return null;
  },
  /** Ask a kept server's model to call a tool. */
  async checkEndpoint(connection: string): Promise<AiEndpointCheck> {
    const res = await send("POST", `/api/ai/endpoints/${encodeURIComponent(connection)}/check`);
    if (typeof res === "string") return { ok: false, message: res };
    const check = res as Partial<AiEndpointCheck> | null;
    return { ok: check?.ok === true, message: typeof check?.message === "string" ? check.message : "The server answered nothing readable." };
  },
  /** The models a server lists, or the sentence that says why it listed none. */
  async listModels(draft: Partial<AiEndpointDraft>): Promise<string[] | string> {
    const res = await send("POST", "/api/ai/models", draft);
    if (typeof res === "string") return res;
    const models = (res as { models?: unknown } | null)?.models;
    return Array.isArray(models) ? models.filter((m): m is string => typeof m === "string") : [];
  },
};

/** A call to the service's routes: what it answered, or the refusal's words. */
async function send(method: string, url: string, body?: unknown): Promise<unknown | string> {
  try {
    const res = await fetch(url, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) return data?.error ?? `The server answered HTTP ${res.status}`;
    return data;
  } catch {
    return "Could not reach the server — is it running?";
  }
}

/** The service's description, asked for when a component that shows it mounts; null until it comes. */
export function useAi(): AiDescription | null {
  const now = useSyncExternalStore(subscribe, aiStore.get, aiStore.get);
  useEffect(() => {
    void aiStore.load();
  }, []);
  return now;
}

/** What a model field holds that the server would refuse, or null. */
export function modelProblem(model: string): string | null {
  const m = model.trim();
  if (!m || isModelName(m)) return null;
  return "A model name is letters, digits and . - _ : / @ [ ], like claude-sonnet-4-6.";
}

/** The agents that answer one-shot turns here, by rank. */
export function oneShotAgents(agents: AgentDescriptor[]): AgentDescriptor[] {
  return agents.filter((a) => a.available && a.capabilities.oneShot);
}

/** Where a dialog's agent was remembered before Settings → AI kept it. */
const AGENT_KEY = "specdriven.importAgent";

/**
 * The agent a browser remembers from before Settings → AI, when it is still
 * one that answers; else the first. What a dialog shows until the service
 * has answered, and where the service's route is not there.
 */
export function lastAgent(choices: AgentDescriptor[]): string {
  try {
    const kept = localStorage.getItem(AGENT_KEY);
    if (kept && choices.some((a) => a.id === kept)) return kept;
  } catch {
    // no storage: the first agent
  }
  return choices[0]?.id ?? "";
}

function rememberedAgent(): string | null {
  try {
    return localStorage.getItem(AGENT_KEY);
  } catch {
    return null;
  }
}

function forgetAgent(): void {
  try {
    localStorage.removeItem(AGENT_KEY);
  } catch {
    // no storage: nothing to forget
  }
}

function rememberAgent(agent: string): void {
  try {
    localStorage.setItem(AGENT_KEY, agent);
  } catch {
    // no storage: remembered for this dialog only
  }
}

/** The pick Settings → AI keeps for a use: its own, else the default. */
export function keptPick(now: AiDescription | null, use: string): AiPick | null {
  return now?.uses.find((u) => u.id === use)?.override ?? now?.default ?? null;
}

export interface AgentPick {
  /** The agents that can answer, by rank. */
  choices: AgentDescriptor[];
  /** The one the dialog asks; undefined when none can. */
  chosen: AgentDescriptor | undefined;
  /** What the agent's plugin offers, once it has said. */
  offered: AgentChoices | null;
  /** The Model field's menu and value. */
  menu: ModelRow[];
  model: string;
  /** The model the request names: the one chosen, else the agent's default. */
  sentModel: string;
  badModel: string | null;
  chooseAgent(agent: string): void;
  chooseModel(model: string): void;
}

/**
 * A dialog's agent and model fields for the uses it asks a model for: they
 * start on what Settings → AI keeps for the first of them, and a change is
 * kept there for each. Until the service has answered — and where its route
 * is not there — the agent is the one the browser remembers, or the first.
 */
export function useAgentPick(
  uses: string | readonly string[],
  agents: AgentDescriptor[],
  agentModels: AgentModels = {},
): AgentPick {
  const ids = typeof uses === "string" ? [uses] : uses;
  const choices = oneShotAgents(agents);
  const now = useAi();
  const kept = keptPick(now, ids[0]!);
  const keptAgent = kept ? agentOfConnection(kept.connection) : null;
  const [picked, setPicked] = useState<{ agent: string; model: string } | null>(null);

  // An agent the browser remembers from before Settings → AI becomes the
  // default there, once — it was one memory for every dialog — and is
  // forgotten here.
  const canAdopt = now !== null && !now.off;
  const hasDefault = Boolean(now?.default);
  useEffect(() => {
    if (!canAdopt) return;
    const remembered = rememberedAgent();
    if (remembered === null) return;
    forgetAgent();
    if (!hasDefault && choices.some((a) => a.id === remembered)) {
      void aiStore.patch({ default: { connection: agentConnection(remembered) } });
    }
    // Once per description: `choices` is derived from props that do not change it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAdopt, hasDefault]);

  const chosenId =
    picked?.agent ?? (keptAgent && choices.some((a) => a.id === keptAgent) ? keptAgent : lastAgent(choices));
  const chosen = choices.find((a) => a.id === chosenId) ?? choices[0];
  const offered = useAgentChoices(chosen?.id ?? null);
  const menu: ModelRow[] = offered?.models ?? agentModels[chosen?.id ?? ""] ?? [];
  const model = picked ? picked.model : chosen && keptAgent === chosen.id ? (kept?.model ?? "") : "";
  const sentModel = chosen ? chosenModel(menu, model, offered?.model ?? null) : "";

  /** Keep the pick for every use of the dialog; in the browser where the service cannot. */
  const keep = (agent: string, named: string) => {
    const pick: AiPick = { connection: agentConnection(agent), ...(named && isModelName(named) ? { model: named } : {}) };
    void aiStore.patch({ uses: Object.fromEntries(ids.map((id) => [id, pick])) }).then((refused) => {
      if (refused) rememberAgent(agent);
    });
  };

  return {
    choices,
    chosen,
    offered,
    menu,
    model,
    sentModel,
    badModel: modelProblem(sentModel),
    chooseAgent(agent) {
      // Another agent names its models differently: back to its own default.
      setPicked({ agent, model: "" });
      keep(agent, "");
    },
    chooseModel(named) {
      if (!chosen) return;
      setPicked({ agent: chosen.id, model: named });
      keep(chosen.id, named.trim());
    },
  };
}
