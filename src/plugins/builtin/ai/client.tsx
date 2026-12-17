// The AI service's browser half (specs/agents/ai-service.feature.md):
// Settings → AI. One row for the default — the connection and model every
// use is answered by — and one for each use the app and its plugins
// declared, which follows the default until it is given a pick of its own.
// Each row says what answers it now, or why nothing does. A local machine's
// business: not in the demo or the hosted app.

import { useState } from "react";
import type { Context, Plugin } from "../../kernel";
import type { SettingsSectionProps } from "../../client/settings";
import type { AiDescription, AiPatch, AiPick, AiUseInfo } from "../../../server/aiTypes";
import { AiPicker } from "../../../frontend/AiPicker";
import type { AgentModels } from "../../../frontend/AgentModels";
import { aiStore, useAi } from "../../../frontend/ai";
import { manifest } from "./manifest";

/** What a row says under its name: who answers it now, or why nobody does. */
export function answeredBy(use: Pick<AiUseInfo, "resolved" | "problem">): string {
  if (!use.resolved) return use.problem ?? "No model answers this";
  return `Answered by ${use.resolved.label}${use.resolved.model ? ` · ${use.resolved.model}` : ""}`;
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

export function AiSettings({ settings }: Pick<SettingsSectionProps, "settings">) {
  const now = useAi();
  const [refused, setRefused] = useState<string | null>(null);
  const agentModels = (settings.agentModels ?? {}) as AgentModels;
  if (!now) return <p className="hint">Loading…</p>;
  if (now.off) return <p className="hint">{now.off}.</p>;
  if (now.connections.length === 0) {
    return (
      <p className="hint">
        Nothing here answers a question yet — install an agent plugin such as Claude or Codex in Settings → Plugins.
      </p>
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
              <span className={`settings-row-hint${use.resolved ? "" : " ai-use-problem"}`}>{answeredBy(use)}</span>
            </span>
            <AiPicker
              connections={now.connections}
              value={use.override}
              inherit={followsDefault(now)}
              label={use.label}
              agentModels={agentModels}
              onChange={saveUse(use.id)}
            />
          </div>
        ))}
      </div>
      {refused && <p className="error">{refused}</p>}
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
