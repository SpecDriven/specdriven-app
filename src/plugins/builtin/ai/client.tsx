// The AI service's browser half (specs/agents/ai-service.feature.md):
// Settings → AI. One row for the default — the connection and model every
// use is answered by — and one for each use the app and its plugins
// declared, which follows the default until it is given a pick of its own.
// Each row says what answers it now, or why nothing does. Under them, the
// models' own servers — LM Studio, an Anthropic key — each a connection the
// rows above can pick. A local machine's business: not in the demo or the
// hosted app.

import { useState } from "react";
import type { Context, Plugin } from "../../kernel";
import type { SettingsSectionProps } from "../../client/settings";
import {
  ANTHROPIC_API_URL,
  LM_STUDIO_BASE_URL,
  isRemoteAddress,
  normalizeModelUrl,
  type AiConnectionInfo,
  type AiDescription,
  type AiEndpointCheck,
  type AiEndpointInfo,
  type AiEndpointKind,
  type AiPatch,
  type AiPick,
  type AiUseInfo,
} from "../../../server/aiTypes";
import { AiPicker } from "../../../frontend/AiPicker";
import type { AgentModels } from "../../../frontend/AgentModels";
import { aiStore, useAi } from "../../../frontend/ai";
import { manifest } from "./manifest";

/** What a row says under its name: who answers it now, why nobody does, or what is done while it has no pick. */
export function answeredBy(use: Pick<AiUseInfo, "resolved" | "problem" | "unpicked">): string {
  if (!use.resolved) return use.problem ?? (use.unpicked ? `Not set — ${use.unpicked}` : "No model answers this");
  return `Answered by ${use.resolved.label}${use.resolved.model ? ` · ${use.resolved.model}` : ""}`;
}

/** Whether a row's words say something is wrong, in red: not while a use answered only by its own pick has none. */
export const hasUseProblem = (use: Pick<AiUseInfo, "resolved" | "problem">): boolean => !use.resolved && use.problem !== undefined;

/**
 * The connections a use's menu offers: every one, except for a use answered
 * only by its own pick, whose menu offers only those that can answer it
 * (Claude Code's: the Anthropic API servers), and the pick kept for it.
 */
export function offeredFor(use: Pick<AiUseInfo, "needs" | "unpicked" | "override">, connections: readonly AiConnectionInfo[]): AiConnectionInfo[] {
  if (use.unpicked === undefined) return [...connections];
  return connections.filter((c) => c.id === use.override?.connection || use.needs.every((n) => c.capabilities[n]));
}

/** What the default's menu offers first: the connection that answers while none is picked. */
export function firstThatAnswers(now: AiDescription): string {
  const first = now.connections.find((c) => c.available);
  return first ? `First that answers (${first.label})` : "First that answers";
}

/** What a use's menu offers first: the default, named. */
export function followsDefault(now: AiDescription): string {
  const named = now.default ? now.connections.find((c) => c.id === now.default!.connection) : undefined;
  const first = now.connections.find((c) => c.available);
  const who = named ?? first;
  return who ? `Default (${who.label})` : "Default";
}

const KIND_NAMES: Record<AiEndpointKind, string> = {
  openai: "OpenAI-compatible (LM Studio, Ollama)",
  anthropic: "Anthropic API",
};

/** What a kept server's row says under its name: what it speaks, where it is, and whether a key is held. */
export function serverLine(e: Pick<AiEndpointInfo, "kind" | "baseUrl" | "model" | "hasKey" | "remote">): string {
  return [
    e.kind === "anthropic" ? "Anthropic API" : "OpenAI-compatible",
    e.baseUrl,
    e.model,
    e.hasKey ? "key kept on this device" : "no key",
    e.remote ? "outside this device" : "on this device",
  ].join(" · ");
}

/** What the form says of an address before it is kept, or null where it says nothing. */
export function addressNote(kind: AiEndpointKind, typed: string): string | null {
  const url = normalizeModelUrl(typed, kind);
  if (!url) return typed.trim() ? "An http or https address is needed." : null;
  return isRemoteAddress(url)
    ? "This server is outside this device: what a use asks is sent to it."
    : "This server is on this device: nothing a use asks leaves it.";
}

/**
 * The models' own servers: the ones kept, each with a check of whether its
 * model calls tools, and the form that adds one. The key is typed here and
 * kept by the server; it is never shown again.
 */
export function AiServers({ endpoints }: { endpoints: readonly AiEndpointInfo[] }) {
  const [kind, setKind] = useState<AiEndpointKind>("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [listed, setListed] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const [checks, setChecks] = useState<Record<string, AiEndpointCheck>>({});
  const address = baseUrl.trim() || (kind === "anthropic" ? ANTHROPIC_API_URL : LM_STUDIO_BASE_URL);
  const note = addressNote(kind, address);

  const list = async () => {
    setBusy("list");
    const got = await aiStore.listModels({ kind, baseUrl: address, ...(key.trim() ? { key: key.trim() } : {}) });
    setBusy(null);
    if (typeof got === "string") return setSaid({ ok: false, text: got });
    setListed(got);
    setSaid({ ok: true, text: got.length > 0 ? `The server lists ${got.length} model${got.length === 1 ? "" : "s"}.` : "The server lists no model." });
    if (!model.trim() && got[0]) setModel(got[0]);
  };
  const add = async () => {
    setBusy("add");
    const refused = await aiStore.addEndpoint({
      kind,
      baseUrl: address,
      model: model.trim(),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(key.trim() ? { key: key.trim() } : {}),
    });
    setBusy(null);
    if (refused) return setSaid({ ok: false, text: refused });
    setSaid({ ok: true, text: `${model.trim()} is kept — pick it for the default or for a use above.` });
    setModel("");
    setName("");
    setKey("");
  };
  const check = async (id: string) => {
    setBusy(id);
    const result = await aiStore.checkEndpoint(id);
    setBusy(null);
    setChecks((all) => ({ ...all, [id]: result }));
  };
  const remove = async (id: string) => {
    setBusy(id);
    const refused = await aiStore.removeEndpoint(id);
    setBusy(null);
    if (refused) setSaid({ ok: false, text: refused });
  };

  return (
    <>
      <h4 className="ai-servers-title">Models' own servers</h4>
      <p className="hint">
        A model that answers from its own server — LM Studio or Ollama on this computer, or Anthropic's API with a key.
        Each one kept here can be picked above, and takes the uses that need tools.
      </p>
      {endpoints.length > 0 && (
        <div className="settings-group" role="group" aria-label="Kept servers">
          {endpoints.map((e) => (
            <div className="settings-row ai-server" key={e.id} data-endpoint={e.id}>
              <span className="settings-row-label">
                {e.label}
                <span className="settings-row-hint">{serverLine(e)}</span>
                {checks[e.id] && (
                  <span className={`settings-row-hint${checks[e.id]!.ok ? "" : " ai-use-problem"}`}>{checks[e.id]!.message}</span>
                )}
              </span>
              <button type="button" disabled={busy !== null} onClick={() => void check(e.id)} aria-label={`Check ${e.label}`}>
                {busy === e.id ? "Asking…" : "Check"}
              </button>
              <button type="button" disabled={busy !== null} onClick={() => void remove(e.id)} aria-label={`Remove ${e.label}`}>
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="settings-group" role="group" aria-label="Add a server">
        <label className="settings-row">
          <span className="settings-row-label">Kind</span>
          <select aria-label="Server kind" value={kind} onChange={(e) => setKind(e.target.value as AiEndpointKind)}>
            {(Object.keys(KIND_NAMES) as AiEndpointKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_NAMES[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="settings-row">
          <span className="settings-row-label">
            Address
            {note && <span className="settings-row-hint">{note}</span>}
          </span>
          <input
            type="text"
            aria-label="Server address"
            value={baseUrl}
            placeholder={kind === "anthropic" ? ANTHROPIC_API_URL : LM_STUDIO_BASE_URL}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </label>
        <label className="settings-row">
          <span className="settings-row-label">
            Key
            <span className="settings-row-hint">
              Kept on this device only, never in the settings file. Leave empty for a server that wants none.
            </span>
          </span>
          <input type="password" aria-label="Server key" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
        </label>
        <label className="settings-row">
          <span className="settings-row-label">
            Model
            <span className="settings-row-hint">As the server names it.</span>
          </span>
          <input type="text" aria-label="Model name" list="ai-server-models" value={model} onChange={(e) => setModel(e.target.value)} />
          <datalist id="ai-server-models">
            {listed.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
        <label className="settings-row">
          <span className="settings-row-label">
            Name
            <span className="settings-row-hint">What it goes by in the menus; empty, the model and the server's host.</span>
          </span>
          <input type="text" aria-label="Server name" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="settings-row ai-server-actions">
          <span className="settings-row-label" />
          <button type="button" disabled={busy !== null} onClick={() => void list()}>
            {busy === "list" ? "Asking…" : "List models"}
          </button>
          <button type="button" disabled={busy !== null || !model.trim()} onClick={() => void add()}>
            {busy === "add" ? "Adding…" : "Add"}
          </button>
        </div>
      </div>
      {said && <p className={said.ok ? "hint" : "error"}>{said.text}</p>}
    </>
  );
}

export function AiSettings({ settings }: Pick<SettingsSectionProps, "settings">) {
  const now = useAi();
  const [refused, setRefused] = useState<string | null>(null);
  const agentModels = (settings.agentModels ?? {}) as AgentModels;
  if (!now) return <p className="hint">Loading…</p>;
  if (now.off) return <p className="hint">{now.off}.</p>;
  if (now.connections.length === 0) {
    return (
      <>
        <p className="hint">
          Nothing here answers a question yet — install an agent plugin such as Claude or Codex in Settings → Plugins, or
          add a model's own server below.
        </p>
        <AiServers endpoints={now.endpoints} />
      </>
    );
  }
  const save = async (patch: AiPatch) => setRefused(await aiStore.patch(patch));
  const saveUse = (id: string) => (pick: AiPick | null) => void save({ uses: { [id]: pick } });
  return (
    <>
      <div className="settings-group">
        <div className="settings-row">
          <span className="settings-row-label">
            Default
            <span className="settings-row-hint">What every row below is answered by, unless it is given its own.</span>
          </span>
          <AiPicker
            connections={now.connections}
            value={now.default}
            inherit={firstThatAnswers(now)}
            label="Default"
            agentModels={agentModels}
            onChange={(pick) => void save({ default: pick })}
          />
        </div>
        {now.uses.map((use) => (
          <div className="settings-row" key={use.id} data-use={use.id}>
            <span className="settings-row-label">
              {use.label}
              <span className={`settings-row-hint${hasUseProblem(use) ? " ai-use-problem" : ""}`}>{answeredBy(use)}</span>
            </span>
            <AiPicker
              connections={offeredFor(use, now.connections)}
              value={use.override}
              inherit={use.unpicked ?? followsDefault(now)}
              label={use.label}
              agentModels={agentModels}
              onChange={saveUse(use.id)}
            />
          </div>
        ))}
      </div>
      {refused && <p className="error">{refused}</p>}
      <AiServers endpoints={now.endpoints} />
    </>
  );
}

const plugin: Plugin<Context> = {
  name: manifest.id,
  inject: ["settings"],
  apply(ctx) {
    ctx.effect(() =>
      ctx.need("settings").add({
        id: manifest.id,
        title: "AI",
        hint: "Which model answers when the app or a plugin asks one. Set once here; a dialog that asks a model starts on what this says.",
        // Right before the agents' own sections (Settings → Claude).
        order: 940,
        when: ({ demo, hosted }) => !demo && !hosted,
        Component: AiSettings,
      }),
    );
  },
};

export default plugin;
