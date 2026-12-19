import { useState, type Ref } from "react";
import {
  ModelSelect,
  backdropDismiss,
  parseConfluencePageUrl,
  parseJiraIssueUrl,
  sameConfluenceBase,
  sameJiraBase,
  useAgentPick,
  type AgentDescriptor,
  type AgentModels,
} from "../../../sdk/client";
import {
  MAX_JIRA_SOURCES,
  MAX_SCENARIOS,
  MAX_WIKI_SOURCES,
  classifyWith,
  type ImportSite,
} from "../server/sources";

/** What a url names in the browser: a Jira issue, a Confluence page, or nothing. */
const classifySource = classifyWith({ parseJiraIssueUrl, parseConfluencePageUrl });

// "Import here…" in a folder's ⋯ menu
// (specs/jira-wiki-import.feature.md): the user collects up
// to five Jira issue urls and five Confluence page urls, picks the agent
// when more than one can answer, and the model it answers with — from the
// models the agent offers (its choices: what its sign-in lists, narrowed by
// the agent's Settings section), the agent's own default chosen, else the first — and Analyze has the server read them and
// propose a feature title and up to fifteen scenarios. Those are reviewed
// here — kept or dropped, renamed — before Create feature writes the file.
// When the sources describe more than fifteen, the dialog says so and
// Continue asks for the rest.

/**
 * The sites an import can read from, by kind — `{ jira: [{ base }], wiki:
 * [{ base }] }` while the Jira and the Confluence plugins are on (`GET
 * /api/import/sites`): what each reader holds a token for on this device. Nothing when the route
 * refuses or the server is away.
 */
export async function fetchImportSites(): Promise<Record<string, ImportSite[]>> {
  try {
    const res = await fetch("/api/import/sites");
    if (!res.ok) return {};
    return (await res.json()) as Record<string, ImportSite[]>;
  } catch {
    return {};
  }
}

/** A url the dialog accepted, with what it names. */
export interface ImportSource {
  url: string;
  kind: "jira" | "wiki";
  /** "ABC-123" for an issue; the page url's last words for a page. */
  label: string;
}

/** A scenario as the review step shows it. */
export interface ReviewScenario {
  name: string;
  body: string;
  sources: string[];
  keep: boolean;
  /** The body is shown. */
  open: boolean;
}

/** What /api/import/propose answers. */
export interface ProposeResult {
  title: string;
  scenarios: { name: string; body: string; sources: string[] }[];
  more: string[];
  agent: string;
  sources: { kind: "jira" | "wiki"; url: string; title: string }[];
}

/** What /api/import/create answers: the feature file written. */
export interface ImportCreateResult {
  fileName: string;
  title: string;
  scenarios: number;
}

/** The review step's state, for the dialog and for tests that start there. */
export interface Proposal {
  title: string;
  scenarios: ReviewScenario[];
  more: string[];
  agent: string;
  sources: ProposeResult["sources"];
}

// The agent and model fields are the AI service's (the app's
// src/frontend/ai.ts): they start on what Settings → AI keeps for the
// import, and a change is kept there.
export { modelProblem, oneShotAgents } from "../../../sdk/client";

/** What the import asks a model for, as Settings → AI lists it. */
const IMPORT_USE = "import.propose";

/** A page url's last path words, for the row's label. */
function pageLabel(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split("/").filter(Boolean).pop() ?? "";
    const words = decodeURIComponent(last.replace(/\+/g, " "));
    return /^\d+$/.test(words) || words.includes(".") || !words ? "Confluence page" : words;
  } catch {
    return "Confluence page";
  }
}

/** The source a url names, as a row, or null when it names none. */
export function sourceRow(url: string): ImportSource | null {
  const ref = classifySource(url);
  if (!ref) return null;
  return { url: ref.url, kind: ref.kind, label: ref.kind === "jira" ? ref.key : pageLabel(ref.url) };
}

/** Which integrations this import takes, set by the toggles in Settings. */
export type ImportMode = "both" | "jira" | "wiki";

/**
 * What stands between the url typed and adding it: nothing (null), or the
 * one sentence the dialog shows under the field. `mode` narrows the kinds the
 * dialog takes (specs/external-links/jira-wiki-import.feature.md "Jira and
 * Confluence imports are switched on in Settings").
 */
export function sourceProblem(
  url: string,
  rows: ImportSource[],
  jiraSites: ImportSite[],
  wikis: ImportSite[],
  mode: ImportMode = "both",
): string | null {
  if (!url.trim()) return null;
  const ref = classifySource(url);
  if (!ref) {
    return mode === "jira"
      ? "Not a Jira issue url — open the issue in the browser and copy the address."
      : mode === "wiki"
        ? "Not a Confluence page url — open the page in the browser and copy the address."
        : "Not a Jira issue or Confluence page url — open it in the browser and copy the address.";
  }
  if (mode === "jira" && ref.kind !== "jira") return "This import takes only Jira issues.";
  if (mode === "wiki" && ref.kind !== "wiki") return "This import takes only Confluence pages.";
  if (rows.some((r) => r.url.toLowerCase() === ref.url.toLowerCase())) return "That one is already in the list.";
  if (ref.kind === "jira") {
    if (rows.filter((r) => r.kind === "jira").length >= MAX_JIRA_SOURCES) {
      return `At most ${MAX_JIRA_SOURCES} Jira issues can be read at once.`;
    }
    if (!jiraSites.some((s) => sameJiraBase(s.base, ref.base))) {
      return `No Jira token for ${ref.base} — add one in Settings → Jira.`;
    }
    return null;
  }
  if (rows.filter((r) => r.kind === "wiki").length >= MAX_WIKI_SOURCES) {
    return `At most ${MAX_WIKI_SOURCES} Confluence pages can be read at once.`;
  }
  if (!wikis.some((w) => sameConfluenceBase(w.base, ref.base))) {
    return `No Confluence token for ${ref.base} — add one in Settings → Confluence.`;
  }
  return null;
}

function review(result: ProposeResult, earlier?: Proposal): Proposal {
  const scenarios = result.scenarios.map((s) => ({ ...s, keep: true, open: false }));
  return {
    title: earlier?.title ?? result.title,
    scenarios: earlier ? [...earlier.scenarios, ...scenarios] : scenarios,
    more: result.more,
    agent: result.agent,
    sources: earlier?.sources ?? result.sources,
  };
}

export function ImportFromJiraWikiDialog({
  folder,
  mode = "both",
  jiraSites,
  wikis,
  agents,
  agentModels = {},
  trapRef,
  initialProposal,
  onCreated,
  onClose,
}: {
  /** The folder the feature lands in, or null for the top level. */
  folder: string | null;
  /**
   * Which integrations are switched on: both (the combined importer), only
   * Jira, or only Confluence (specs/external-links/jira-wiki-import.feature.md).
   */
  mode?: ImportMode;
  jiraSites: ImportSite[];
  wikis: ImportSite[];
  agents: AgentDescriptor[];
  /** The models each agent's Settings section lists, by agent id. */
  agentModels?: AgentModels;
  trapRef?: Ref<HTMLDivElement>;
  /** Start at the review step with this proposal (tests). */
  initialProposal?: Proposal;
  onCreated: (result: ImportCreateResult) => void;
  onClose: () => void;
}) {
  const { choices, chosen, offered, menu, model, sentModel, badModel, chooseAgent, chooseModel: setModel } = useAgentPick(
    IMPORT_USE,
    agents,
    agentModels,
  );
  const [url, setUrl] = useState("");
  const [rows, setRows] = useState<ImportSource[]>([]);
  const [proposal, setProposal] = useState<Proposal | null>(initialProposal ?? null);
  const [busy, setBusy] = useState<"analyze" | "more" | "create" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const problem = sourceProblem(url, rows, jiraSites, wikis, mode);
  // What the heading, the url field and its placeholder say, by mode.
  const title = mode === "jira" ? "Import from Jira" : mode === "wiki" ? "Import from Confluence" : "Import from Jira/Wiki";
  const fieldLabel = mode === "jira" ? "Jira issue url" : mode === "wiki" ? "Confluence page url" : "Jira issue or Confluence page url";
  const urlPlaceholder =
    mode === "wiki" ? "https://wiki.acme.com/spaces/ABC/pages/99999/Page" : "https://jira.acme.com/browse/ABC-123";
  const sourcesWord = mode === "jira" ? "The issues are" : mode === "wiki" ? "The pages are" : "The issues and pages are";

  const add = () => {
    const row = sourceRow(url);
    if (!row || problem) return;
    setRows((prev) => [...prev, row]);
    setUrl("");
    setError(null);
  };

  const propose = async (earlier?: Proposal) => {
    if (busy) return;
    setBusy(earlier ? "more" : "analyze");
    setError(null);
    try {
      const res = await fetch("/api/import/propose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sources: rows.map((r) => r.url),
          ...(mode !== "both" ? { only: mode } : {}),
          ...(chosen ? { agent: chosen.id } : {}),
          ...(sentModel ? { model: sentModel } : {}),
          ...(earlier ? { exclude: earlier.scenarios.map((s) => s.name) } : {}),
        }),
      });
      const data = (await res.json()) as ProposeResult & { error?: string };
      if (!res.ok) {
        setError(data.error ?? `Reading the sources failed (HTTP ${res.status})`);
        return;
      }
      setProposal(review(data, earlier));
    } catch {
      setError("Could not reach the server — is it running?");
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (!proposal || busy) return;
    const kept = proposal.scenarios.filter((s) => s.keep);
    if (!proposal.title.trim() || kept.length === 0) return;
    setBusy("create");
    setError(null);
    try {
      const res = await fetch("/api/import/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folder,
          title: proposal.title.trim(),
          scenarios: kept.map(({ name, body, sources }) => ({ name, body, sources })),
          sources: proposal.sources,
        }),
      });
      const data = (await res.json()) as ImportCreateResult & { error?: string };
      if (!res.ok) {
        setError(data.error ?? `Creating the feature failed (HTTP ${res.status})`);
        return;
      }
      onCreated(data);
    } catch {
      setError("Could not reach the server — is it running?");
    } finally {
      setBusy(null);
    }
  };

  const update = (i: number, patch: Partial<ReviewScenario>) =>
    setProposal((p) => (p ? { ...p, scenarios: p.scenarios.map((s, j) => (j === i ? { ...s, ...patch } : s)) } : p));

  const where = folder ? (
    <>
      in <strong>{folder}</strong>
    </>
  ) : (
    "at the top level"
  );
  const kept = proposal?.scenarios.filter((s) => s.keep).length ?? 0;

  return (
    <div className="dialog-backdrop" {...backdropDismiss(onClose)}>
      <div
        className="dialog modal-dialog confluence-dialog import-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={trapRef}
        onClick={(e) => e.stopPropagation()}
      >
        {proposal === null ? (
          <form
            className="modal-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (url.trim()) add();
              else void propose();
            }}
          >
            <h3>{title}</h3>
            <p>
              {sourcesWord} read with this device's tokens, and an agent proposes a feature {where}: a title
              and up to {MAX_SCENARIOS} scenarios, which you review before anything is written.
            </p>
            {rows.length > 0 && (
              <ul className="import-sources" aria-label="Sources">
                {rows.map((r) => (
                  <li key={r.url}>
                    <span className={`import-kind import-kind-${r.kind}`}>{r.kind === "jira" ? "Jira" : "Confluence"}</span>
                    <span className="import-source-label" title={r.url}>
                      {r.label}
                    </span>
                    <button
                      type="button"
                      className="link"
                      aria-label={`Remove ${r.label}`}
                      onClick={() => setRows((prev) => prev.filter((x) => x.url !== r.url))}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <label>
              {fieldLabel}
              <div className="import-add">
                <input
                  aria-label={fieldLabel}
                  autoFocus
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={urlPlaceholder}
                />
                <button type="button" className="btn btn-secondary" disabled={!url.trim() || problem !== null} onClick={add}>
                  Add
                </button>
              </div>
            </label>
            {problem && <p className="hint">{problem}</p>}
            {choices.length > 1 ? (
              <label>
                Analyze with
                <select aria-label="Analyze with" value={chosen?.id ?? ""} onChange={(e) => chooseAgent(e.target.value)}>
                  {choices.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : chosen ? (
              <p className="hint">Analyzed by {chosen.label}.</p>
            ) : (
              <p className="hint">No agent can read the sources — install the Claude or Codex agent plugin.</p>
            )}
            {chosen && (
              <label>
                Model
                <ModelSelect
                  ariaLabel="Model"
                  models={menu}
                  value={model}
                  fallback={offered?.model ?? null}
                  onChange={setModel}
                />
              </label>
            )}
            {badModel ? (
              <p className="hint">{badModel}</p>
            ) : (
              chosen &&
              menu.length === 0 && (
                <p className="hint">
                  {chosen.label} lists no models — set up its sign-in, or list some, in Settings → {chosen.label}.
                </p>
              )
            )}
            {error && <p className="error">{error}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy !== null || rows.length === 0 || !chosen || badModel !== null}
                onClick={() => void propose()}
              >
                {busy === "analyze"
                  ? `Reading ${rows.length} source${rows.length === 1 ? "" : "s"} and asking ${chosen?.label ?? "the agent"}…`
                  : "Analyze"}
              </button>
            </div>
          </form>
        ) : (
          <form
            className="modal-form"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <h3>Review the proposed feature</h3>
            <p>
              {proposal.agent} proposed {proposal.scenarios.length} scenario{proposal.scenarios.length === 1 ? "" : "s"}{" "}
              from {proposal.sources.length} source{proposal.sources.length === 1 ? "" : "s"}. Keep what fits, rename what
              needs it; the feature is created {where} with the kept scenarios as proposed.
            </p>
            <label>
              Feature title
              <input
                aria-label="Feature title"
                value={proposal.title}
                onChange={(e) => setProposal((p) => (p ? { ...p, title: e.target.value } : p))}
              />
            </label>
            <ul className="import-scenarios" aria-label="Proposed scenarios">
              {proposal.scenarios.map((s, i) => (
                <li key={`${i}-${s.name}`} className={s.keep ? "" : "dropped"}>
                  <div className="import-scenario-row">
                    <input
                      type="checkbox"
                      aria-label={`Keep ${s.name}`}
                      checked={s.keep}
                      onChange={(e) => update(i, { keep: e.target.checked })}
                    />
                    <input
                      aria-label={`Scenario ${i + 1} name`}
                      className="import-scenario-name"
                      value={s.name}
                      onChange={(e) => update(i, { name: e.target.value })}
                    />
                    <button
                      type="button"
                      className="link"
                      aria-expanded={s.open}
                      onClick={() => update(i, { open: !s.open })}
                    >
                      {s.open ? "Hide" : "Show"}
                    </button>
                  </div>
                  {s.open && <pre className="import-scenario-body">{s.body}</pre>}
                </li>
              ))}
            </ul>
            {proposal.more.length > 0 && (
              <p className="import-more">
                The sources describe {proposal.more.length} more scenario{proposal.more.length === 1 ? "" : "s"}:{" "}
                {proposal.more.join(", ")}.{" "}
                <button
                  type="button"
                  className="link"
                  disabled={busy !== null}
                  onClick={() => void propose(proposal)}
                >
                  {busy === "more" ? "Asking for the rest…" : "Continue"}
                </button>
              </p>
            )}
            {error && <p className="error">{error}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setProposal(null)} disabled={busy !== null}>
                Back
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy !== null || kept === 0 || !proposal.title.trim()}>
                {busy === "create" ? "Creating…" : `Create feature with ${kept} scenario${kept === 1 ? "" : "s"}`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
