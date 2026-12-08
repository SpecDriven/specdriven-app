// The coding agent pane's contract types (specs/agents/agent-pane.feature.md,
// specs/agents/agent-plugins.feature.md): what the engine
// (src/server/agentChat.ts), the providers behind it (src/plugins/host/
// agents.ts) and the browser (src/frontend/agentChat.ts) all speak. Nothing
// here imports server-only code, and nothing names an agent: a provider is
// a plugin's, and the core only knows its descriptor.

/** A provider id — "claude", "codex", "pi", or whatever a plugin registers. */
export type ChatAgent = string;

/** The permission modes the pane offers, in its order; the Claude SDK knows
    one more (dontAsk). "default" is the SDK's name for asking every time. */
export type PermissionMode = "auto" | "default" | "acceptEdits" | "plan" | "bypassPermissions";
export const PERMISSION_MODES: readonly PermissionMode[] = [
  "auto",
  "default",
  "acceptEdits",
  "plan",
  "bypassPermissions",
];

export function normalizePermissionMode(value: unknown): PermissionMode | null {
  return (PERMISSION_MODES as readonly unknown[]).includes(value) ? (value as PermissionMode) : null;
}

/**
 * Where a session is in its life:
 *   starting → (ready) → idle ⇄ running ⇄ awaiting_input, and finally ended
 *   or error. `awaiting_input` means the agent asked for a permission (or a
 *   clarifying question) and waits for the pane's answer.
 */
export type ChatStatus = "starting" | "idle" | "running" | "awaiting_input" | "ended" | "error";

const FINAL: ReadonlySet<ChatStatus> = new Set(["ended", "error"]);

export function isFinalStatus(status: ChatStatus): boolean {
  return FINAL.has(status);
}

export interface SlashCommandInfo {
  name: string;
  description: string;
  argumentHint: string;
}

/** How a session is signed in and billed, when the agent says. "plan" is a
    subscription, "api" pay-per-token, "provider" a cloud or gateway
    backend, "none" nobody. */
export interface ChatAccount {
  billing: "plan" | "api" | "provider" | "none";
  /** Short chip text: "Claude Max", "API billing", "Not logged in". */
  label: string;
  /** Tooltip: who is signed in and where the credential came from. */
  detail: string;
}

/** A "remember this" rule the agent suggests with a permission request and
    the pane may send back with "Allow always"; its shape is the provider's. */
export type PermissionSuggestion = Record<string, unknown>;

/** A main branch with commits origin lacks (src/server/agentWorktree.ts):
    what a worktree session's refusal tells the pane to warn about
    (specs/agents/agent-plugins.feature.md "start session with branch that
    is ahead its origin"). */
export interface WorktreeAhead {
  /** The branch worktree sessions start from, e.g. `main`. */
  branch: string;
  /** What it is compared with, e.g. `origin/main`. */
  upstream: string;
  /** Commits on the branch that the upstream does not have. */
  ahead: number;
  /** Commits on the upstream that the branch does not have. */
  behind: number;
  /** Origin's other branches that hold the branch's tip — a pull request's
      branch not merged yet, say; empty when they are pushed nowhere. */
  heldBy: string[];
}

/** A session's own git worktree (src/server/agentWorktree.ts): a checkout
    of the picked folder's repo on a new branch, where the agent works. */
export interface ChatWorktree {
  /** The folder the pane picked; the session is shown as working there. */
  folder: string;
  /** The top of that folder's repo, which owns the worktree. */
  repo: string;
  /** The worktree's top folder. */
  path: string;
  /** Where the agent works: the picked folder's place inside the worktree. */
  cwd: string;
  /** The branch made for the session. */
  branch: string;
  /** The branch it was made from, when one was checked out. */
  base?: string;
  /** Why that branch could not be checked against origin when the worktree
      was made (origin out of reach): it started from the last fetch. */
  unchecked?: string;
  /** The branch the folder had checked out ("HEAD" when detached) before it
      was switched to `base` so the worktree could start from it. */
  switchedFrom?: string;
  /** Commits `base` had that origin lacks, when the session was started on
      them anyway (agentWorktree.ts WorktreeAhead). */
  ahead?: number;
}

// --- Context usage -------------------------------------------------------------

/** One thing a context slice is made of: an MCP tool, a memory file, a skill. */
export interface ContextItem {
  name: string;
  /** Where it comes from: the MCP server, "Project", a skill's source. */
  detail?: string;
  tokens: number;
}

/**
 * One row of an agent's context breakdown, as the session popover's meter
 * and legend show it. `used` rows fill the window; `buffer` is the reserve
 * the agent keeps for compaction; `free` is what is left; `deferred` rows
 * (tool schemas loaded on demand) are listed but not counted.
 */
export interface ContextSlice {
  /** A stable key the pane colours by, Claude Code's own where it has one:
      "system_prompt", "system_tools", "mcp_tools", "memory_files",
      "skills", "messages", "autocompact_buffer", "free_space", or whatever
      an agent adds. */
  id: string;
  /** The row's words, as the agent names it ("MCP tools"). */
  label: string;
  tokens: number;
  kind: "used" | "buffer" | "free" | "deferred";
  /** What a `used` row is made of; the popover lists them under the row. */
  items?: ContextItem[];
}

/**
 * How full a session's context window is (specs/agents/agent-pane.feature.md
 * S10): the agent's own count, refreshed after every turn. The percentage is
 * the pane's to work out — `maxTokens` is null when the agent does not say
 * how big its window is.
 */
export interface ChatContextUsage {
  /** ISO 8601: when the agent counted. */
  at: string;
  /** The model the count is for. */
  model?: string;
  /** Tokens in the window now. */
  totalTokens: number;
  /** The window's size, or null when the agent does not say. */
  maxTokens: number | null;
  /** The count at which the agent compacts the conversation on its own. */
  autoCompactAt?: number;
  /** The breakdown, for an agent that gives one. */
  slices?: ContextSlice[];
  /** "estimate": from the last response and local counts; "measured": every
      category counted by the API. */
  detail: "estimate" | "measured";
}

export type ContextDetail = "summary" | "full";

export function normalizeContextDetail(value: unknown): ContextDetail {
  return value === "full" ? "full" : "summary";
}

export interface ChatSessionMeta {
  id: string;
  name: string;
  /** Which provider drives the chat. */
  agent: ChatAgent;
  /** The folder the agent works in: the code repo, else the data repo —
      or, with a worktree, the folder's place inside it. */
  cwd: string;
  /** The session's own worktree, when it was started with one. */
  worktree?: ChatWorktree;
  dataRepo: string;
  codeRepo?: string;
  /** The folder open in the app when the session started — the
      specifications folder, or the code repository opened in its place.
      Switching to another folder closes the session
      (specs/agents/agent-pane.feature.md "Switching folders closes the
      other folder's sessions"). */
  project: string;
  /** ISO 8601. */
  startedAt: string;
  endedAt?: string;
  status: ChatStatus;
  /** The agent's own session id — Claude Code's, pi's, Codex's thread id —
      once it says it. */
  agentSessionId?: string;
  model?: string;
  /** The reasoning effort the session runs at, when its agent has one;
      absent is the agent's own default. */
  effort?: EffortLevel;
  /** The login and billing source, once a provider that has one says. */
  account?: ChatAccount;
  /** A provider with no permission gate sits on its default and refuses a
      change (see setChatPermissionMode). */
  permissionMode: PermissionMode;
  /** How full the context window is, once the agent has said. The session
      list leaves it out (listChatSessions); one session's answer has it. */
  context?: ChatContextUsage;
  /** Sequence number of the last event in the log. */
  lastSeq: number;
}

/**
 * Whether an ended session takes a message that carries it on: its agent
 * resumes conversations, and said which conversation this one is. The
 * server checks the folder too, when the message comes
 * (src/server/agentChat.ts continueSession).
 */
export function canContinueSession(
  meta: Pick<ChatSessionMeta, "status" | "agentSessionId">,
  capabilities: Pick<AgentCapabilities, "resume"> | undefined,
): boolean {
  return isFinalStatus(meta.status) && capabilities?.resume === true && Boolean(meta.agentSessionId);
}

/**
 * An earlier session as the pane's list shows it
 * (specs/agents/agent-pane.feature.md "Earlier sessions are listed and open
 * in a tab"): what its record says (src/server/agentHistory.ts). Only a
 * session whose conversation was kept is one.
 */
export interface PastSession {
  id: string;
  name: string;
  agent: ChatAgent;
  /** ISO 8601. */
  startedAt: string;
  endedAt?: string;
  /** When its last event came; the list's order, newest first. */
  lastActiveAt: string;
  /** The first message, cut short — what the session was about. */
  firstPrompt?: string;
  /** How many messages the user sent. */
  turns: number;
  model?: string;
  /** The folder it worked in: the one the pane picked, not its worktree. */
  folder: string;
  /** Its worktree's branch, when it had one. */
  branch?: string;
  /** Whether a message would carry it on (canContinueSession); else it
      opens read-only. */
  canContinue: boolean;
}

// --- Pasted images ------------------------------------------------------------

/** The image types every agent reads (the Claude API's list). */
export const IMAGE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

export function normalizeImageMediaType(value: unknown): ImageMediaType | null {
  return (IMAGE_MEDIA_TYPES as readonly unknown[]).includes(value) ? (value as ImageMediaType) : null;
}

/** The largest image a message carries, in bytes: the Claude API refuses
    one whose base64 is over 5 MB, and base64 is 4/3 of the bytes. The pane
    scales a bigger paste down before it gets here. */
export const MAX_IMAGE_BYTES = 3_750_000;

/** Images in one message at most. */
export const MAX_IMAGES_PER_MESSAGE = 10;

/**
 * Coding agent sessions open at once — a tab each in the pane
 * (specs/agents/agent-pane.feature.md "Each session has its own tab"). An
 * ended session holds its tab, and its slot, until it is closed.
 */
export const MAX_OPEN_SESSIONS = 5;

/**
 * Messages that may wait for a turn to end at once
 * (specs/agents/agent-pane.feature.md "A message sent while the agent works
 * waits for the turn").
 */
export const MAX_WAITING_MESSAGES = 10;

/** An image as the pane sends it: the bytes, base64. */
export interface ImageUpload {
  mediaType: ImageMediaType;
  data: string;
  /** The pasted file's name, when it had one. */
  name?: string;
}

/** An image as a `user` event shows it: where to fetch it, not its bytes. */
export interface ChatImage {
  id: string;
  mediaType: ImageMediaType;
  /** GET this for the bytes (src/server/api.ts). */
  url: string;
  name?: string;
}

/** An image as a provider gets it: the bytes, and the file the engine kept
    them in (an agent that reads images from disk takes the path). */
export interface AgentImage {
  mediaType: ImageMediaType;
  /** Base64, no data: prefix. */
  data: string;
  /** Absolute path of the saved copy. */
  path: string;
}

/** One block of an assistant turn the pane renders. `thinking` is what the
    agent reasoned before it answered, as far as it reports it — shown in the
    pane's Thinking and Verbose transcript views
    (specs/agents/agent-pane.feature.md "Transcript view"). */
export type AssistantBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown };

export type NoteCode = "init" | "compact" | "stderr" | "ended" | "spawn_failed" | "interrupted" | "api";

export type ChatEventBody =
  | {
      kind: "status";
      status: ChatStatus;
      agentSessionId?: string;
      model?: string;
      effort?: EffortLevel;
      account?: ChatAccount;
      permissionMode?: PermissionMode;
      tools?: string[];
      commands?: SlashCommandInfo[];
    }
  /** What the pane sent — echoed from the request, never from a replay.
      `refs` are the files that went with it, as the agent was told them. */
  | { kind: "user"; id: string; text: string; images?: ChatImage[]; refs?: string[] }
  /** What the pane sent while a turn was under way: it waits for the turn to
      end, shown at the foot of the transcript, and is sent as the `user`
      event with the same id (specs/agents/agent-pane.feature.md "A message
      sent while the agent works waits for the turn"). The log drops it once
      that `user` event, or its `unqueued`, is in. */
  | { kind: "queued"; id: string; text: string; images?: ChatImage[]; refs?: string[] }
  /** A waiting message the user took back before it was sent. */
  | { kind: "unqueued"; id: string }
  /** `parentToolUseId` on a delta: the subagent call it streams under, when
      the agent says so before the message is whole. */
  | { kind: "text_delta"; messageId: string; index: number; text: string; parentToolUseId?: string | null }
  /** Thinking as it streams; the message's `thinking` block then replaces it. */
  | { kind: "thinking_delta"; messageId: string; index: number; text: string; parentToolUseId?: string | null }
  | {
      kind: "assistant";
      messageId: string;
      turn: number;
      blocks: AssistantBlock[];
      parentToolUseId: string | null;
    }
  | {
      kind: "tool_result";
      toolUseId: string;
      content: string;
      isError: boolean;
      parentToolUseId: string | null;
    }
  | {
      kind: "permission_request";
      requestId: string;
      toolName: string;
      input: Record<string, unknown>;
      suggestions: PermissionSuggestion[];
      title?: string;
    }
  | {
      kind: "permission_resolved";
      requestId: string;
      behavior: "allow" | "deny";
      via: "user" | "interrupt" | "ended";
    }
  | {
      kind: "result";
      turn: number;
      subtype: string;
      isError: boolean;
      costUsd: number | null;
      durationMs: number;
      numTurns: number;
      text?: string;
      denials: number;
    }
  | { kind: "mode"; permissionMode: PermissionMode }
  /** The pane switched the model (null: the agent's own default). */
  | { kind: "model"; model: string | null }
  /** The pane switched the effort (null: the agent's own default). */
  | { kind: "effort"; effort: EffortLevel | null }
  /** The agent counted its context window (AgentHost.context). The log keeps
      only the newest one. */
  | { kind: "context"; context: ChatContextUsage }
  | { kind: "note"; level: "info" | "error"; code: NoteCode; text: string };

export type ChatEvent = ChatEventBody & { seq: number; at: string };

/** What a provider may put in the log itself: the agent's own output. The
    rest — status, the user's text, permission cards, mode changes — is the
    engine's (src/plugins/host/agents.ts AgentHost). */
export type AgentOutput = Exclude<
  ChatEventBody,
  {
    kind:
      | "status"
      | "user"
      | "queued"
      | "unqueued"
      | "permission_request"
      | "permission_resolved"
      | "mode"
      | "model"
      | "effort"
      | "context";
  }
>;

export interface PermissionAnswer {
  requestId: string;
  behavior: "allow" | "deny";
  /** Deny: why — the agent reads it. */
  message?: string;
  /** Allow: the input to run with (AskUserQuestion answers go here). */
  updatedInput?: Record<string, unknown>;
  /** Allow: also apply the suggested rule, so it stops asking. */
  remember?: boolean;
  /** Allow: switch the session to this mode before the call runs — the
      mode Claude carries out an approved plan in (ExitPlanMode,
      specs/agents/agent-pane.feature.md "Approving a plan picks the mode
      it is carried out in"). */
  permissionMode?: PermissionMode;
}

// --- What a provider says of itself -----------------------------------------

export interface AgentCapabilities {
  /** The modes the pane may pick; [] means no permission gate at all. */
  permissionModes: readonly PermissionMode[];
  /** The chip's tooltip when there is no gate ("Pi runs its own tools…"). */
  noPermissionsNote?: string;
  canInterrupt: boolean;
  /** Whether the mode changes while a turn runs (Codex: from the next turn). */
  canChangeModeMidSession: boolean;
  /** Whether the header shows a billing chip. */
  hasAccount: boolean;
  /** What "Allow always" means: a rule the agent keeps, this session only, or nothing to offer. */
  rememberPermissions: "rule" | "session" | "none";
  /** Whether the provider answers one no-tools turn (src/server/estimate.ts). */
  oneShot: boolean;
  /** Whether a running session switches model when the pane asks
      (AgentSession.setModel); absent is no. */
  canChangeModelMidSession?: boolean;
  /** Whether the agent takes a reasoning effort (AgentStartOptions.effort,
      AgentSession.setEffort); absent is no. */
  effort?: boolean;
  /** Whether a message may carry images (AgentSession.send's images,
      AgentStartOptions.images); absent is no. */
  images?: boolean;
  /** What the agent says of its context window (AgentHost.context):
      "breakdown" — the count by category, and a fresh one on request
      (AgentSession.contextUsage); "totals" — the count and the window's
      size alone; absent — nothing. */
  contextUsage?: "breakdown" | "totals";
  /** Whether the agent reports its thinking (`thinking` blocks,
      `thinking_delta` events); absent is no, and the pane's Thinking view
      says so. */
  thinking?: boolean;
  /** Whether a running session lists its MCP servers and takes the
      popover's actions on them (AgentSession.mcpServers and the three
      beside it); absent is no, and the popover shows no MCP servers. */
  mcpServers?: boolean;
  /** Whether the agent lists, changes, adds and deletes its MCP servers
      with no session running (AgentProvider.mcp), and where it can add
      one; absent is no, and the pane offers no "MCP servers…". */
  mcpManage?: McpManageCapability;
  /** Whether the agent carries an earlier conversation on in a new run
      (AgentStartOptions.resume, given its own id of that conversation);
      absent is no, and an ended session of its stays read-only
      (specs/agents/agent-pane.feature.md "An ended session continues with
      the next message"). */
  resume?: boolean;
}

// --- Model and effort --------------------------------------------------------

/** How hard the agent thinks, as Claude Code names the levels. */
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

export const EFFORT_LEVELS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

export const EFFORT_LABEL: Record<EffortLevel, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** An effort level, or null when the value is none. */
export function normalizeEffort(value: unknown): EffortLevel | null {
  return (EFFORT_LEVELS as readonly unknown[]).includes(value) ? (value as EffortLevel) : null;
}

/** Letters, digits and the punctuation model ids use — `opus`,
    `claude-sonnet-4-5[1m]`, `us.anthropic.claude-…:0`, an inference
    profile's arn — with no spaces. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,199}$/;

/** A model alias or id, trimmed, or null when the value is none. */
export function normalizeModel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const model = value.trim();
  return MODEL_ID.test(model) ? model : null;
}

/** One entry of an agent's model menu. */
export interface AgentModelOption {
  /** What the agent takes as a model: an alias such as `opus`, or an id. */
  value: string;
  /** The model id the value stands for now (an alias's target), so a
      session that reports the id still finds its entry. */
  resolvedModel?: string;
  displayName: string;
  description?: string;
  /** The effort levels this model takes; absent is "the agent decides"
      (every level offered), [] is none. */
  efforts?: EffortLevel[];
}

/** What the pane offers for an agent: its models, and what a new session
    starts on (null: the agent's own default). */
export interface AgentChoices {
  models: AgentModelOption[];
  model: string | null;
  effort: EffortLevel | null;
  /** The sign-in a new session would start under, for an agent with an
      account (capabilities.hasAccount): the pane header's account chip
      before any session has said which (specs/agents/agent-pane.feature.md
      S13). Absent from an agent that cannot say without a session. */
  account?: ChatAccount;
  /** What the agent's API answered when the app last tried it — on a
      folder switch, or the pane's Retry (specs/agents/agent-pane.feature.md
      S14). The core adds it; absent until a try, and for an agent with
      nothing to try (an account sign-in). */
  connection?: AgentConnection;
}

/** One try of an agent's API: whether it answered, in words, and when. */
export interface AgentConnection {
  ok: boolean;
  /** "Reachable", or why not: "Could not reach http://localhost:6655: …". */
  detail: string;
  /** The API's address, for the pane's words. */
  url?: string;
  at: string;
}

/** A change to the defaults a new session starts on; null clears one. */
export interface AgentDefaultsPatch {
  model?: string | null;
  effort?: EffortLevel | null;
}

export interface AgentDescriptor {
  id: string;
  label: string;
  description: string;
  /** The command the provider needs on PATH. */
  cli?: string;
  /** The CLI was found and the app is not hosted. */
  available: boolean;
  /** The 502 text, and the pane's empty-state copy, while !available. */
  missingMessage: string;
  /** The plugin that supplies it: "agent-claude", "core", or "demo". */
  plugin: string;
  capabilities: AgentCapabilities;
  defaultPermissionMode: PermissionMode;
  /** Lower first; Claude 10, Codex 20, Pi 30. */
  rank: number;
  /** Shown under a failed turn that looks like a sign-in problem. */
  loginHint?: { text: string; command?: string };
}

/** A marketplace plugin that would supply an agent, not installed. */
export interface AgentOffer {
  plugin: string;
  marketplace: string;
  label: string;
  description: string;
  cli: string;
  cliFound: boolean;
}

const NO_CAPABILITIES: AgentCapabilities = {
  permissionModes: [],
  canInterrupt: false,
  canChangeModeMidSession: false,
  hasAccount: false,
  rememberPermissions: "none",
  oneShot: false,
};

/** A descriptor for a record whose plugin is gone: a name, no modes, no
    Stop, and a new session refused. */
export function fallbackDescriptor(id: string): AgentDescriptor {
  const label = id ? id.charAt(0).toUpperCase() + id.slice(1) : "Agent";
  return {
    id,
    label,
    description: `No plugin provides "${id}"`,
    available: false,
    missingMessage: `No agent plugin provides "${id}" — install it from Settings → Plugins`,
    plugin: "",
    capabilities: NO_CAPABILITIES,
    defaultPermissionMode: "default",
    rank: Number.MAX_SAFE_INTEGER,
  };
}

/** Sort: rank, then id — the order the pane lists agents in. */
export const byRank = (a: AgentDescriptor, b: AgentDescriptor): number =>
  a.rank - b.rank || a.id.localeCompare(b.id);

// --- MCP servers -------------------------------------------------------------

/**
 * An MCP server the core asks a provider to start beside the agent
 * (src/server/agentMcp.ts): a command to run over stdio, with the
 * environment it needs. The provider hands it to its agent the way that
 * agent takes MCP servers; a provider that cannot ignores it.
 */
export interface AgentMcpServer {
  /** The server's name as the agent lists its tools (`mcp__<name>__<tool>`). */
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** How an MCP server of a session stands, in the pane's words. */
export type McpServerStatus = "connected" | "connecting" | "needs-auth" | "failed" | "disabled";

/**
 * One MCP server of a running session, as the session popover lists it
 * (specs/agents/agent-pane.feature.md "MCP servers"): every server the
 * agent knows of — the ones the app handed it and the ones its own settings
 * name — with what the pane may do about it.
 */
export interface ChatMcpServer {
  /** The server's name as the agent lists it; what the actions take. */
  name: string;
  status: McpServerStatus;
  /** Where it is configured, in the agent's words: "project", "user",
      "local", "claude.ai"; "SpecDriven" for one the app handed over. */
  source?: string;
  /** Why it failed. */
  error?: string;
  /** How many tools it gives, once connected. */
  tools?: number;
  /** Whether the pane may turn it on and off. */
  canToggle: boolean;
  /** Whether a sign-in can be started for it now. */
  canAuthenticate: boolean;
}

/** What the popover asks of one MCP server. */
export type McpServerAction = "enable" | "disable" | "reconnect" | "authenticate";

export const MCP_SERVER_ACTIONS: readonly McpServerAction[] = ["enable", "disable", "reconnect", "authenticate"];

/** A sign-in the agent started: the page to open in the browser, when the
    user has something to do there. */
export interface McpSignIn {
  url?: string;
}

/** What an MCP action answers: the servers as they stand now. */
export interface McpServersAnswer {
  servers: ChatMcpServer[];
  /** After "authenticate": the sign-in page to open. */
  url?: string;
}

// --- MCP servers before a session ----------------------------------------------
//
// specs/agents/agent-pane.feature.md "MCP servers before a session": the
// pane's "MCP servers…" dialog lists the servers a new session in a folder
// would get, with what each costs in context and how much it was used, and
// adds and deletes them. The agent answers it with no session running
// (AgentProvider.mcp, src/plugins/host/agents.ts).

/** Where an agent keeps a server it was told to add: for this folder
    only, for every folder of the user, or in a file the repo shares. */
export type McpScope = "local" | "user" | "project";

export const MCP_SCOPES: readonly McpScope[] = ["local", "user", "project"];

/** How a server is reached: a command over stdio, or a url. */
export type McpTransport = "stdio" | "http" | "sse";

export const MCP_TRANSPORTS: readonly McpTransport[] = ["stdio", "http", "sse"];

/** What an agent that manages its MCP servers before a session takes
    (AgentCapabilities.mcpManage): where it can add one, and of which kind. */
export interface McpManageCapability {
  scopes: readonly McpScope[];
  transports: readonly McpTransport[];
}

/** One tool of an MCP server. */
export interface McpToolInfo {
  /** The tool's own name, without the `mcp__<server>__` in front. */
  name: string;
  description?: string;
  /** What its definition takes of the context window. */
  tokens?: number;
  /** Whether a session starts with the definition in its context; false
      for one the agent loads only when it looks for it. */
  loaded?: boolean;
}

/**
 * One MCP server as the dialog shows it: what the popover's row says of
 * it, and everything else the agent knows. Never a secret: the environment
 * and the headers a server is started with are given by name only.
 */
export interface McpServerDetail extends ChatMcpServer {
  /** Where it is kept, when that is a place the agent can delete it from. */
  scope?: McpScope;
  /** "stdio", "http", "sse", or the agent's own word for another kind. */
  transport?: string;
  command?: string;
  args?: string[];
  url?: string;
  envNames?: string[];
  headerNames?: string[];
  /** What the server calls itself, and its version, once connected. */
  serverName?: string;
  version?: string;
  toolList?: McpToolInfo[];
  /** What its tools take of the context window: `loaded` from a session's
      first turn on, `deferred` only once the agent loads them. */
  context?: { loaded: number; deferred: number };
  /** Whether the dialog may delete it. */
  canDelete: boolean;
}

/** A server the dialog's form asks the agent to add. */
export interface McpServerDraft {
  name: string;
  scope: McpScope;
  transport: McpTransport;
  /** stdio: the command, its arguments and its environment. */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** http and sse: the address and the headers sent with every request. */
  url?: string;
  headers?: Record<string, string>;
}

/** The letters a server's name may have, as Claude Code takes them. */
const MCP_NAME = /^[A-Za-z0-9_-]{1,64}$/;

function stringMap(value: unknown, what: string): Record<string, string> | string {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return `${what} must be names and values`;
  const out: Record<string, string> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const name = key.trim();
    if (!name) continue;
    if (typeof v !== "string") return `${what} "${name}" must have a text value`;
    if (/[\r\n]/.test(name) || /[\r\n]/.test(v)) return `${what} "${name}" must be one line`;
    out[name] = v;
  }
  return out;
}

/**
 * A draft as a form or a request body gives it, checked: the draft, or
 * the words of what is wrong with it. `can` is what the agent takes;
 * `taken` are the names it already lists.
 */
export function checkMcpDraft(
  value: unknown,
  can: McpManageCapability,
  taken: readonly string[] = [],
): McpServerDraft | string {
  if (!value || typeof value !== "object") return "server is required";
  const raw = value as Record<string, unknown>;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return "Give the server a name";
  if (!MCP_NAME.test(name)) return "A server's name can only have letters, numbers, hyphens and underscores";
  if (taken.includes(name)) return `There is already an MCP server named "${name}"`;
  const scope = can.scopes.find((s) => s === raw.scope);
  if (!scope) return `scope must be one of ${can.scopes.join(", ")}`;
  const transport = can.transports.find((t) => t === raw.transport);
  if (!transport) return `transport must be one of ${can.transports.join(", ")}`;
  if (transport === "stdio") {
    const command = typeof raw.command === "string" ? raw.command.trim() : "";
    if (!command) return "Give the command that starts the server";
    const args = raw.args === undefined || raw.args === null ? [] : raw.args;
    if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) return "args must be a list of words";
    const env = stringMap(raw.env, "Environment variable");
    if (typeof env === "string") return env;
    return {
      name,
      scope,
      transport,
      command,
      ...(args.length ? { args: args as string[] } : {}),
      ...(Object.keys(env).length ? { env } : {}),
    };
  }
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!url) return "Give the server's url";
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return "The url must start with https:// or http://";
  }
  const headers = stringMap(raw.headers, "Header");
  if (typeof headers === "string") return headers;
  return { name, scope, transport, url, ...(Object.keys(headers).length ? { headers } : {}) };
}

/** How often one tool was called, and how often the call failed. */
export interface McpToolUsage {
  calls: number;
  errors: number;
}

/** How much one MCP server was used in the folder's sessions. */
export interface McpServerUsage extends McpToolUsage {
  /** The sessions that called it at least once. */
  sessions: number;
  /** When it was last called. */
  lastAt?: string;
  /** By tool, under the tool's own name. */
  tools: Record<string, McpToolUsage>;
}

/** What an agent says of its MCP servers with no session running. */
export interface AgentMcpList {
  servers: McpServerDetail[];
  /** The size of the context window the costs are a share of. */
  contextWindow?: number;
}

/** What the dialog shows: the agent's list, and the app's own count of
    how each server was used (src/server/mcpUsage.ts). */
export interface McpCatalog extends AgentMcpList {
  /** By server name; a server never called has no entry. */
  usage: Record<string, McpServerUsage>;
  /** When the oldest session the count covers started; absent while no
      session in the folder has been counted. */
  usageSince?: string;
  /** After "authenticate": the sign-in page to open. */
  url?: string;
}

/** A session's count of its MCP tool calls, by the tool's full name
    (`mcp__<server>__<tool>`), as its record keeps it. */
export type McpToolCounts = Record<string, McpToolUsage & { lastAt: string }>;
