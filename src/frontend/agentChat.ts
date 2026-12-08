// Coding agent pane, client side (specs/agents/agent-pane.feature.md):
// the store behind src/frontend/AgentPane.tsx. A module-level store read
// through useSyncExternalStore (the src/frontend/Toasts.tsx pattern) rather
// than more state in App.tsx: the pane's sessions, their transcripts and
// the event streams feeding them outlive any one render, and App.tsx only
// needs to know whether the pane is open and how wide it is.
//
// The transcript is a reduction of the server's event log
// (src/server/agentChat.ts): streamed text deltas become one assistant item
// that the final message then replaces, tool calls pair up with their
// results, permission requests become cards that resolve in place. Every
// event carries a sequence number; a stream that drops is reopened from
// the last one seen, so nothing is lost or shown twice.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  AgentChoices,
  AgentDefaultsPatch,
  AgentDescriptor,
  AgentModelOption,
  AgentOffer,
  AssistantBlock,
  ChatAgent,
  ChatContextUsage,
  ChatEvent,
  ChatImage,
  ChatMcpServer,
  ChatSessionMeta,
  ChatStatus,
  ChatWorktree,
  ContextDetail,
  ContextSlice,
  EffortLevel,
  ImageUpload,
  McpCatalog,
  McpServerAction,
  McpServerDetail,
  McpServerDraft,
  McpServersAnswer,
  McpServerUsage,
  PastSession,
  PermissionMode,
  SlashCommandInfo,
  WorktreeAhead,
} from "../server/agentTypes";
import { byRank, canContinueSession, fallbackDescriptor, MAX_OPEN_SESSIONS } from "../server/agentTypes";
import { toast } from "./Toasts";

export type {
  AgentChoices,
  AgentDescriptor,
  AgentModelOption,
  AgentOffer,
  ChatAgent,
  ChatContextUsage,
  ChatEvent,
  ChatMcpServer,
  ChatSessionMeta,
  ChatStatus,
  ChatWorktree,
  ContextDetail,
  ContextSlice,
  EffortLevel,
  WorktreeAhead,
  McpCatalog,
  McpServerAction,
  McpServerDetail,
  McpServerDraft,
  McpServersAnswer,
  McpServerUsage,
  PastSession,
  PermissionMode,
  SlashCommandInfo,
};

// --- The agents (specs/agents/agent-plugins.feature.md) --------------------
//
// What the pane knows of an agent is its descriptor from /api/state: the
// label, whether its CLI is there, which modes it offers, what it can do.
// A session whose provider is gone (its plugin switched off, an old record)
// renders through a fallback: a name, no modes, no Stop.

/** The descriptor for a provider id: the registry's, else a stand-in. */
export function describeAgent(id: ChatAgent, agents: readonly AgentDescriptor[] = state.agents): AgentDescriptor {
  return agents.find((a) => a.id === id) ?? fallbackDescriptor(id);
}

/** What the pane calls an agent. */
export function agentLabel(id: ChatAgent, agents: readonly AgentDescriptor[] = state.agents): string {
  return describeAgent(id, agents).label;
}

/** Whether the pane offers a permission mode for the agent at all. */
export function hasModes(agent: AgentDescriptor): boolean {
  return agent.capabilities.permissionModes.length > 0;
}

/** The agents a session can start on here: those whose CLI is on PATH, by rank. */
export function usableAgents(agents: readonly AgentDescriptor[] = state.agents): AgentDescriptor[] {
  return agents.filter((a) => a.available).sort(byRank);
}

/** The descriptors off a /api/state answer: the rows of its `agents` list that are one. */
export function agentsFromState(data: { agents?: unknown }): AgentDescriptor[] {
  if (!Array.isArray(data.agents)) return [];
  return data.agents.filter((a): a is AgentDescriptor => Boolean(a && typeof a === "object" && typeof (a as AgentDescriptor).id === "string"));
}

/** The offers off a /api/state answer. */
export function offersFromState(data: { agentOffers?: unknown }): AgentOffer[] {
  return Array.isArray(data.agentOffers)
    ? data.agentOffers.filter((o): o is AgentOffer => Boolean(o && typeof o === "object" && typeof (o as AgentOffer).plugin === "string"))
    : [];
}

// --- Transcript ------------------------------------------------------------

export interface Question {
  question: string;
  header: string;
  options: { label: string; description: string; preview?: string }[];
  multiSelect: boolean;
}

export type TranscriptItem =
  | { kind: "user"; id: string; text: string; at: string; images?: ChatImage[]; refs?: string[] }
  | {
      kind: "assistant";
      id: string;
      /** What to show: the final text once it is in, the stream until then. */
      text: string;
      streaming: boolean;
      streamText: string;
      finalParts: string[];
      at: string;
      /** The subagent call (a tool item's id) this was said under. */
      parent?: string;
    }
  | {
      /** What the agent reasoned before it answered — one item per message,
          shown by the Thinking and Verbose views (`viewRows`). */
      kind: "thinking";
      id: string;
      text: string;
      streaming: boolean;
      streamText: string;
      finalParts: string[];
      at: string;
      parent?: string;
    }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: unknown;
      summary: string;
      result?: { content: string; isError: boolean };
      at: string;
      parent?: string;
    }
  | {
      kind: "permission";
      id: string;
      requestId: string;
      toolName: string;
      input: Record<string, unknown>;
      summary: string;
      /** The SDK's suggested rules — "Allow always" sends them back. */
      suggestions: unknown[];
      title?: string;
      resolved?: { behavior: "allow" | "deny"; via: string };
      at: string;
    }
  | {
      kind: "question";
      id: string;
      requestId: string;
      questions: Question[];
      resolved?: { behavior: "allow" | "deny"; via: string };
      at: string;
    }
  | {
      kind: "result";
      id: string;
      subtype: string;
      isError: boolean;
      costUsd: number | null;
      durationMs: number;
      numTurns: number;
      text?: string;
      /** Why the turn failed, as the agent said — kept even when the
          transcript already ends on it, for the hints that read it. */
      failure?: string;
      at: string;
    }
  | { kind: "note"; id: string; level: "info" | "error"; code: string; text: string; at: string };

/** A message sent while a turn was under way, waiting for it to end
    (specs/agents/agent-pane.feature.md "A message sent while the agent works
    waits for the turn"). `id` is the server's, the one "Send now" names. */
export interface WaitingMessage {
  id: string;
  text: string;
  at: string;
  images?: ChatImage[];
  refs?: string[];
}

export interface Transcript {
  items: TranscriptItem[];
  /** Item id → position in `items`. */
  index: Record<string, number>;
  lastSeq: number;
  /** The messages waiting for the turn under way, oldest first: shown under
      everything else until each is sent, and then a `user` item where it
      went. Absent is none. */
  waiting?: WaitingMessage[];
}

/** A transcript's waiting messages; none for a transcript that has no list. */
export function waitingMessages(t: Pick<Transcript, "waiting">): readonly WaitingMessage[] {
  return t.waiting ?? NO_WAITING;
}

const NO_WAITING: readonly WaitingMessage[] = [];

/** The transcript without one waiting message: it was sent, or taken back. */
function withoutWaiting(t: Transcript, id: string): Transcript {
  if (!t.waiting?.some((m) => m.id === id)) return t;
  return { ...t, waiting: t.waiting.filter((m) => m.id !== id) };
}

export const EMPTY_TRANSCRIPT: Transcript = { items: [], index: {}, lastSeq: 0 };

function withItem(t: Transcript, item: TranscriptItem): Transcript {
  const at = t.index[item.id];
  if (at === undefined) {
    return { ...t, items: [...t.items, item], index: { ...t.index, [item.id]: t.items.length } };
  }
  const items = t.items.slice();
  items[at] = item;
  return { ...t, items };
}

function itemOf<K extends TranscriptItem["kind"]>(
  t: Transcript,
  id: string,
  kind: K,
): Extract<TranscriptItem, { kind: K }> | null {
  const at = t.index[id];
  const item = at === undefined ? undefined : t.items[at];
  return item && item.kind === kind ? (item as Extract<TranscriptItem, { kind: K }>) : null;
}

function isQuestions(value: unknown): value is Question[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (q) =>
        q && typeof q === "object" && typeof (q as Question).question === "string" && Array.isArray((q as Question).options),
    )
  );
}

/** The `parent` field of an item: the subagent call the event names (a tool
    item's id), else the one the item already had. */
function parentOf(parentToolUseId: string | null | undefined, known?: string): { parent?: string } {
  const parent = parentToolUseId ? `t:${parentToolUseId}` : known;
  return parent ? { parent } : {};
}

/** Fold one server event into the transcript. Events already seen are skipped. */
export function applyEvent(t: Transcript, ev: ChatEvent): Transcript {
  if (ev.seq <= t.lastSeq) return t;
  const next = { ...t, lastSeq: ev.seq };
  switch (ev.kind) {
    case "queued":
      if (waitingMessages(next).some((m) => m.id === ev.id)) return next;
      return {
        ...next,
        waiting: [
          ...waitingMessages(next),
          {
            id: ev.id,
            text: ev.text,
            at: ev.at,
            ...(ev.images?.length ? { images: ev.images } : {}),
            ...(ev.refs?.length ? { refs: ev.refs } : {}),
          },
        ],
      };
    case "unqueued":
      return withoutWaiting(next, ev.id);
    case "user":
      // A message that waited is sent: it leaves the foot of the transcript
      // for its place in it.
      return withItem(withoutWaiting(next, ev.id), {
        kind: "user",
        id: `u:${ev.id}`,
        text: ev.text,
        at: ev.at,
        ...(ev.images?.length ? { images: ev.images } : {}),
        ...(ev.refs?.length ? { refs: ev.refs } : {}),
      });
    case "text_delta": {
      const id = `a:${ev.messageId}`;
      const current = itemOf(next, id, "assistant");
      const streamText = (current?.streamText ?? "") + ev.text;
      const finalParts = current?.finalParts ?? [];
      return withItem(next, {
        kind: "assistant",
        id,
        streamText,
        finalParts,
        text: finalParts.length > 0 ? finalParts.join("") : streamText,
        streaming: true,
        at: current?.at ?? ev.at,
        ...parentOf(ev.parentToolUseId, current?.parent),
      });
    }
    case "thinking_delta": {
      const id = `k:${ev.messageId}`;
      const current = itemOf(next, id, "thinking");
      const streamText = (current?.streamText ?? "") + ev.text;
      const finalParts = current?.finalParts ?? [];
      return withItem(next, {
        kind: "thinking",
        id,
        streamText,
        finalParts,
        text: finalParts.length > 0 ? finalParts.join("\n\n") : streamText,
        streaming: true,
        at: current?.at ?? ev.at,
        ...parentOf(ev.parentToolUseId, current?.parent),
      });
    }
    case "assistant": {
      let out = next;
      const id = `a:${ev.messageId}`;
      // Thinking first: it came before the words it led to.
      const thoughts = ev.blocks.filter((b): b is Extract<AssistantBlock, { type: "thinking" }> => b.type === "thinking");
      if (thoughts.length > 0) {
        const kid = `k:${ev.messageId}`;
        const current = itemOf(out, kid, "thinking");
        // An agent that keeps its thinking to itself sends the block empty.
        const finalParts = [...(current?.finalParts ?? []), ...thoughts.map((b) => b.text).filter((text) => text.trim())];
        if (current || finalParts.length > 0) {
          out = withItem(out, {
            kind: "thinking",
            id: kid,
            streamText: current?.streamText ?? "",
            finalParts,
            text: finalParts.length > 0 ? finalParts.join("\n\n") : (current?.streamText ?? ""),
            streaming: false,
            at: current?.at ?? ev.at,
            ...parentOf(ev.parentToolUseId, current?.parent),
          });
        }
      }
      const texts = ev.blocks.filter((b): b is Extract<AssistantBlock, { type: "text" }> => b.type === "text");
      if (texts.length > 0) {
        const current = itemOf(out, id, "assistant");
        const finalParts = [...(current?.finalParts ?? []), ...texts.map((b) => b.text)];
        out = withItem(out, {
          kind: "assistant",
          id,
          streamText: current?.streamText ?? "",
          finalParts,
          text: finalParts.join(""),
          streaming: false,
          at: current?.at ?? ev.at,
          ...parentOf(ev.parentToolUseId, current?.parent),
        });
      }
      for (const block of ev.blocks) {
        if (block.type !== "tool_use") continue;
        const tid = `t:${block.id}`;
        const placeholder = itemOf(out, tid, "tool");
        out = withItem(out, {
          kind: "tool",
          id: tid,
          name: block.name,
          input: block.input,
          summary: toolSummary(block.name, block.input),
          ...(placeholder?.result ? { result: placeholder.result } : {}),
          at: placeholder?.at ?? ev.at,
          ...parentOf(ev.parentToolUseId, placeholder?.parent),
        });
      }
      return out;
    }
    case "tool_result": {
      const tid = `t:${ev.toolUseId}`;
      const tool = itemOf(next, tid, "tool");
      return withItem(next, {
        kind: "tool",
        id: tid,
        name: tool?.name ?? "",
        input: tool?.input ?? null,
        summary: tool?.summary ?? "",
        result: { content: ev.content, isError: ev.isError },
        at: tool?.at ?? ev.at,
        ...parentOf(ev.parentToolUseId, tool?.parent),
      });
    }
    case "permission_request": {
      const id = `p:${ev.requestId}`;
      if (ev.toolName === "AskUserQuestion" && isQuestions(ev.input.questions)) {
        return withItem(next, {
          kind: "question",
          id,
          requestId: ev.requestId,
          questions: ev.input.questions,
          at: ev.at,
        });
      }
      return withItem(next, {
        kind: "permission",
        id,
        requestId: ev.requestId,
        toolName: ev.toolName,
        input: ev.input,
        summary: toolSummary(ev.toolName, ev.input),
        suggestions: ev.suggestions,
        ...(ev.title ? { title: ev.title } : {}),
        at: ev.at,
      });
    }
    case "permission_resolved": {
      const id = `p:${ev.requestId}`;
      const at = next.index[id];
      const item = at === undefined ? undefined : next.items[at];
      if (!item || (item.kind !== "permission" && item.kind !== "question")) return next;
      return withItem(next, { ...item, resolved: { behavior: ev.behavior, via: ev.via } });
    }
    case "result": {
      // The turn is over: nothing is streaming any more.
      const items = next.items.map((item) =>
        (item.kind === "assistant" || item.kind === "thinking") && item.streaming ? { ...item, streaming: false } : item,
      );
      // The result text is the reply's last words; shown only when the
      // transcript does not already end on them.
      const lastAssistant = [...items].reverse().find((i) => i.kind === "assistant");
      const text = ev.text && ev.text.trim() !== lastAssistant?.text.trim() ? ev.text : undefined;
      return withItem(
        { ...next, items },
        {
          kind: "result",
          id: `r:${ev.seq}`,
          subtype: ev.subtype,
          isError: ev.isError,
          costUsd: ev.costUsd,
          durationMs: ev.durationMs,
          numTurns: ev.numTurns,
          ...(text ? { text } : {}),
          ...(ev.isError && ev.text ? { failure: ev.text } : {}),
          at: ev.at,
        },
      );
    }
    case "note":
      return withItem(next, {
        kind: "note",
        id: `n:${ev.seq}`,
        level: ev.level,
        code: ev.code,
        text: ev.text,
        at: ev.at,
      });
    default:
      return next;
  }
}

/** The one line that says what a tool call is about. */
export function toolSummary(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const str = (key: string) => (typeof i[key] === "string" ? (i[key] as string) : null);
  switch (name) {
    case "Bash":
      return str("command") ?? str("description") ?? "";
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return str("file_path") ?? str("notebook_path") ?? "";
    case "Grep":
    case "Glob":
      return str("pattern") ?? "";
    case "WebFetch":
      return str("url") ?? "";
    case "WebSearch":
      return str("query") ?? "";
    case "Task":
    case "Agent":
      return str("description") ?? str("prompt") ?? "";
    case "Skill":
      return str("skill") ?? str("command") ?? "";
    default: {
      for (const value of Object.values(i)) {
        if (typeof value === "string" && value.trim()) return value;
      }
      return "";
    }
  }
}

// --- Transcript view (specs/agents/agent-pane.feature.md "Transcript view") --
//
// How much of a session the reader sees, as in Claude Code Desktop. The
// transcript itself is the same under every view — the server's log and the
// reduction above know nothing of it — so switching re-renders what the pane
// already holds:
//
//   normal    the conversation: a run of tool calls is one line, thinking,
//             shell commands and a subagent's own traffic stay out of the way
//   thinking  one row per tool call but the shell commands, and what the
//             agent thought
//   verbose   everything, opened: every call with its input and output, the
//             shell commands, a subagent's traffic inline, the notes an agent
//             starts with

export type TranscriptView = "normal" | "thinking" | "verbose";

export const TRANSCRIPT_VIEWS: readonly TranscriptView[] = ["normal", "thinking", "verbose"];

export const TRANSCRIPT_VIEW_LABEL: Record<TranscriptView, string> = {
  normal: "Normal",
  thinking: "Thinking",
  verbose: "Verbose",
};

/** What each view is for — the control's tooltips. */
export const TRANSCRIPT_VIEW_HINT: Record<TranscriptView, string> = {
  normal: "The conversation, with each run of tool calls folded into one line",
  thinking: "Every tool call but shell commands on its own row, and what the agent thought",
  verbose: "Everything: every tool call opened, shell commands, subagent traffic, session notes",
};

/** A view's tooltip for an agent: Thinking says so when the agent keeps its
    thinking to itself — the view still works, with a row per call and no thoughts. */
export function transcriptViewHint(view: TranscriptView, agent: AgentDescriptor): string {
  return view === "thinking" && !agent.capabilities.thinking
    ? `${TRANSCRIPT_VIEW_HINT[view]} — ${agent.label} does not report its thinking`
    : TRANSCRIPT_VIEW_HINT[view];
}

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;

/** One line of the transcript as a view shows it. */
export type ViewRow =
  | {
      kind: "item";
      id: string;
      item: TranscriptItem;
      /** Verbose: how many subagent calls deep the item sits. */
      depth: number;
      /** A subagent call's own traffic, shown inside its row. */
      nested?: ViewRow[];
    }
  /** Normal: consecutive finished tool calls, as one line that opens. */
  | { kind: "tool-run"; id: string; tools: ToolItem[]; summary: string };

/** The notes only Verbose shows: how the agent started, what it wrote to stderr. */
const QUIET_NOTES = new Set(["init", "stderr"]);

/** The calls only Verbose shows: the shell commands the agent ran. */
const QUIET_TOOLS = new Set(["Bash"]);

function shownIn(item: TranscriptItem, view: TranscriptView): boolean {
  if (view === "verbose") return true;
  if (item.kind === "tool") return !QUIET_TOOLS.has(item.name);
  if (item.kind === "note") return item.level === "error" || !QUIET_NOTES.has(item.code);
  // Normal keeps thinking to one live "Thinking…" line while it streams.
  if (item.kind === "thinking") return view === "thinking" || item.streaming;
  return true;
}

function itemParent(item: TranscriptItem): string | undefined {
  return item.kind === "assistant" || item.kind === "thinking" || item.kind === "tool" ? item.parent : undefined;
}

/** Whether a tool call folds into a run: it finished, and finished well. */
function foldsIntoRun(row: ViewRow): row is Extract<ViewRow, { kind: "item" }> & { item: ToolItem } {
  return row.kind === "item" && row.item.kind === "tool" && !!row.item.result && !row.item.result.isError && !row.nested;
}

/** Normal: every stretch of two or more calls that fold becomes one row. */
function foldRuns(rows: ViewRow[]): ViewRow[] {
  const out: ViewRow[] = [];
  let run: ToolItem[] = [];
  const flush = () => {
    if (run.length === 1) out.push({ kind: "item", id: run[0]!.id, item: run[0]!, depth: 0 });
    else if (run.length > 1) out.push({ kind: "tool-run", id: `run:${run[0]!.id}`, tools: run, summary: runSummary(run) });
    run = [];
  };
  for (const row of rows) {
    if (foldsIntoRun(row)) run.push(row.item);
    else {
      flush();
      out.push(row);
    }
  }
  flush();
  return out;
}

/**
 * The transcript as a view shows it — the one place that decides what each
 * view leaves out, folds or nests. Row ids are stable as a transcript grows
 * (a run is named for its first call), so a row the reader opened stays open.
 */
export function viewRows(items: readonly TranscriptItem[], view: TranscriptView): ViewRow[] {
  const shown = items.filter((item) => shownIn(item, view));
  const byId = new Map(items.map((item) => [item.id, item]));
  if (view === "verbose") {
    // Inline, in the order it happened, indented under the call it belongs to.
    const depthOf = (item: TranscriptItem): number => {
      let depth = 0;
      let parent = itemParent(item);
      while (parent && byId.has(parent) && depth < 8) {
        depth += 1;
        parent = itemParent(byId.get(parent)!);
      }
      return depth;
    };
    return shown.map((item) => ({ kind: "item", id: item.id, item, depth: depthOf(item) }));
  }
  // A subagent's traffic goes inside the row of the call that started it.
  const children = new Map<string, TranscriptItem[]>();
  const top: TranscriptItem[] = [];
  for (const item of shown) {
    const parent = itemParent(item);
    if (parent && byId.get(parent)?.kind === "tool") children.set(parent, [...(children.get(parent) ?? []), item]);
    else top.push(item);
  }
  const build = (list: TranscriptItem[]): ViewRow[] => {
    const rows = list.map((item): ViewRow => {
      const own = item.kind === "tool" ? children.get(item.id) : undefined;
      return { kind: "item", id: item.id, item, depth: 0, ...(own ? { nested: build(own) } : {}) };
    });
    return view === "normal" ? foldRuns(rows) : rows;
  };
  return build(top);
}

/** How many tool calls a subagent call's rows hold, runs counted through. */
export function nestedToolCount(rows: readonly ViewRow[]): number {
  let n = 0;
  for (const row of rows) {
    if (row.kind === "tool-run") n += row.tools.length;
    else if (row.item.kind === "tool") n += 1 + nestedToolCount(row.nested ?? []);
  }
  return n;
}

/** What a tool does, for the run line: the families toolSummary already knows. */
const RUN_FAMILIES: readonly { names: readonly string[]; phrase: (n: number) => string }[] = [
  { names: ["Read"], phrase: (n) => `read ${n} ${n === 1 ? "file" : "files"}` },
  { names: ["Edit", "Write", "MultiEdit", "NotebookEdit"], phrase: (n) => `edited ${n} ${n === 1 ? "file" : "files"}` },
  { names: ["Bash"], phrase: (n) => `ran ${n} ${n === 1 ? "command" : "commands"}` },
  { names: ["Grep", "Glob"], phrase: (n) => `searched ${n} ${n === 1 ? "time" : "times"}` },
  { names: ["WebFetch", "WebSearch"], phrase: (n) => `used the web ${n} ${n === 1 ? "time" : "times"}` },
  { names: ["Task", "Agent"], phrase: (n) => `ran ${n} ${n === 1 ? "agent" : "agents"}` },
];

/** A run of tool calls in a few words: "Read 3 files, edited 2 files". */
export function runSummary(tools: readonly { name: string }[]): string {
  // Counted per family, said in the order each family first appears.
  const counts = new Map<number, number>();
  for (const tool of tools) {
    const family = RUN_FAMILIES.findIndex((f) => f.names.includes(tool.name));
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  const onlyOthers = counts.size === 1 && counts.has(-1);
  const parts = [...counts].map(([family, n]) =>
    family >= 0
      ? RUN_FAMILIES[family]!.phrase(n)
      : `used ${n} ${onlyOthers ? "" : "other "}${n === 1 ? "tool" : "tools"}`,
  );
  const line = parts.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

// The view is the reader's habit, not the session's: one choice for every
// session, kept on this device like Vim mode (src/frontend/vimPref.ts).

const VIEW_KEY = "sd-agent-transcript-view";
/** Fired on window when the view changes, so the open transcript follows. */
const VIEW_EVENT = "sd-agent-transcript-view-change";

export function readTranscriptView(): TranscriptView {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(VIEW_KEY);
  } catch {
    // No storage: the default view.
  }
  return TRANSCRIPT_VIEWS.find((v) => v === stored) ?? "normal";
}

export function applyTranscriptView(view: TranscriptView): void {
  try {
    if (view === "normal") localStorage.removeItem(VIEW_KEY);
    else localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Storage unavailable (private mode): the choice just won't stick.
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(VIEW_EVENT));
}

function subscribeTranscriptView(onChange: () => void): () => void {
  window.addEventListener(VIEW_EVENT, onChange);
  // Another window of the app switching the view.
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(VIEW_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The transcript view; re-renders when the session popover switches it. */
export function useTranscriptView(): TranscriptView {
  return useSyncExternalStore(subscribeTranscriptView, readTranscriptView, readTranscriptView);
}

// --- Slash commands --------------------------------------------------------

export const SLASH_LIMIT = 8;

/**
 * The "/" popup's contents for a draft: active only while the caret is in
 * the first word and that word starts with "/". Names that start with the
 * typed text rank above names that merely contain it.
 */
export function filterCommands(
  commands: SlashCommandInfo[],
  draft: string,
  caret: number,
): { active: boolean; query: string; items: SlashCommandInfo[] } {
  const head = draft.slice(0, Math.max(0, Math.min(caret, draft.length)));
  if (!draft.startsWith("/") || /\s/.test(head)) return { active: false, query: "", items: [] };
  const query = head.slice(1).toLowerCase();
  const starts = commands.filter((c) => c.name.toLowerCase().startsWith(query));
  const contains = commands.filter(
    (c) => !c.name.toLowerCase().startsWith(query) && c.name.toLowerCase().includes(query),
  );
  const byName = (a: SlashCommandInfo, b: SlashCommandInfo) => a.name.localeCompare(b.name);
  const items = [...starts.sort(byName), ...contains.sort(byName)].slice(0, SLASH_LIMIT);
  return { active: true, query, items };
}

/** The draft after picking a command: the name, ready for its arguments. */
export function applyCommand(command: SlashCommandInfo): string {
  return `/${command.name} `;
}

/**
 * The commands the pane answers itself, never the agent
 * (specs/agents/agent-pane.feature.md "/help lists the commands").
 */
export const LOCAL_COMMANDS: SlashCommandInfo[] = [
  { name: "help", description: "List the available commands", argumentHint: "" },
];

/** The pane's own commands, then the agent's — one row a name, the agent's
    description winning (the pane still answers it). */
export function withLocalCommands(commands: SlashCommandInfo[]): SlashCommandInfo[] {
  const named = new Set(commands.map((c) => c.name.toLowerCase()));
  return [...LOCAL_COMMANDS.filter((c) => !named.has(c.name.toLowerCase())), ...commands];
}

/** Whether a message is the pane's own `/help`, to be answered here. */
export function isHelpCommand(text: string): boolean {
  return /^\/help\s*$/i.test(text.trim());
}

// --- Prompt history ----------------------------------------------------------

export const HISTORY_LIMIT = 100;

/** A sent message added to the history, oldest first: blank ones and a
    repeat of the last one are not kept, and the oldest fall off the cap. */
export function addToHistory(entries: readonly string[], text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed || entries[entries.length - 1] === trimmed) return [...entries];
  return [...entries, trimmed].slice(-HISTORY_LIMIT);
}

/** Where the composer stands in the history: `index` null is the unsent
    draft, and `stash` is that draft, kept while an older message shows. */
export interface HistoryCursor {
  index: number | null;
  stash: string;
}

export const HISTORY_START: HistoryCursor = { index: null, stash: "" };

/**
 * One Up or Down in the message box (specs/agents/agent-pane.feature.md
 * "Up and Down recall sent messages"): Up shows the message before the one
 * showing, Down the one after and, past the newest, the draft that was
 * there. Null when there is nowhere to go.
 */
export function historyStep(
  entries: readonly string[],
  cursor: HistoryCursor,
  direction: "up" | "down",
  draft: string,
): { cursor: HistoryCursor; draft: string } | null {
  if (direction === "up") {
    const index = cursor.index === null ? entries.length - 1 : cursor.index - 1;
    if (index < 0) return null;
    return { cursor: { index, stash: cursor.index === null ? draft : cursor.stash }, draft: entries[index]! };
  }
  if (cursor.index === null) return null;
  const index = cursor.index + 1;
  if (index >= entries.length) return { cursor: HISTORY_START, draft: cursor.stash };
  return { cursor: { index, stash: cursor.stash }, draft: entries[index]! };
}

// --- Context references ------------------------------------------------------

/** What the pane keeps about the files that go with a message: whether the
    open feature or file is one of them, and the ones pinned to stay. */
export interface RefState {
  follow: boolean;
  pinned: string[];
}

/** A file's name, for its chip: `specs/billing/quotes.feature.md` -> `quotes`. */
export function refLabel(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.feature\.md$/, "") || path;
}

/**
 * The files that go with the next message (specs/agents/agent-pane.feature.md
 * "The open feature or file goes with a message"): the pinned ones, then the
 * open one while it is followed — once, and marked as the automatic one.
 * `offer` is the open file when it is not going, so the row can offer it.
 */
export function composeRefs(
  current: string | null,
  state: RefState,
): { refs: { path: string; auto: boolean }[]; offer: string | null } {
  const pinned = [...new Set(state.pinned)];
  const isPinned = current !== null && pinned.includes(current);
  const refs = pinned.map((path) => ({ path, auto: false }));
  if (current !== null && state.follow && !isPinned) refs.push({ path: current, auto: true });
  return { refs, offer: current !== null && !state.follow && !isPinned ? current : null };
}

// --- "@" picks a file ---------------------------------------------------------
// (specs/agents/agent-pane.feature.md "@ picks a file for the context")

/** At most this many files go with one message (src/server/agent.ts MAX_REFS). */
export const MAX_REFS = 20;

/** One file the "@" popup offers (src/server/agentFiles.ts AgentFileHit). */
export interface AgentFileHit {
  /** What the message's refs carry. */
  ref: string;
  /** How the message's words name it: short, the refs carry the full path. */
  mention: string;
  /** Relative to the folder it was found in. */
  path: string;
  name: string;
  indexes: number[];
  /** Found in the open folder, which is not the session's. */
  open?: true;
}

/**
 * The "@" being typed at the caret: an "@" at the start of the text or
 * after a space, and what follows it up to the caret with no space in
 * between. Null when the caret is not in one — so an e-mail address
 * ("a@b.com") opens nothing.
 */
export function mentionAt(draft: string, caret: number): { start: number; query: string } | null {
  const head = draft.slice(0, Math.max(0, Math.min(caret, draft.length)));
  const match = /(^|\s)@(\S*)$/.exec(head);
  if (!match) return null;
  return { start: head.length - match[2]!.length - 1, query: match[2]! };
}

/** The draft after picking a file: the "@" and what was typed become
    `@<mention> `, the caret after it. A name with a space is quoted. */
export function applyMention(
  draft: string,
  at: { start: number; query: string },
  mention: string,
): { draft: string; caret: number } {
  const end = at.start + 1 + at.query.length;
  const named = /\s/.test(mention) ? `@"${mention}"` : `@${mention}`;
  const before = draft.slice(0, at.start) + named + " ";
  const after = draft.slice(end).replace(/^ /, "");
  return { draft: before + after, caret: before.length };
}

/** The files the "@" popup offers for what was typed after it. */
export async function fetchAgentFiles(folder: string, query: string, signal?: AbortSignal): Promise<AgentFileHit[]> {
  const params = new URLSearchParams({ folder, q: query });
  const res = await fetch(`/api/agent/files?${params}`, signal ? { signal } : undefined);
  const body = (await res.json().catch(() => ({}))) as { results?: AgentFileHit[]; error?: string };
  if (!res.ok) throw new Error(body.error ?? `Listing the files failed (${res.status})`);
  return body.results ?? [];
}

// --- Geometry --------------------------------------------------------------

// Wide enough for the composer bar's one row — folder, model, effort, mode
// and Send — with the names still readable.
export const AGENT_MIN_WIDTH = 420;
export const AGENT_DEFAULT_WIDTH = 460;

/** Between the minimum and 60% of the window — the editor keeps the rest. */
export function clampAgentWidth(width: number, innerWidth: number): number {
  const max = Math.max(AGENT_MIN_WIDTH, Math.round(innerWidth * 0.6));
  return Math.min(max, Math.max(AGENT_MIN_WIDTH, Math.round(width)));
}

/** Whether the transcript should keep scrolling to new items: it does while
    the user is within `slack` px of the bottom. */
export function shouldFollow(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  slack = 48,
): boolean {
  return scrollHeight - (scrollTop + clientHeight) <= slack;
}

/**
 * The name a session gets when the user types none —
 * "Session 2026-09-04 15:30:30 PDT" (specs/launch-ai-agent-session.feature.md
 * step 8): local time, with the zone's short name so the log reads the same
 * from anywhere.
 */
export function defaultSessionName(date: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ` +
    `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
  const zone = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" })
    .formatToParts(date)
    .find((part) => part.type === "timeZoneName")?.value;
  return zone ? `Session ${stamp} ${zone}` : `Session ${stamp}`;
}

export function formatCost(usd: number | null): string {
  if (usd === null) return "";
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** One decimal at most, none when it is .0: 7.4, 33, 1. */
function oneDecimal(n: number): string {
  const fixed = n.toFixed(1);
  return fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed;
}

/**
 * A token count the way Claude Desktop writes it: 733, 7.4k, 151.5k, 1M.
 * A count that would round up to the next unit is written in it (999.96k
 * is 1M, not 1000k).
 */
export function formatTokens(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1_000) return String(v);
  if (v < 999_950) return `${oneDecimal(v / 1_000)}k`;
  return `${oneDecimal(v / 1_000_000)}M`;
}

/** A share of the window: 15%, 6.3%, 0.1%; "<0.1%" for a sliver that is not none. */
export function formatPercent(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return "0%";
  const pct = (100 * part) / whole;
  if (pct < 0.05) return "<0.1%";
  return `${oneDecimal(pct)}%`;
}

export function isFinalStatus(status: ChatStatus): boolean {
  return status === "ended" || status === "error";
}

// --- Tabs (specs/agents/agent-pane.feature.md "Each session has its own
// tab, at most five") ---------------------------------------------------------

export { MAX_OPEN_SESSIONS };

/** The toast after a folder switch closed sessions; null when none went. */
export function closedSessionsNote(count: unknown): string | null {
  if (typeof count !== "number" || count < 1) return null;
  return `Closed ${count} coding agent session${count === 1 ? "" : "s"} from the other folder`;
}

/** The sessions as the tab row shows them: in the order they started, so a
    new one opens on the right. */
export function tabOrder<T extends Pick<ChatSessionMeta, "startedAt">>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0));
}

/** Whether another session can open: every open tab counts, ended ones too. */
export function canOpenAnother(s: Pick<AgentChatStore, "list"> = state): boolean {
  return s.list.length < MAX_OPEN_SESSIONS;
}

/** The tab that takes over when `id`'s closes: the one to its right, else
    the one to its left, else none (the new-session screen). */
export function neighborTab(list: readonly ChatSessionMeta[], id: string): string | null {
  const tabs = tabOrder(list);
  const at = tabs.findIndex((m) => m.id === id);
  if (at < 0) return tabs[tabs.length - 1]?.id ?? null;
  return tabs[at + 1]?.id ?? tabs[at - 1]?.id ?? null;
}

/** Whether the agent is at work in a session — closing its tab asks first. */
export function isBusy(status: ChatStatus): boolean {
  return status === "running" || status === "awaiting_input";
}

/**
 * Whether an ended session takes a message that carries it on
 * (specs/agents/agent-pane.feature.md "An ended session continues with the
 * next message"): its agent resumes conversations and said which one this
 * is. The server has the last word — the folder may be gone.
 */
export function canContinue(
  meta: Pick<ChatSessionMeta, "status" | "agentSessionId" | "agent">,
  agents: readonly AgentDescriptor[] = state.agents,
): boolean {
  return canContinueSession(meta, describeAgent(meta.agent, agents).capabilities);
}

/**
 * When an earlier session was last active, as its row says it: how long
 * ago within the day, the date and time before that.
 */
export function lastActiveText(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  return then.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** The earlier sessions a filter leaves: every word of it is in the name,
    the first message, the folder or the branch. */
export function filterPastSessions(sessions: readonly PastSession[], filter: string): PastSession[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...sessions];
  return sessions.filter((s) => {
    const text = [s.name, s.firstPrompt, s.folder, s.branch].filter(Boolean).join("\n").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** Whether the message box takes a message now: a session that is ready
    sends it, one at work keeps it waiting for the turn to end. */
export function takesMessages(status: ChatStatus): boolean {
  return status === "idle" || isBusy(status);
}

/**
 * What a waiting message says of itself, and whether it offers "Send now":
 * while the agent works it is queued behind the turn, and Send now stops the
 * turn for it — where the agent can be stopped; with the agent ready (the
 * turn before was stopped or failed) Send now just sends it; a session that
 * ended never sent it.
 */
export function waitingState(
  status: ChatStatus,
  agent: Pick<AgentDescriptor, "label" | "capabilities">,
): { label: string; sendNow: boolean; hint: string } {
  if (isFinalStatus(status)) return { label: "Not sent — the session ended", sendNow: false, hint: "" };
  if (status === "idle") return { label: "Not sent yet", sendNow: true, hint: "Send this message now" };
  if (status === "starting") return { label: `Queued — sent once ${agent.label} is ready`, sendNow: false, hint: "" };
  return agent.capabilities.canInterrupt
    ? { label: "Queued — sent when this turn ends", sendNow: true, hint: `Stop ${agent.label} and send this message now` }
    : { label: "Queued — sent when this turn ends", sendNow: false, hint: "" };
}

// --- Persistence (device-local, like the sidebar width) --------------------

const WIDTH_KEY = "sd-agent-width";
const OPEN_KEY = "sd-agent-open";
const ACTIVE_KEY = "sd-agent-session";
const WORKTREE_KEY = "sd-agent-worktree";
const HISTORY_KEY = "sd-agent-history";
const FOLLOW_KEY = "sd-agent-follow";

function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private mode or no storage: the pane just forgets.
  }
}

export function readAgentWidth(): number {
  const n = Number(readLocal(WIDTH_KEY));
  const inner = typeof window === "undefined" ? 1280 : window.innerWidth;
  return Number.isFinite(n) && n > 0 ? clampAgentWidth(n, inner) : AGENT_DEFAULT_WIDTH;
}

export function readAgentOpen(): boolean {
  return readLocal(OPEN_KEY) === "1";
}

/** Whether new sessions get a worktree of their own: the last pick, as in Claude Desktop. */
export function readAgentWorktree(): boolean {
  return readLocal(WORKTREE_KEY) === "1";
}

export function writeAgentWorktree(on: boolean): void {
  writeLocal(WORKTREE_KEY, on ? "1" : null);
}

/** The messages sent from this device, oldest first — one list for every
    session, like a shell's. */
export function readPromptHistory(): string[] {
  try {
    const list: unknown = JSON.parse(readLocal(HISTORY_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string").slice(-HISTORY_LIMIT) : [];
  } catch {
    return [];
  }
}

/** Keep a sent message for Up to recall; the list as it now stands. */
export function pushPromptHistory(text: string): string[] {
  const next = addToHistory(readPromptHistory(), text);
  writeLocal(HISTORY_KEY, JSON.stringify(next));
  return next;
}

/** Whether the open feature or file goes with a message: on until removed. */
export function readAgentFollow(): boolean {
  return readLocal(FOLLOW_KEY) !== "0";
}

export function writeAgentFollow(on: boolean): void {
  writeLocal(FOLLOW_KEY, on ? null : "0");
}

// --- Worktrees (specs/agents/agent-pane.feature.md "A session can run in
// its own git worktree") -----------------------------------------------------

/** What the server says of a folder (src/server/agentWorktree.ts folderGitInfo). */
export interface FolderGitInfo {
  canWorktree: boolean;
  reason?: string;
  repo?: string;
  branch?: string;
  /** The branch a worktree session has to start from, where the repo has an origin. */
  base?: string;
}

// A folder's answer is kept for a while: the bar asks on every render of
// the new-session screen, and a repo seldom stops being one.
const FOLDER_TTL_MS = 30_000;
const folderInfos = new Map<string, { at: number; info: Promise<FolderGitInfo> }>();

// An answer asked for again — the branch may have been switched — is still
// shared by everything that asks in the same moment (the bar and the popover).
const FOLDER_AGAIN_MS = 1_000;

/** Whether a folder can have worktrees, and why not; a failed ask is "cannot". */
export function loadFolderInfo(path: string, maxAgeMs = FOLDER_TTL_MS): Promise<FolderGitInfo> {
  const kept = folderInfos.get(path);
  if (kept && Date.now() - kept.at < maxAgeMs) return kept.info;
  const info = call<FolderGitInfo>(`/api/agent/folder?path=${encodeURIComponent(path)}`).catch(
    (e: Error): FolderGitInfo => ({ canWorktree: false, reason: e.message }),
  );
  folderInfos.set(path, { at: Date.now(), info });
  return info;
}

/** Tests: forget every folder's answer. */
export function forgetFolderInfos(): void {
  folderInfos.clear();
}

/**
 * A folder's git facts for the bar; null while they load. The bar shows the
 * branch the folder has checked out, which changes under it: the facts are
 * asked for again when `stamp` changes (a session's status — its agent may
 * have switched branches in a turn) and when the window is looked at again
 * (the user may have, in a terminal).
 */
export function useFolderInfo(path: string | null, stamp?: unknown): FolderGitInfo | null {
  const [info, setInfo] = useState<{ path: string; info: FolderGitInfo } | null>(null);
  const asked = useRef<{ path: string; stamp: unknown } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    const ask = (again: boolean) =>
      void loadFolderInfo(path, again ? FOLDER_AGAIN_MS : FOLDER_TTL_MS).then((i) => {
        if (live) setInfo({ path, info: i });
      });
    ask(asked.current?.path === path && asked.current.stamp !== stamp);
    asked.current = { path, stamp };
    const onFocus = () => ask(true);
    window.addEventListener("focus", onFocus);
    return () => {
      live = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [path, stamp]);
  return info && info.path === path ? info.info : null;
}

/** A folder's branch as the bar names it: null where there is none to name. */
export function folderBranch(info: FolderGitInfo | null): { name: string; tooltip: string } | null {
  if (!info?.branch) return null;
  const where = info.repo ? ` · ${info.repo}` : "";
  // `git rev-parse --abbrev-ref HEAD` says "HEAD" for a commit checked out by itself.
  if (info.branch === "HEAD") return { name: "detached", tooltip: `Detached HEAD — no branch is checked out${where}` };
  return { name: info.branch, tooltip: `Branch ${info.branch} is checked out${where}` };
}

/** What the Worktree box says of a folder: what ticking it does, or why it cannot be. */
export function worktreeTooltip(info: FolderGitInfo | null): string {
  if (!info) return "Worktree · checking the folder…";
  if (!info.canWorktree) return `Worktree · ${info.reason ?? "this folder cannot have one"}`;
  const own = "the session gets a git worktree of its own, on a new branch off";
  if (!info.base) {
    return `Worktree · ${own} ${info.branch && info.branch !== "HEAD" ? info.branch : "the current commit"}`;
  }
  if (info.branch !== info.base) {
    const on = info.branch && info.branch !== "HEAD" ? `is on ${info.branch}` : "has a detached HEAD";
    return `Worktree · this folder ${on}: it is switched to ${info.base} and brought level with origin, then ${own} ${info.base}`;
  }
  return `Worktree · ${own} ${info.base}, once ${info.base} is level with origin`;
}

/** What starting a session did to the folder's checkout, for a toast; null when it did nothing. */
export function worktreeSwitchedNote(meta: Pick<ChatSessionMeta, "worktree">): string | null {
  const wt = meta.worktree;
  if (!wt?.switchedFrom || !wt.base) return null;
  const from = wt.switchedFrom === "HEAD" ? "a detached HEAD" : wt.switchedFrom;
  // Started anyway on commits origin lacks: it is not level, so not said to be.
  const how = wt.ahead ? `, with its ${wt.ahead === 1 ? "commit" : `${wt.ahead} commits`} origin lacks` : ", level with origin";
  return `Switched ${wt.repo} from ${from} to ${wt.base}${how}, for the worktree`;
}

/** What starting a session said about its worktree, for a toast; null says nothing. */
export function worktreeStartedNote(meta: Pick<ChatSessionMeta, "worktree">): string | null {
  const wt = meta.worktree;
  if (!wt?.unchecked) return null;
  return `Could not reach origin (${wt.unchecked}) — the worktree started from ${wt.base ?? "the branch"} as last fetched`;
}

/** What closing a session said about its worktree, for a toast; null says nothing. */
export function worktreeClosedNote(meta: Pick<ChatSessionMeta, "worktree">, outcome: unknown): string | null {
  if (!meta.worktree || outcome !== "kept") return null;
  return `Kept the worktree at ${meta.worktree.path} — it has uncommitted changes (branch ${meta.worktree.branch})`;
}

// --- Checking the source is up to date before a session ----------------------
// (specs/agents/agent-plugins.feature.md "A coding session should check that
// source is up to date"): before a session starts in a code repo, the pane
// reads how its branch stands against the remote of record so new work branches
// from the right place, and can refresh it first.

/** How a code repo stands (src/server/agentSource.ts SourceStatus). */
export interface SourceStatus {
  repo?: string;
  branch?: string;
  upstream?: string;
  online: boolean;
  hasRemote: boolean;
  detached: boolean;
  behind: number;
  ahead: number;
  dirty: boolean;
  reason?: string;
  /** With commits the upstream lacks: the remote's branches that hold them. */
  heldBy?: string[];
}

/** What a refresh did (src/server/agentSource.ts RefreshResult). */
export interface RefreshResult {
  ok: boolean;
  message: string;
  conflicted: boolean;
}

/** How to bring the branch up to date. */
export type RefreshMode = "merge" | "rebase";

/** Read a folder's source state; a fetch per call so it reflects the remote now. */
export function loadSourceStatus(path: string): Promise<SourceStatus> {
  return call<SourceStatus>(`/api/agent/source?path=${encodeURIComponent(path)}`).catch(
    (e: Error): SourceStatus => ({
      online: false,
      hasRemote: false,
      detached: false,
      behind: 0,
      ahead: 0,
      dirty: false,
      reason: e.message,
    }),
  );
}

/** Run the refresh the user picked before the session starts. */
export function refreshSource(path: string, mode: RefreshMode): Promise<RefreshResult> {
  return call<RefreshResult>("/api/agent/source/refresh", {
    method: "POST",
    body: JSON.stringify({ path, mode }),
  });
}

/** Whether the source is worth stopping to look at before starting a session. */
export function sourceNeedsAttention(s: SourceStatus): boolean {
  // Detached or no-commit states cannot be refreshed; show them so the user
  // knows where new work would branch from. A local-only branch with nothing
  // to compare against is fine to start on without a dialog.
  if (s.detached) return true;
  if (!s.hasRemote) return false;
  // Behind the remote is the case the dialog exists for; ahead or offline are
  // worth a look so the user confirms the starting point.
  return s.behind > 0 || s.ahead > 0 || !s.online;
}

// --- The store -------------------------------------------------------------

export type Connection = "idle" | "connecting" | "live" | "reconnecting" | "closed";

export interface SessionState {
  meta: ChatSessionMeta;
  commands: SlashCommandInfo[];
  transcript: Transcript;
  connection: Connection;
}

export interface AgentChatStore {
  open: boolean;
  width: number;
  activeId: string | null;
  sessions: Record<string, SessionState>;
  /** Every session the server knows, newest first. */
  list: ChatSessionMeta[];
  /** The agents the plugins supply (from /api/state), by rank. */
  agents: AgentDescriptor[];
  /** Marketplace plugins that would supply an agent, not installed. */
  agentOffers: AgentOffer[];
  /** Each agent's models and new-session defaults, as last loaded
      (loadChoices); null for an agent that offers none. */
  choices: Record<ChatAgent, AgentChoices | null>;
}

let state: AgentChatStore = {
  open: false,
  width: AGENT_DEFAULT_WIDTH,
  activeId: null,
  sessions: {},
  list: [],
  agents: [],
  agentOffers: [],
  choices: {},
};
const listeners = new Set<() => void>();
const streams = new Map<string, AbortController>();

/**
 * How long a loaded list of models is used before the next reader loads it
 * again. The list is what the agent's sign-in offers, which changes under
 * the window — an account given a model, a proxy that lists another — so
 * the pane holds it for a minute rather than for as long as it is open.
 */
export const CHOICES_TTL_MS = 60_000;

/** When each agent's choices arrived, and the load in flight for it. */
const choicesAt = new Map<ChatAgent, number>();
const choicesLoading = new Map<ChatAgent, Promise<AgentChoices | null>>();

function set(patch: Partial<AgentChatStore>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function setSession(id: string, patch: Partial<SessionState>): void {
  const current = state.sessions[id];
  if (!current) return;
  set({ sessions: { ...state.sessions, [id]: { ...current, ...patch } } });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useAgentChat(): AgentChatStore {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/** An agent's models and new-session defaults, loaded from the server
    (loadChoices) for every model menu — the pane's bar, the import
    dialog's; null until they come, and for an agent that offers none.
    Every menu that mounts asks again, so a list that went stale while the
    window stayed open is refreshed before it is read; a list loaded within
    CHOICES_TTL_MS is served as it stands, without a request. */
export function useAgentChoices(agent: ChatAgent | null): AgentChoices | null {
  const store = useAgentChat();
  useEffect(() => {
    if (agent) void agentChat.loadChoices(agent).catch(() => undefined);
  }, [agent]);
  return agent ? (store.choices[agent] ?? null) : null;
}

/** For tests and the odd imperative read. */
export function agentChatState(): AgentChatStore {
  return state;
}

/** A refused request: its message, and whatever else the server answered. */
export class RequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly data: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new RequestError(data.error ?? `Request failed (${res.status})`, res.status, data as Record<string, unknown>);
  }
  return data;
}

/**
 * The commits origin lacks that refused a worktree session, when that is why
 * it was refused (specs/agents/agent-plugins.feature.md "start session with
 * branch that is ahead its origin"): the pane warns and offers to start
 * anyway. Null for any other failure.
 */
export function worktreeAheadOf(e: unknown): WorktreeAhead | null {
  if (!(e instanceof RequestError) || e.status !== 409) return null;
  const a = e.data.ahead as Partial<WorktreeAhead> | undefined;
  if (!a || typeof a.branch !== "string" || typeof a.upstream !== "string" || typeof a.ahead !== "number") return null;
  return {
    branch: a.branch,
    upstream: a.upstream,
    ahead: a.ahead,
    behind: typeof a.behind === "number" ? a.behind : 0,
    heldBy: Array.isArray(a.heldBy) ? a.heldBy.filter((n): n is string => typeof n === "string") : [],
  };
}

/** Apply one event: transcript, and the bits of meta that events carry. */
function receive(id: string, ev: ChatEvent): void {
  const s = state.sessions[id];
  if (!s || ev.seq <= s.transcript.lastSeq) return;
  const meta = { ...s.meta, lastSeq: ev.seq };
  let commands = s.commands;
  if (ev.kind === "status") {
    meta.status = ev.status;
    if (ev.agentSessionId) meta.agentSessionId = ev.agentSessionId;
    if (ev.model) meta.model = ev.model;
    if (ev.account) meta.account = ev.account;
    if (ev.permissionMode) meta.permissionMode = ev.permissionMode;
    if (ev.commands) commands = ev.commands;
    if (isFinalStatus(ev.status)) meta.endedAt = ev.at;
    // An ended session a message carried on is at work again.
    else delete meta.endedAt;
  } else if (ev.kind === "mode") {
    meta.permissionMode = ev.permissionMode;
  } else if (ev.kind === "model") {
    if (ev.model) meta.model = ev.model;
    else delete meta.model;
  } else if (ev.kind === "effort") {
    if (ev.effort) meta.effort = ev.effort;
    else delete meta.effort;
  } else if (ev.kind === "context") {
    meta.context = ev.context;
  }
  setSession(id, { meta, commands, transcript: applyEvent(s.transcript, ev) });
  set({ list: state.list.map((m) => (m.id === id ? meta : m)) });
  // A question nobody is looking at would hang the session in silence.
  if (ev.kind === "permission_request" && (!state.open || state.activeId !== id)) {
    toast.info(`${agentLabel(s.meta.agent)} is waiting for your approval in the coding agent pane`);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Read the session's event stream until it ends, reopening it from the last
 * sequence seen whenever it drops before the session is final.
 */
async function stream(id: string): Promise<void> {
  streams.get(id)?.abort();
  const ctrl = new AbortController();
  streams.set(id, ctrl);
  let backoff = 500;
  let first = true;
  while (!ctrl.signal.aborted) {
    const s = state.sessions[id];
    if (!s) return;
    if (isFinalStatus(s.meta.status)) {
      setSession(id, { connection: "closed" });
      return;
    }
    setSession(id, { connection: first ? "connecting" : "reconnecting" });
    try {
      const res = await fetch(`/api/agent/chat/${id}/events?after=${s.transcript.lastSeq}`, {
        signal: ctrl.signal,
        headers: { accept: "application/x-ndjson" },
      });
      if (res.status === 404) {
        // Gone from the server (ended elsewhere, or a restart).
        forget(id);
        return;
      }
      if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
      setSession(id, { connection: "live" });
      backoff = 500;
      first = false;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          try {
            receive(id, JSON.parse(line) as ChatEvent);
          } catch {
            // A torn line; the next reconnect replays from lastSeq.
          }
        }
      }
    } catch {
      if (ctrl.signal.aborted) return;
    }
    const now = state.sessions[id];
    if (!now || isFinalStatus(now.meta.status)) {
      if (now) setSession(id, { connection: "closed" });
      return;
    }
    await sleep(backoff);
    backoff = Math.min(backoff * 2, 5000);
  }
}

/** Catch up with a session whose stream closed, and follow it again. */
async function follow(id: string): Promise<void> {
  const s = state.sessions[id];
  if (!s) return;
  const data = await call<{ commands: SlashCommandInfo[]; events: ChatEvent[] }>(`/api/agent/chat/${id}`);
  for (const ev of data.events) receive(id, ev);
  void stream(id);
}

function forget(id: string): void {
  streams.get(id)?.abort();
  streams.delete(id);
  const sessions = { ...state.sessions };
  delete sessions[id];
  // The active tab closing hands over to its neighbor in the tab row.
  const activeId = state.activeId === id ? neighborTab(state.list, id) : state.activeId;
  const list = state.list.filter((m) => m.id !== id);
  set({ sessions, list, activeId });
  writeLocal(ACTIVE_KEY, activeId);
  // The next session may be known only from the list — load it so the pane shows it.
  if (activeId && !sessions[activeId]) void agentChat.openSession(activeId).catch(() => undefined);
}

/** Keep an agent's models and defaults, as freshly loaded. */
function keepChoices(agent: ChatAgent, choices: AgentChoices | null): void {
  choicesAt.set(agent, Date.now());
  set({ choices: { ...state.choices, [agent]: choices } });
}

/** The kept choices follow a default the server just took. */
function rememberDefault(agent: ChatAgent, patch: AgentDefaultsPatch): void {
  const current = state.choices[agent];
  if (!current) return;
  set({ choices: { ...state.choices, [agent]: { ...current, ...patch } } });
}

export interface CreateSessionOptions {
  name: string;
  /** Which agent drives the chat; absent is the first one whose CLI is there. */
  agent?: ChatAgent;
  prompt?: string;
  /** Images pasted with the first message. */
  images?: ImageUpload[];
  /** The files that go with the first message, relative to the open folder. */
  refs?: string[];
  permissionMode?: PermissionMode;
  /** The folder to work in; absent is the code repo, else the data repo. */
  cwd?: string;
  /** The model to start on; absent is the agent's default. */
  model?: string;
  /** The effort to start at; absent is the agent's default. */
  effort?: EffortLevel;
  /** Run in a git worktree of its own, on a new branch off the folder's. */
  worktree?: boolean;
  /** With a worktree: start even off a main with commits origin lacks,
      after the pane warned about them (worktreeAheadOf). */
  startAhead?: boolean;
}

/** The pane is offered when an agent plugin is there, or one could be
    installed for a CLI that is. */
export function agentPaneOffered(s: Pick<AgentChatStore, "agents" | "agentOffers"> = state): boolean {
  return s.agents.length > 0 || s.agentOffers.some((o) => o.cliFound);
}

export const agentChat = {
  /** Take the agents off an /api/state answer, and return them. Every reader
      of that answer calls this — the boot load, a Settings change, and the
      re-read after a plugin is installed, updated or rebuilt — so the pane
      button follows an agent plugin that arrives while the window is open. */
  applyState(data: { agents?: unknown; agentOffers?: unknown }): AgentDescriptor[] {
    const known = agentsFromState(data);
    agentChat.setAgents(known, offersFromState(data));
    return known;
  },
  /** What /api/state said of the agents; unchanged lists leave the store alone. */
  setAgents(agents: AgentDescriptor[], agentOffers: AgentOffer[] = state.agentOffers): void {
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    if (same(agents, state.agents) && same(agentOffers, state.agentOffers)) return;
    // A descriptor that moved on (a sign-in, a plugin update) may offer
    // other models: ask again the next time the pickers want them.
    const choices = Object.fromEntries(
      Object.entries(state.choices).filter(([id]) =>
        same(agents.find((a) => a.id === id), state.agents.find((a) => a.id === id)),
      ),
    );
    for (const id of [...choicesAt.keys()]) if (!(id in choices)) choicesAt.delete(id);
    set({ agents: [...agents].sort(byRank), agentOffers, choices });
  },
  openPane(): void {
    if (!state.open) set({ open: true });
    writeLocal(OPEN_KEY, "1");
  },
  closePane(): void {
    if (state.open) set({ open: false });
    writeLocal(OPEN_KEY, "0");
  },
  togglePane(): void {
    if (state.open) agentChat.closePane();
    else agentChat.openPane();
  },
  setWidth(width: number, persist = true): void {
    if (width !== state.width) set({ width });
    if (persist) writeLocal(WIDTH_KEY, String(width));
  },
  /** Show a session; one not yet loaded is fetched and streamed. */
  setActive(id: string | null): void {
    set({ activeId: id });
    writeLocal(ACTIVE_KEY, id);
    if (id && !state.sessions[id]) void agentChat.openSession(id);
  },
  /** Fetch the whole transcript, then follow the live stream. A session
      opened with `activate: false` loads behind the others: its tab keeps
      up while another is shown. */
  async openSession(id: string, { activate = true }: { activate?: boolean } = {}): Promise<void> {
    const data = await call<{ meta: ChatSessionMeta; commands: SlashCommandInfo[]; events: ChatEvent[] }>(
      `/api/agent/chat/${id}`,
    );
    let transcript = EMPTY_TRANSCRIPT;
    for (const ev of data.events) transcript = applyEvent(transcript, ev);
    const session: SessionState = {
      meta: data.meta,
      commands: data.commands,
      transcript,
      connection: "idle",
    };
    const known = state.list.some((m) => m.id === id);
    set({
      sessions: { ...state.sessions, [id]: session },
      list: known ? state.list.map((m) => (m.id === id ? data.meta : m)) : [data.meta, ...state.list],
      ...(activate ? { activeId: id } : {}),
    });
    if (activate) writeLocal(ACTIVE_KEY, id);
    void stream(id);
  },
  /** Start a chat and show it. Throws with the server's words on failure. */
  async createSession(opts: CreateSessionOptions): Promise<string> {
    const meta = await call<ChatSessionMeta>("/api/agent/chat", {
      method: "POST",
      body: JSON.stringify(opts),
    });
    await agentChat.openSession(meta.id);
    agentChat.openPane();
    const switched = worktreeSwitchedNote(meta);
    if (switched) toast.info(switched);
    const note = worktreeStartedNote(meta);
    // Kept on screen until dismissed: the worktree may be behind origin.
    if (note) toast.error(note);
    return meta.id;
  },
  /** The server's sessions: each is a tab, and every tab is followed live
      — one started elsewhere (a spec's Start session, a self-fix) included
      — so a session at work behind another keeps its dot up to date and
      can ask for approval. */
  async refreshList(): Promise<void> {
    const data = await call<{ sessions: ChatSessionMeta[] }>("/api/agent/chat");
    set({ list: data.sessions });
    for (const id of Object.keys(state.sessions)) {
      if (!data.sessions.some((m) => m.id === id)) forget(id);
    }
    await Promise.all(
      data.sessions
        .filter((m) => !state.sessions[m.id])
        .map((m) => agentChat.openSession(m.id, { activate: false }).catch(() => undefined)),
    );
  },
  /** The user switched folders (specs/agents/agent-pane.feature.md
      "Switching folders closes the other folder's sessions"): the server
      closed the other folder's sessions before it answered, so their tabs
      go; the pane shows a tab of this folder's, else the new-session
      screen. The old folder's git facts go too. */
  async switchedFolder(): Promise<void> {
    forgetFolderInfos();
    await agentChat.refreshList().catch(() => undefined);
  },
  /** On boot: the remembered pane state, every open session, and the
      remembered one shown if it is still there (else the newest). */
  async restore(): Promise<void> {
    set({ width: readAgentWidth(), open: readAgentOpen() });
    try {
      await agentChat.refreshList();
    } catch {
      return;
    }
    const remembered = readLocal(ACTIVE_KEY);
    const loaded = state.list.filter((m) => state.sessions[m.id]);
    const pick = loaded.find((m) => m.id === remembered) ?? loaded[0];
    if (pick) {
      set({ activeId: pick.id });
      writeLocal(ACTIVE_KEY, pick.id);
    }
  },
  async send(id: string, text: string, images: ImageUpload[] = [], refs: string[] = []): Promise<void> {
    // A message to an ended session carries it on: its stream closed when
    // it ended, so what the message set off is fetched, and followed again.
    const ended = isFinalStatus(state.sessions[id]?.meta.status ?? "idle");
    await call(`/api/agent/chat/${id}/message`, {
      method: "POST",
      body: JSON.stringify({ text, ...(images.length ? { images } : {}), ...(refs.length ? { refs } : {}) }),
    });
    if (ended) await follow(id).catch(() => undefined);
  },
  /** The open folder's earlier sessions, last active first
      (specs/agents/agent-pane.feature.md "Earlier sessions are listed and
      open in a tab"). */
  async loadHistory(): Promise<PastSession[]> {
    return (await call<{ sessions: PastSession[] }>("/api/agent/history")).sessions;
  },
  /** Open an earlier session as a tab, and show it. */
  async reopen(id: string): Promise<void> {
    await call<ChatSessionMeta>(`/api/agent/history/${id}/open`, { method: "POST" });
    await agentChat.openSession(id);
    agentChat.openPane();
  },
  async answer(
    id: string,
    answer: {
      requestId: string;
      behavior: "allow" | "deny";
      message?: string;
      updatedInput?: Record<string, unknown>;
      remember?: boolean;
      permissionMode?: PermissionMode;
    },
  ): Promise<void> {
    await call(`/api/agent/chat/${id}/permission`, { method: "POST", body: JSON.stringify(answer) });
  },
  async interrupt(id: string): Promise<void> {
    await call(`/api/agent/chat/${id}/interrupt`, { method: "POST" });
  },
  /** "Send now" on a waiting message: the server stops the turn under way
      and sends it. One that went meanwhile (the turn ended by itself) has
      nothing left to do. */
  async sendNow(id: string, messageId: string): Promise<void> {
    await call(`/api/agent/chat/${id}/waiting/${encodeURIComponent(messageId)}/send`, { method: "POST" }).catch(
      (e: Error) => {
        if (!/no such waiting message/.test(e.message)) throw e;
      },
    );
  },
  /** Take a waiting message back before it is sent. */
  async unqueue(id: string, messageId: string): Promise<void> {
    await call(`/api/agent/chat/${id}/waiting/${encodeURIComponent(messageId)}`, { method: "DELETE" }).catch(
      (e: Error) => {
        if (!/no such waiting message/.test(e.message)) throw e;
      },
    );
  },
  async setMode(id: string, permissionMode: PermissionMode): Promise<void> {
    await call(`/api/agent/chat/${id}/mode`, {
      method: "PUT",
      body: JSON.stringify({ permissionMode }),
    });
  },
  /** The models an agent offers and what a new session starts on. An
      answer serves for CHOICES_TTL_MS; after that the next reader loads it
      again, because the sign-in behind the list can offer other models
      while the window stays open — the pane used to show the list it first
      loaded until the agent's plugin was switched off and on again. The
      list already loaded stays in the store while the new one is on its
      way, so no menu empties, and readers that ask at once share the one
      request. `force` loads even a fresh list. */
  async loadChoices(agent: ChatAgent, force = false, now = Date.now()): Promise<AgentChoices | null> {
    const fresh = now - (choicesAt.get(agent) ?? -Infinity) < CHOICES_TTL_MS;
    if (!force && fresh && agent in state.choices) return state.choices[agent] ?? null;
    const loading = choicesLoading.get(agent);
    if (loading) return loading;
    const load = call<{ choices: AgentChoices | null }>(`/api/agent/agents/${encodeURIComponent(agent)}/choices`)
      .then((data) => {
        keepChoices(agent, data.choices);
        return data.choices;
      })
      .finally(() => {
        if (choicesLoading.get(agent) === load) choicesLoading.delete(agent);
      });
    choicesLoading.set(agent, load);
    return load;
  },
  /** The pane's Retry (specs/agents/agent-pane.feature.md S14): the server
      tries the agent's API again from the open folder and answers with the
      choices, which carry what it found. */
  async reconnect(agent: ChatAgent): Promise<AgentChoices | null> {
    const data = await call<{ choices: AgentChoices | null }>(
      `/api/agent/agents/${encodeURIComponent(agent)}/reconnect`,
      { method: "POST" },
    );
    keepChoices(agent, data.choices);
    return data.choices;
  },
  /** Ask again for every list already loaded: an agent's sign-in changed
      (the plugin events stream), so its models and the header's account
      chip may have moved on though its descriptor did not. */
  reloadChoices(): Promise<unknown> {
    return Promise.all(Object.keys(state.choices).map((agent) => agentChat.loadChoices(agent, true).catch(() => null)));
  },
  /** What an agent offers, already known (tests; a reader that has them),
      counting as freshly loaded; undefined forgets it, so the next menu
      asks the server again. */
  setChoices(agent: ChatAgent, choices: AgentChoices | null | undefined): void {
    const next = { ...state.choices };
    if (choices === undefined) {
      delete next[agent];
      choicesAt.delete(agent);
    } else {
      next[agent] = choices;
      choicesAt.set(agent, Date.now());
    }
    set({ choices: next });
  },
  /** A pick in the new-session bar: what the agent's sessions start on. */
  async saveDefaults(agent: ChatAgent, patch: AgentDefaultsPatch): Promise<void> {
    const data = await call<{ choices: AgentChoices | null }>(
      `/api/agent/agents/${encodeURIComponent(agent)}/defaults`,
      { method: "PUT", body: JSON.stringify(patch) },
    );
    keepChoices(agent, data.choices);
  },
  /** Switch a running session's model; the server makes it the default too. */
  async setModel(id: string, model: string | null): Promise<void> {
    await call(`/api/agent/chat/${id}/model`, { method: "PUT", body: JSON.stringify({ model }) });
    const agent = state.sessions[id]?.meta.agent;
    if (agent) rememberDefault(agent, { model });
  },
  /** The session popover's Refresh: the agent counts its context window now
      ("full" asks the API for every category). The count also comes down
      the stream; it is shown here at once so the button has its answer. */
  async refreshContext(id: string, detail: ContextDetail = "full"): Promise<ChatContextUsage | null> {
    const data = await call<{ context: ChatContextUsage | null }>(`/api/agent/chat/${id}/context`, {
      method: "POST",
      body: JSON.stringify({ detail }),
    });
    const s = state.sessions[id];
    if (data.context && s) setSession(id, { meta: { ...s.meta, context: data.context } });
    return data.context;
  },
  /** The session popover's MCP servers: the agent's list as it stands now. */
  async mcpServers(id: string): Promise<ChatMcpServer[]> {
    return (await call<McpServersAnswer>(`/api/agent/chat/${id}/mcp`)).servers;
  },
  /** One action on one MCP server; the answer is the list afterwards and,
      for a sign-in, the page to open. */
  mcpAction(id: string, server: string, action: McpServerAction): Promise<McpServersAnswer> {
    return call<McpServersAnswer>(`/api/agent/chat/${id}/mcp`, {
      method: "POST",
      body: JSON.stringify({ server, action }),
    });
  },
  // The "MCP servers…" dialog (specs/agents/agent-pane.feature.md "MCP
  // servers before a session"): an agent's servers for the folder a new
  // session would work in — `cwd` when the new-session screen picked one,
  // else the folder a session starts in by default.
  /** The servers, what each costs in context and how much it was used. */
  mcpCatalog(agent: ChatAgent, cwd?: string): Promise<McpCatalog> {
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
    return call<McpCatalog>(`/api/agent/agents/${encodeURIComponent(agent)}/mcp${query}`);
  },
  /** One action on one server; the answer is the catalog afterwards and,
      for a sign-in, the page to open. */
  mcpCatalogAction(agent: ChatAgent, server: string, action: McpServerAction, cwd?: string): Promise<McpCatalog> {
    return call<McpCatalog>(`/api/agent/agents/${encodeURIComponent(agent)}/mcp`, {
      method: "POST",
      body: JSON.stringify({ server, action, ...(cwd ? { cwd } : {}) }),
    });
  },
  addMcpServer(agent: ChatAgent, server: McpServerDraft, cwd?: string): Promise<McpCatalog> {
    return call<McpCatalog>(`/api/agent/agents/${encodeURIComponent(agent)}/mcp/servers`, {
      method: "POST",
      body: JSON.stringify({ server, ...(cwd ? { cwd } : {}) }),
    });
  },
  removeMcpServer(agent: ChatAgent, name: string, cwd?: string): Promise<McpCatalog> {
    const query = new URLSearchParams({ name, ...(cwd ? { cwd } : {}) });
    return call<McpCatalog>(`/api/agent/agents/${encodeURIComponent(agent)}/mcp/servers?${query}`, { method: "DELETE" });
  },
  /** The dialog shut: the agent may stop what it kept running for it. */
  async releaseMcp(agent: ChatAgent, cwd?: string): Promise<void> {
    await call(`/api/agent/agents/${encodeURIComponent(agent)}/mcp/release`, {
      method: "POST",
      body: JSON.stringify(cwd ? { cwd } : {}),
    }).catch(() => undefined);
  },
  /** Switch a running session's effort; the server makes it the default too. */
  async setEffort(id: string, effort: EffortLevel | null): Promise<void> {
    await call(`/api/agent/chat/${id}/effort`, { method: "PUT", body: JSON.stringify({ effort }) });
    const agent = state.sessions[id]?.meta.agent;
    if (agent) rememberDefault(agent, { effort });
  },
  /** Open the session's folder in a Ghostty shell (specs/agents/agent-pane
      .feature.md "A worktree session opens in a Ghostty shell"); the server
      picks the folder from the session's record. Rejects with the server's
      reason, worded for a toast. */
  async openInGhostty(id: string): Promise<void> {
    await call(`/api/agent/chat/${id}/ghostty`, { method: "POST" });
  },
  async end(id: string): Promise<void> {
    const meta = state.sessions[id]?.meta ?? state.list.find((m) => m.id === id);
    const res = await call<{ worktree?: string }>(`/api/agent/chat/${id}`, { method: "DELETE" }).catch((e: Error) => {
      if (!/not found/.test(e.message)) throw e;
      return {} as { worktree?: string };
    });
    forget(id);
    // A worktree with changes in it stays: say where.
    const note = meta ? worktreeClosedNote(meta, res.worktree) : null;
    // Kept on screen until dismissed: the worktree may be behind origin.
    if (note) toast.error(note);
  },
};
