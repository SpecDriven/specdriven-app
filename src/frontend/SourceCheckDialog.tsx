// The source-check dialog (specs/agents/agent-plugins.feature.md "A coding
// session should check that source is up to date"): before a session starts in
// a code repo, it shows how the branch stands against its remote of record and
// offers to refresh it — a merge or a rebase — or to start as it is. Offline,
// or with no remote, it shows the local state and only asks whether to proceed.
//
// A branch ahead of its origin — commits pushed as a pull request that is not
// merged yet, say — is warned about, and the session starts on them only when
// the user says to (specs/agents/agent-plugins.feature.md "start session with
// branch that is ahead its origin"): here for the checked-out branch, and in
// WorktreeAheadDialog for the main branch a worktree session branches off.
//
// The summary and the button set are pure and exported so bun test can check
// each state without a DOM (tests/sourceCheckDialog.test.tsx).

import { useState } from "react";
import type { ReactNode } from "react";
import { backdropDismiss } from "./backdropDismiss";
import { useFocusTrap } from "./useFocusTrap";
import type { RefreshMode, SourceStatus, WorktreeAhead } from "./agentChat";

const commits = (n: number) => `${n} commit${n === 1 ? "" : "s"}`;

/**
 * The warning about commits a branch has that its origin lacks: where they
 * are — on another branch of the remote, as a pull request's branch that is
 * not merged yet would be, or pushed nowhere — and that a session started
 * now builds on them.
 */
export function aheadWarning(ahead: number, heldBy: readonly string[] = []): string {
  const they = ahead === 1 ? "That commit is" : "Those commits are";
  const where = heldBy.length
    ? `on ${heldBy.join(", ")} — perhaps a pull request that is not merged yet`
    : "on no branch of the remote yet";
  return `${they} ${where}. A session started now builds on ${ahead === 1 ? "it" : "them"}.`;
}

/** Whether the branch only has commits its upstream lacks: nothing to pull, something to warn about. */
function onlyAhead(s: SourceStatus): boolean {
  return s.hasRemote && !s.detached && s.ahead > 0 && s.behind === 0;
}

/** One line describing where the branch stands, for the dialog's body. */
export function sourceSummary(s: SourceStatus): string {
  const where = s.branch ? `on ${s.branch}` : "with a detached HEAD";
  if (s.detached) return `The repository is ${where} — new work has no branch to start from.`;
  if (!s.hasRemote) return `The branch ${s.branch ?? ""} is local only — it has no remote to compare against.`.trim();
  const parts: string[] = [];
  if (s.behind > 0) parts.push(`${s.behind} behind`);
  if (s.ahead > 0) parts.push(`${s.ahead} ahead of`);
  const rel = parts.length ? `${parts.join(" and ")} ${s.upstream}` : `up to date with ${s.upstream}`;
  const live = s.online ? "" : " (last known — the remote could not be reached)";
  const dirty = s.dirty ? " There are uncommitted changes." : "";
  return `${s.branch} is ${rel}${live}.${dirty}`;
}

/** Whether a refresh can run now: only when there is a remote and a clean
    tree, and the branch is not merely ahead (a pull would bring nothing). */
export function canRefresh(s: SourceStatus): boolean {
  return s.hasRemote && !s.detached && !s.dirty && s.online && !onlyAhead(s);
}

/** The dialog's heading: an ahead branch is named as such. */
export function sourceHeading(s: SourceStatus): string {
  return onlyAhead(s) ? "Branch ahead of its origin" : "Start from up-to-date source";
}

/** Why a refresh is off, when it is — shown under the actions. */
export function refreshHint(s: SourceStatus): string | null {
  if (!s.hasRemote || s.detached) return null;
  if (s.dirty) return "Commit or stash the uncommitted changes to refresh before starting.";
  if (!s.online) return "The remote could not be reached, so the branch cannot be refreshed now.";
  return null;
}

export interface SourceCheckDialogProps {
  status: SourceStatus;
  /** Run the refresh, then start; rejects when the refresh fails. */
  onRefresh: (mode: RefreshMode) => void;
  /** Start the session without refreshing. */
  onStartAnyway: () => void;
  onCancel: () => void;
  /** While a refresh is running, the actions are disabled. */
  busy?: boolean;
}

/** The dialog's body — rendered inside the modal, exported for tests. */
export function SourceCheckFields({ status, onRefresh, onStartAnyway, onCancel, busy }: SourceCheckDialogProps) {
  const refreshable = canRefresh(status);
  const hint = refreshHint(status);
  const ahead = status.hasRemote && !status.detached && status.ahead > 0;
  return (
    <>
      <h3>{sourceHeading(status)}</h3>
      <p className="hint">{sourceSummary(status)}</p>
      {ahead && (
        <p className="hint source-ahead" role="note">
          {aheadWarning(status.ahead, status.heldBy)}
        </p>
      )}
      {hint && <p className="hint start-off">{hint}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="btn btn-secondary" onClick={onStartAnyway} disabled={busy}>
          Start anyway
        </button>
        {refreshable && (
          <>
            <button type="button" className="btn btn-secondary" onClick={() => onRefresh("rebase")} disabled={busy}>
              Rebase &amp; start
            </button>
            <button type="button" className="btn btn-primary" onClick={() => onRefresh("merge")} disabled={busy}>
              Update &amp; start
            </button>
          </>
        )}
      </div>
    </>
  );
}

export interface SourceCheckModalProps {
  status: SourceStatus;
  /** Run the refresh (awaited by the caller); resolves true to start, false to stay open. */
  onRefresh: (mode: RefreshMode) => Promise<boolean>;
  onStartAnyway: () => void;
  onClose: () => void;
}

export function SourceCheckDialog({ status, onRefresh, onStartAnyway, onClose }: SourceCheckModalProps) {
  const [busy, setBusy] = useState(false);
  const refresh = (mode: RefreshMode) => {
    setBusy(true);
    void onRefresh(mode).then((started) => {
      if (!started) setBusy(false);
    });
  };
  return (
    <StartModal label={sourceHeading(status)} className="source-check-dialog" onClose={onClose}>
      <SourceCheckFields
        status={status}
        busy={busy}
        onRefresh={refresh}
        onStartAnyway={onStartAnyway}
        onCancel={onClose}
      />
    </StartModal>
  );
}

/** What a worktree session's main branch has that origin lacks, in one paragraph. */
export function worktreeAheadSummary(a: WorktreeAhead): string {
  const also = a.behind > 0 ? ` and is ${commits(a.behind)} behind it` : "";
  const level = a.behind > 0 ? ` Started anyway, ${a.branch} is not brought level with ${a.upstream} first.` : "";
  return `Worktree sessions start from ${a.branch}, which has ${commits(a.ahead)} that ${a.upstream} does not${also}.${level}`;
}

export interface WorktreeAheadFieldsProps {
  ahead: WorktreeAhead;
  onStartAnyway: () => void;
  onCancel: () => void;
}

/** The worktree warning's body — exported for tests. */
export function WorktreeAheadFields({ ahead, onStartAnyway, onCancel }: WorktreeAheadFieldsProps) {
  return (
    <>
      <h3>{`${ahead.branch} is ahead of its origin`}</h3>
      <p className="hint">{worktreeAheadSummary(ahead)}</p>
      <p className="hint source-ahead" role="note">
        {aheadWarning(ahead.ahead, ahead.heldBy)}
      </p>
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={onStartAnyway}>
          Start anyway
        </button>
      </div>
    </>
  );
}

/** Before a worktree session off a main with commits origin lacks: warn, and start only when told to. */
export function WorktreeAheadDialog({
  ahead,
  onStartAnyway,
  onClose,
}: {
  ahead: WorktreeAhead;
  onStartAnyway: () => void;
  onClose: () => void;
}) {
  return (
    <StartModal label={`${ahead.branch} is ahead of its origin`} className="worktree-ahead-dialog" onClose={onClose}>
      <WorktreeAheadFields ahead={ahead} onStartAnyway={onStartAnyway} onCancel={onClose} />
    </StartModal>
  );
}

/** The modal both start dialogs sit in: Escape and the backdrop cancel. */
function StartModal({
  label,
  className,
  onClose,
  children,
}: {
  label: string;
  className: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const trapRef = useFocusTrap(true);
  return (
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
        className={`dialog modal-dialog start-dialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        ref={trapRef}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
