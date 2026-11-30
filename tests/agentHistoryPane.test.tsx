// Earlier sessions in the coding agent pane (specs/agents/agent-pane.feature
// .md "Earlier sessions are listed and open in a tab", "An ended session
// continues with the next message"): the header's Earlier sessions button
// and its dialog (src/frontend/SessionHistoryDialog.tsx), a picked session
// opening as a tab, and the message box of an ended session that its agent
// can carry on. React needs a DOM for the effects, so this file borrows one
// the way tests/agentTabs.test.tsx does.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "localStorage",
  "HTMLElement",
  "HTMLTextAreaElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "Event",
  "MutationObserver",
  "FocusEvent",
  "KeyboardEvent",
  "MouseEvent",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;
const realFetch = globalThis.fetch;

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
});

afterAll(async () => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  saved.clear();
  await happyWindow?.happyDOM.close();
});

beforeEach(() => forgetFolderInfos());

afterEach(async () => {
  // Close whatever a test left open, under its own server, before the next.
  for (const m of [...agentChatState().list]) await agentChat.end(m.id).catch(() => undefined);
  agentChat.setActive(null);
  globalThis.fetch = realFetch;
  localStorage.clear();
  forgetFolderInfos();
  agentChat.setAgents([]);
});

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { AgentPane } from "../src/frontend/AgentPane";
import { pastSessionFacts } from "../src/frontend/SessionHistoryDialog";
import {
  agentChat,
  agentChatState,
  canContinue,
  filterPastSessions,
  forgetFolderInfos,
  lastActiveText,
} from "../src/frontend/agentChat";
import type { ChatEvent, ChatSessionMeta, ChatStatus, PastSession } from "../src/frontend/agentChat";
import { agent, CLAUDE_AGENT, CODEX_AGENT } from "./fixtures/agents";

/** Claude as a plugin that carries conversations on reports it. */
const RESUMING_CLAUDE = agent({ ...CLAUDE_AGENT, capabilities: { ...CLAUDE_AGENT.capabilities, resume: true } });

const at = (minute: number) => `2026-11-29T10:${String(minute).padStart(2, "0")}:00.000Z`;

function meta(id: string, minute: number, status: ChatStatus = "idle", more: Partial<ChatSessionMeta> = {}): ChatSessionMeta {
  return {
    id,
    name: `Task ${id}`,
    agent: "claude",
    cwd: "/w/code",
    dataRepo: "/w/data",
    project: "/w/data",
    codeRepo: "/w/code",
    startedAt: at(minute),
    status,
    permissionMode: "auto",
    lastSeq: 2,
    ...more,
  };
}

function past(id: string, minute: number, more: Partial<PastSession> = {}): PastSession {
  return {
    id,
    name: `Task ${id}`,
    agent: "claude",
    startedAt: at(minute),
    endedAt: at(minute + 1),
    lastActiveAt: at(minute + 1),
    firstPrompt: `Please do ${id}`,
    turns: 2,
    folder: "/w/code",
    canContinue: true,
    ...more,
  };
}

/** What an earlier session's conversation reads back as. */
function conversation(m: ChatSessionMeta): ChatEvent[] {
  return [
    { kind: "user", id: `u-${m.id}`, text: `Please do ${m.id}`, seq: 1, at: m.startedAt },
    { kind: "status", status: "ended", seq: 2, at: m.startedAt },
  ] as ChatEvent[];
}

interface Server {
  calls: { method: string; url: string; body?: unknown }[];
  /** The sessions open as tabs, as GET /api/agent/chat lists them. */
  open: ChatSessionMeta[];
  /** What each open session's log holds. */
  logs: Map<string, ChatEvent[]>;
}

/**
 * A server with `open` sessions and `history` earlier ones. Opening an
 * earlier one makes it an ended session with its conversation; a message to
 * an ended session sets it to work again, as the engine does.
 */
function server(open: ChatSessionMeta[], history: PastSession[], openAs: Partial<ChatSessionMeta> = {}): Server {
  const seen: Server = { calls: [], open: [...open], logs: new Map(open.map((m) => [m.id, conversation(m)])) };
  const earlier = [...history];
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    seen.calls.push({ method, url, ...(typeof init.body === "string" ? { body: JSON.parse(init.body) } : {}) });
    if (url === "/api/agent/chat" && method === "GET") return Response.json({ sessions: seen.open });
    if (url === "/api/agent/history") return Response.json({ sessions: earlier });
    const reopen = url.match(/^\/api\/agent\/history\/([^/?]+)\/open$/);
    if (reopen) {
      const at = earlier.findIndex((s) => s.id === reopen[1]);
      if (at < 0) return Response.json({ error: "No earlier session by that id in this folder" }, { status: 404 });
      const [row] = earlier.splice(at, 1);
      // It started before anything open now: its tab stands first.
      const m = meta(row!.id, 0, "ended", { name: row!.name, agent: row!.agent, agentSessionId: "conv-1", ...openAs });
      seen.open.push(m);
      seen.logs.set(m.id, conversation(m));
      return Response.json(m);
    }
    if (/^\/api\/agent\/chat\/[^/?]+\/events/.test(url)) return new Response(new ReadableStream());
    const message = url.match(/^\/api\/agent\/chat\/([^/?]+)\/message$/);
    if (message) {
      const m = seen.open.find((s) => s.id === message[1])!;
      const log = seen.logs.get(m.id)!;
      const seq = log.at(-1)!.seq;
      const text = (JSON.parse(String(init.body)) as { text: string }).text;
      log.push(
        { kind: "status", status: "starting", seq: seq + 1, at: at(30) },
        { kind: "user", id: "u-next", text, seq: seq + 2, at: at(30) },
        { kind: "status", status: "running", seq: seq + 3, at: at(30) },
      );
      m.status = "running";
      m.lastSeq = seq + 3;
      delete m.endedAt;
      return Response.json(log.at(-2));
    }
    const one = url.match(/^\/api\/agent\/chat\/([^/?]+)$/);
    if (one) {
      const at = seen.open.findIndex((m) => m.id === one[1]);
      if (at < 0) return Response.json({ error: "coding agent session not found" }, { status: 404 });
      if (method === "DELETE") {
        seen.open.splice(at, 1);
        return Response.json({ ok: true });
      }
      return Response.json({ meta: seen.open[at], commands: [], events: seen.logs.get(one[1]!) });
    }
    if (url.startsWith("/api/agent/folder?")) return Response.json({ canWorktree: false, reason: "Not a git repository" });
    return Response.json({ choices: null });
  }) as unknown as typeof fetch;
  return seen;
}

function mount(el: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(el));
  return {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

const settle = () => act(() => Bun.sleep(5));

async function boot(open: ChatSessionMeta[], history: PastSession[], opts: { demo?: boolean; openAs?: Partial<ChatSessionMeta> } = {}) {
  const seen = server(open, history, opts.openAs);
  agentChat.setAgents([RESUMING_CLAUDE, CODEX_AGENT]);
  const mounted = mount(
    <AgentPane compact={false} demo={opts.demo === true} codeRepo="/w/code" dataRepo="/w/data" homeDir="/w" onClose={() => {}} />,
  );
  await act(() => agentChat.restore());
  await settle();
  return { ...mounted, seen };
}

const historyButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[aria-label="Earlier sessions"]');
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Earlier sessions"]');
const rows = () => [...(dialog()?.querySelectorAll<HTMLButtonElement>("button.history-row") ?? [])];
const rowNames = () => rows().map((r) => r.querySelector(".history-row-name")!.textContent);
const box = (host: HTMLElement) => host.querySelector<HTMLTextAreaElement>("textarea")!;
const tabNames = (host: HTMLElement) =>
  [...host.querySelectorAll('[role="tab"] .agent-tab-name')].map((t) => t.textContent);

/** Type into a field the way React hears it under happy-dom. */
function type(el: HTMLTextAreaElement | HTMLInputElement, text: string) {
  act(() => {
    el.focus();
    const proto = el instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, text);
    el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    el.dispatchEvent(new window.KeyboardEvent("keyup", { bubbles: true }) as unknown as Event);
  });
}

async function openHistory(host: HTMLElement) {
  act(() => historyButton(host)!.click());
  await settle();
}

test("the header's Earlier sessions button lists the folder's closed sessions, with or without a tab open", async () => {
  const { host, seen, unmount } = await boot([], [past("b", 20), past("a", 5, { branch: "specdriven/fix-a", canContinue: false, turns: 1, agent: "codex" })]);
  // No tab is open: the header says what the pane is, and still offers the list.
  expect(host.querySelector(".agent-session-name")!.textContent).toBe("Coding agent");
  expect(historyButton(host)!.getAttribute("aria-disabled")).toBe("false");
  expect(dialog()).toBeNull();
  // Nothing is asked for until it is opened.
  expect(seen.calls.some((c) => c.url === "/api/agent/history")).toBe(false);

  await openHistory(host);
  expect(dialog()).not.toBeNull();
  expect(rowNames()).toEqual(["Task b", "Task a"]);
  const [first, second] = rows();
  expect(first!.querySelector(".history-row-prompt")!.textContent).toBe("Please do b");
  expect(first!.querySelector(".history-row-facts")!.textContent).toBe("~/code · 2 messages");
  expect(first!.querySelector("[data-agent-icon]")!.getAttribute("data-agent-icon")).toBe("claude");
  // One whose agent cannot carry it on says so, and names its worktree's branch.
  expect(second!.querySelector(".history-row-facts")!.textContent).toBe("~/code · worktree on specdriven/fix-a · 1 message · read-only");
  expect(second!.querySelector("[data-agent-icon]")!.getAttribute("data-agent-icon")).toBe("codex");

  // The filter narrows the rows, and says when nothing is left.
  type(dialog()!.querySelector("input")!, "fix-a");
  expect(rowNames()).toEqual(["Task a"]);
  type(dialog()!.querySelector("input")!, "nothing like it");
  expect(rows()).toEqual([]);
  expect(dialog()!.textContent).toContain("No session matches “nothing like it”.");

  // Escape closes it.
  act(() => {
    dialog()!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
  });
  expect(dialog()).toBeNull();
  unmount();
});

test("a session named after its first message says it once", async () => {
  const { host, unmount } = await boot([], [past("a", 5, { name: "Fix the login bug", firstPrompt: "Fix the login bug" }), past("b", 1)]);
  await openHistory(host);
  expect(rowNames()).toEqual(["Fix the login bug", "Task b"]);
  expect(rows()[0]!.querySelector(".history-row-prompt")).toBeNull();
  expect(rows()[1]!.querySelector(".history-row-prompt")!.textContent).toBe("Please do b");
  unmount();
});

test("with no earlier session the dialog says so", async () => {
  const { host, unmount } = await boot([], []);
  await openHistory(host);
  expect(rows()).toEqual([]);
  expect(dialog()!.textContent).toContain("No earlier sessions in this folder yet. A session is listed here once its tab is closed.");
  unmount();
});

test("picking an earlier session opens it as a tab with its conversation, and closes the dialog", async () => {
  const { host, seen, unmount } = await boot([meta("x", 1)], [past("b", 20)]);
  expect(tabNames(host)).toEqual(["Task x"]);
  await openHistory(host);
  act(() => rows()[0]!.click());
  await settle();

  expect(seen.calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/api/agent/history/b/open"]);
  expect(dialog()).toBeNull();
  // Tabs stand in the order their sessions started, an earlier one first.
  expect(tabNames(host)).toEqual(["Task b", "Task x"]);
  expect(agentChatState().activeId).toBe("b");
  expect(host.textContent).toContain("Please do b");
  expect(host.querySelector('[role="tab"][aria-selected="true"] .agent-dot')!.getAttribute("data-status")).toBe("ended");
  // Open as a tab, it is no earlier session any more.
  await openHistory(host);
  expect(rows()).toEqual([]);
  unmount();
});

test("five open tabs leave no room for an earlier session, and the button says so and opens nothing", async () => {
  const { host, seen, unmount } = await boot([1, 2, 3, 4, 5].map((n) => meta(`s${n}`, n)), [past("b", 20)]);
  expect(historyButton(host)!.getAttribute("aria-disabled")).toBe("true");
  await openHistory(host);
  expect(dialog()).toBeNull();
  expect(seen.calls.some((c) => c.url === "/api/agent/history")).toBe(false);
  unmount();
});

test("the demo offers no earlier sessions", async () => {
  const { host, unmount } = await boot([], [past("b", 20)], { demo: true });
  expect(historyButton(host)).toBeNull();
  unmount();
});

test("an ended session whose agent resumes takes a message that carries it on, and is followed again", async () => {
  const { host, seen, unmount } = await boot([], [past("b", 20)]);
  await openHistory(host);
  act(() => rows()[0]!.click());
  await settle();

  const input = box(host);
  expect(input.disabled).toBe(false);
  expect(input.placeholder).toBe("Message Claude to continue this session");
  expect(host.textContent).toContain("This session has ended — your next message continues it with Claude");

  type(input, "And the logout?");
  act(() => {
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }) as unknown as Event);
  });
  await settle();
  const sent = seen.calls.find((c) => c.url === "/api/agent/chat/b/message");
  expect(sent).toMatchObject({ method: "POST", body: { text: "And the logout?" } });
  // What the message set off is fetched, and the session's stream is read again.
  const after = seen.calls.slice(seen.calls.indexOf(sent!) + 1).map((c) => c.url);
  expect(after).toContain("/api/agent/chat/b");
  expect(after.some((u) => u.startsWith("/api/agent/chat/b/events?after=5"))).toBe(true);
  expect(agentChatState().sessions.b!.meta.status).toBe("running");
  expect(agentChatState().sessions.b!.meta.endedAt).toBeUndefined();
  expect(host.textContent).toContain("And the logout?");
  expect(box(host).placeholder).toBe("Message Claude, or type / for a command");
  unmount();
});

test("an ended session whose agent cannot resume, or never named its conversation, stays read-only", async () => {
  const codex = await boot([], [past("b", 20, { agent: "codex", canContinue: false })]);
  await openHistory(codex.host);
  act(() => rows()[0]!.click());
  await settle();
  expect(box(codex.host).disabled).toBe(true);
  expect(box(codex.host).placeholder).toBe("Session ended");
  expect(codex.host.textContent).toContain("This session has ended — start a new one with +");
  codex.unmount();
  for (const m of [...agentChatState().list]) await agentChat.end(m.id).catch(() => undefined);

  const unnamed = await boot([], [past("c", 20)], { openAs: { agentSessionId: undefined } });
  await openHistory(unnamed.host);
  act(() => rows()[0]!.click());
  await settle();
  expect(box(unnamed.host).disabled).toBe(true);
  unnamed.unmount();

  const agents = [RESUMING_CLAUDE, CODEX_AGENT];
  expect(canContinue({ status: "ended", agent: "claude", agentSessionId: "c" }, agents)).toBe(true);
  expect(canContinue({ status: "error", agent: "claude", agentSessionId: "c" }, agents)).toBe(true);
  expect(canContinue({ status: "idle", agent: "claude", agentSessionId: "c" }, agents)).toBe(false);
  expect(canContinue({ status: "ended", agent: "claude" }, agents)).toBe(false);
  expect(canContinue({ status: "ended", agent: "codex", agentSessionId: "c" }, agents)).toBe(false);
  expect(canContinue({ status: "ended", agent: "claude", agentSessionId: "c" }, [CLAUDE_AGENT])).toBe(false);
});

test("the filter takes every word, in the name, the first message, the folder or the branch", () => {
  const list = [
    past("a", 1, { name: "Login bug", firstPrompt: "Fix the login form", folder: "/w/app" }),
    past("b", 2, { name: "Session 2026-11-29", firstPrompt: "Speed up the report", folder: "/w/reports", branch: "specdriven/speed-up" }),
    past("c", 3, { name: "Notes", firstPrompt: undefined, folder: "/w/app" }),
  ];
  const ids = (filter: string) => filterPastSessions(list, filter).map((s) => s.id);
  expect(ids("")).toEqual(["a", "b", "c"]);
  expect(ids("  ")).toEqual(["a", "b", "c"]);
  expect(ids("LOGIN")).toEqual(["a"]);
  expect(ids("app")).toEqual(["a", "c"]);
  expect(ids("app form")).toEqual(["a"]);
  expect(ids("speed-up")).toEqual(["b"]);
  expect(ids("report fix")).toEqual([]);
});

test("a row says when the session was last active, how long ago within the day and the date before", () => {
  const now = new Date("2026-11-29T12:00:00.000Z");
  expect(lastActiveText("2026-11-29T11:59:40.000Z", now)).toBe("just now");
  expect(lastActiveText("2026-11-29T11:48:00.000Z", now)).toBe("12m ago");
  expect(lastActiveText("2026-11-29T09:00:00.000Z", now)).toBe("3h ago");
  expect(lastActiveText("2026-11-27T09:00:00.000Z", now)).toBe(
    new Date("2026-11-27T09:00:00.000Z").toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
  );
  expect(lastActiveText("not a date", now)).toBe("");
});

test("a row's facts name the folder, the worktree's branch, the messages and what cannot be carried on", () => {
  expect(pastSessionFacts(past("a", 1), "/w")).toBe("~/code · 2 messages");
  expect(pastSessionFacts(past("a", 1, { turns: 1, branch: "specdriven/x", canContinue: false }), null)).toBe(
    "/w/code · worktree on specdriven/x · 1 message · read-only",
  );
});
