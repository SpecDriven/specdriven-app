// The AI service's model field (specs/agents/ai-service.feature.md): which
// connection answers, and which of its models — the two selects Settings →
// AI shows for the default and for each use, and what a plugin shows where
// it lets its own use be picked (`@specdriven/client`). An agent's models
// are the ones its plugin offers, as in every other model menu.

import type { AiConnectionInfo, AiPick } from "../server/aiTypes";
import { ModelSelect, type AgentModels, type ModelRow } from "./AgentModels";
import { useAgentChoices } from "./agentChat";

/** A connection's name in the menu, said to be away when it cannot answer now. */
export function connectionLabel(c: AiConnectionInfo): string {
  return c.available ? c.label : `${c.label} — not available`;
}

export function AiPicker({
  connections,
  value,
  inherit,
  label,
  agentModels = {},
  disabled = false,
  onChange,
}: {
  connections: readonly AiConnectionInfo[];
  /** The pick, or null while it follows `inherit`. */
  value: AiPick | null;
  /** What the menu's first entry says: what answers while nothing is picked. */
  inherit: string;
  /** What is being picked, for the fields' names ("Default", "Jira chat"). */
  label: string;
  /** The models each agent's list in the specifications folder names, by agent id. */
  agentModels?: AgentModels;
  disabled?: boolean;
  onChange: (pick: AiPick | null) => void;
}) {
  const picked = value ? connections.find((c) => c.id === value.connection) : undefined;
  const agent = picked?.agent ?? null;
  const offered = useAgentChoices(agent);
  const menu: ModelRow[] = offered?.models ?? (agent ? (agentModels[agent] ?? []) : []);
  // A pick whose connection is gone stays on show, so the menu never changes it by opening.
  const gone = value && !picked ? value.connection : null;
  return (
    <span className="ai-picker">
      <select
        aria-label={`${label} — answered by`}
        value={value?.connection ?? ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value ? { connection: e.target.value } : null)}
      >
        <option value="">{inherit}</option>
        {connections.map((c) => (
          <option key={c.id} value={c.id}>
            {connectionLabel(c)}
          </option>
        ))}
        {gone && <option value={gone}>{gone} — not installed</option>}
      </select>
      {value && agent && (
        <ModelSelect
          ariaLabel={`${label} — model`}
          models={menu}
          value={value.model ?? ""}
          fallback={offered?.model ?? null}
          onChange={(model) => onChange({ connection: value.connection, model })}
        />
      )}
    </span>
  );
}
