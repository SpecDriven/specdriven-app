// The "Earlier sessions" dialog (specs/agents/agent-pane.feature.md "Earlier
// sessions are listed and open in a tab"): the open folder's coding agent
// sessions that are closed and whose conversation was kept, last active
// first. Picking one opens it as a tab — its conversation as it was, ended;
// a message then carries it on where its agent can (canContinue), and a
// session of an agent that cannot says so here, as "read-only".
//
// The list is read when the dialog opens (GET /api/agent/history) and lives
// here, not in the pane's store: it is looked at now and then, and a
// session closed a moment ago must be in it.

import { History, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { AgentIcon } from "./AgentIcons";
import { agentChat, agentLabel, filterPastSessions, lastActiveText } from "./agentChat";
import type { AgentDescriptor, PastSession } from "./agentChat";
import { backdropDismiss } from "./backdropDismiss";
import { abbreviatePath } from "./SessionRail";
import { toast } from "./Toasts";
import { useFocusTrap } from "./useFocusTrap";

/** What a row says under the name: where it ran, how much was said, and
    whether a message would carry it on. */
export function pastSessionFacts(s: PastSession, homeDir: string | null): string {
  return [
    abbreviatePath(s.folder, homeDir, 36),
    s.branch ? `worktree on ${s.branch}` : null,
    s.turns === 1 ? "1 message" : `${s.turns} messages`,
    s.canContinue ? null : "read-only",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function SessionHistoryDialog({
  agents,
  homeDir,
  onClose,
}: {
  agents: readonly AgentDescriptor[];
  homeDir: string | null;
  onClose: () => void;
}) {
  const trapRef = useFocusTrap(true);
  const listRef = useRef<HTMLUListElement>(null);
  const [sessions, setSessions] = useState<PastSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    agentChat
      .loadHistory()
      .then((list) => {
        if (!gone) setSessions(list);
      })
      .catch((e: Error) => {
        if (!gone) setError(e.message);
      });
    return () => {
      gone = true;
    };
  }, []);

  const shown = useMemo(() => (sessions ? filterPastSessions(sessions, filter) : []), [sessions, filter]);

  const open = (s: PastSession) => {
    if (opening) return;
    setOpening(s.id);
    agentChat
      .reopen(s.id)
      .then(onClose)
      .catch((e: Error) => {
        toast.error(e.message);
        setOpening(null);
      });
  };

  /** Up and Down walk the rows; Up from the first is back in the filter. */
  const rows = () => [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button.history-row") ?? [])];
  const onRowKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = rows();
    const at = all.indexOf(e.currentTarget);
    const next = all[at + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) next.focus();
    else if (e.key === "ArrowUp") trapRef.current?.querySelector<HTMLInputElement>("input")?.focus();
  };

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
        className="dialog history-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Earlier sessions"
        ref={trapRef}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="history-dialog-head">
          <History size={16} aria-hidden="true" />
          <h3>Earlier sessions</h3>
          <button type="button" className="ibtn" aria-label="Close" onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </header>
        <label className="history-dialog-filter">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={filter}
            autoFocus
            placeholder="Filter by name, first message, folder or branch"
            aria-label="Filter earlier sessions"
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown") return;
              e.preventDefault();
              rows()[0]?.focus();
            }}
          />
        </label>
        {error ? (
          <p className="error history-dialog-note" role="alert">
            {error}
          </p>
        ) : sessions === null ? (
          <p className="history-dialog-note" aria-live="polite">
            Looking for earlier sessions…
          </p>
        ) : sessions.length === 0 ? (
          <p className="history-dialog-note">
            No earlier sessions in this folder yet. A session is listed here once its tab is closed.
          </p>
        ) : shown.length === 0 ? (
          <p className="history-dialog-note">No session matches “{filter.trim()}”.</p>
        ) : (
          <ul className="history-dialog-list" aria-label="Earlier sessions" ref={listRef}>
            {shown.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="history-row"
                  disabled={opening !== null}
                  aria-busy={opening === s.id}
                  title={`${s.name}\n${agentLabel(s.agent, agents)} · ${s.folder}`}
                  onClick={() => open(s)}
                  onKeyDown={onRowKey}
                >
                  <span className="history-row-mark" aria-hidden="true">
                    <AgentIcon agent={s.agent} size={14} />
                  </span>
                  <span className="history-row-text">
                    <span className="history-row-top">
                      <span className="history-row-name">{s.name}</span>
                      <time className="history-row-when" dateTime={s.lastActiveAt}>
                        {lastActiveText(s.lastActiveAt)}
                      </time>
                    </span>
                    {/* A session named after its first message says it once. */}
                    {s.firstPrompt && s.firstPrompt !== s.name && (
                      <span className="history-row-prompt">{s.firstPrompt}</span>
                    )}
                    <span className="history-row-facts">{pastSessionFacts(s, homeDir)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>,
    document.body,
  );
}
