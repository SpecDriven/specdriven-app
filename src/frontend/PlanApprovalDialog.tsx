// The plan dialog (specs/agents/agent-pane.feature.md "Approving a plan picks
// the mode it is carried out in"): when Claude asks to leave plan mode
// (its ExitPlanMode tool), the pane shows the plan in a dialog that asks
// whether to carry it out, and in which permission mode for the rest of the
// session — or to keep planning, with a word for Claude on what to change.
//
// Closing it answers nothing: the request stays open on its card in the
// transcript, whose "Review plan…" brings the dialog back.

import { ClipboardList, X } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import type { PermissionMode } from "../server/agentTypes";
import { backdropDismiss } from "./backdropDismiss";
import { renderMarkdown } from "./markdown";
import { useSpellCheck } from "./spellCheckPref";
import { useFocusTrap } from "./useFocusTrap";

/** The tool a Claude session calls to put its plan to the user. */
const PLAN_TOOL = "ExitPlanMode";

/** The plan a permission request carries, or null when it is not one. */
export function planOf(toolName: string, input: Record<string, unknown>): string | null {
  return toolName === PLAN_TOOL && typeof input.plan === "string" ? input.plan : null;
}

export interface PlanModeOption {
  mode: PermissionMode;
  label: string;
  description: string;
}

/** The modes a plan can be carried out in: every mode the agent offers but
    plan mode itself, the one it leaves. */
export function planModeOptions<T extends PlanModeOption>(options: readonly T[]): T[] {
  return options.filter((o) => o.mode !== "plan");
}

/** The mode the dialog starts on: the one new sessions start in, else
    "Accept edits" — what Claude Code itself offers first — else the first. */
export function initialPlanMode(options: readonly PlanModeOption[], start: PermissionMode): PermissionMode | null {
  const modes = options.map((o) => o.mode);
  if (modes.includes(start)) return start;
  if (modes.includes("acceptEdits")) return "acceptEdits";
  return modes[0] ?? null;
}

/** What Claude reads when the user keeps it planning: their words, else a
    plain "keep planning". */
export function keepPlanningMessage(feedback: string): string {
  const said = feedback.trim();
  return said ? `The user wants to keep planning: ${said}` : "The user wants to keep planning.";
}

export function PlanApprovalDialog({
  agentLabel,
  plan,
  options,
  startMode,
  onImplement,
  onKeepPlanning,
  onClose,
}: {
  agentLabel: string;
  plan: string;
  /** The modes to pick between; [] for an agent with no permission modes. */
  options: readonly PlanModeOption[];
  startMode: PermissionMode;
  onImplement: (mode: PermissionMode | null) => void;
  onKeepPlanning: (message: string) => void;
  onClose: () => void;
}) {
  const trapRef = useFocusTrap(true);
  const spellCheck = useSpellCheck();
  const [mode, setMode] = useState<PermissionMode | null>(() => initialPlanMode(options, startMode));
  const [feedback, setFeedback] = useState("");
  const [revising, setRevising] = useState(false);

  return createPortal(
    <div
      className="dialog-backdrop"
      {...backdropDismiss(onClose)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div
        className="dialog plan-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Implement this plan?"
        ref={trapRef}
        onClick={(e) => e.stopPropagation()}
      >
        <form
          className="modal-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (revising) onKeepPlanning(keepPlanningMessage(feedback));
            else onImplement(mode);
          }}
        >
          <header className="plan-dialog-head">
            <ClipboardList size={16} aria-hidden="true" />
            <h3>Implement this plan?</h3>
            <button type="button" className="ibtn" aria-label="Close" title="Decide later" onClick={onClose}>
              <X size={15} aria-hidden="true" />
            </button>
          </header>
          <p className="modal-body">{agentLabel} has finished planning and wants to start on the plan below.</p>
          <div className="plan-dialog-plan agent-msg assistant" role="region" aria-label="Plan" tabIndex={0}>
            {renderMarkdown(plan)}
          </div>
          {revising ? (
            <label>
              What should change? Optional — {agentLabel} reads it and keeps planning
              <textarea
                className="plan-dialog-feedback"
                value={feedback}
                spellCheck={spellCheck}
                autoFocus
                placeholder="e.g. Keep the old endpoint working too"
                onChange={(e) => setFeedback(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    onKeepPlanning(keepPlanningMessage(feedback));
                  }
                }}
              />
            </label>
          ) : (
            options.length > 0 && (
              <fieldset className="choice-group">
                <legend>Permissions for the rest of this session</legend>
                {options.map((o) => (
                  <label key={o.mode} className="choice">
                    <input
                      type="radio"
                      name="plan-mode"
                      value={o.mode}
                      checked={mode === o.mode}
                      onChange={() => setMode(o.mode)}
                    />
                    <span className="choice-label">
                      <span>{o.label}</span>
                      <span className="hint">{o.description}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )
          )}
          <div className="dialog-actions">
            {revising ? (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => setRevising(false)}>
                  Back
                </button>
                <button type="submit" className="btn btn-primary">
                  Keep planning
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => setRevising(true)}>
                  Keep planning…
                </button>
                <button type="submit" className="btn btn-primary" autoFocus>
                  Implement plan
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
