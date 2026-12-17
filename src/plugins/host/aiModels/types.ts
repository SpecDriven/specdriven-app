// A model on a server of its own, as the AI service asks it
// (specs/agents/ai-service.feature.md "A model's own server is a
// connection"): one answer, optionally held to a JSON schema, and one turn
// of a conversation asked with the caller's tools — the model's words as
// they arrive, then the whole turn with the tools it asked for. Two clients
// speak it: an OpenAI-compatible server's chat completions (./openai.ts) —
// LM Studio on this machine above all — and Anthropic's Messages API
// (./anthropic.ts). They came from the Jira plugin's chat, which now asks
// the service.

import type { FailureDetails } from "../../../server/httpFailure";

/** A tool the model may ask for: its name, what it is for, and its arguments as a JSON schema. */
export interface AiTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** A tool the model asked for. */
export interface AiToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** The arguments were not a JSON object: said to the model in the tool's place. */
  bad?: string;
}

/** A conversation as its caller keeps it, whichever server reads it next. */
export type AiMessage =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      text: string;
      calls: AiToolCall[];
      /** The turn as its own server wrote it, sent back to that server unchanged. */
      raw?: { kind: string; content: unknown };
    }
  | { role: "tool"; callId: string; name: string; text: string };

export type AiTurnEvent =
  | { type: "text"; delta: string }
  | { type: "done"; message: Extract<AiMessage, { role: "assistant" }> };

export interface AiTurnRequest {
  system: string;
  messages: AiMessage[];
  tools: AiTool[];
  signal?: AbortSignal;
}

/** One answer asked of a model's server. */
export interface ModelCompleteRequest {
  system: string;
  prompt: string;
  /** A JSON schema the answer must fit. */
  schema?: Record<string, unknown>;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ModelCompleteResult {
  text: string;
  structured?: unknown;
  isError: boolean;
}

export interface ModelClient {
  /** One answer; a schema is held to as the server's own structured output where it takes one. */
  complete(request: ModelCompleteRequest): Promise<ModelCompleteResult>;
  /** One turn: the model's words as they arrive, then the whole turn. */
  turn(request: AiTurnRequest): AsyncGenerator<AiTurnEvent>;
  /** The models the server lists. */
  models(signal?: AbortSignal): Promise<string[]>;
}

/** A failed call to a model's server, as one sentence, with what the server answered when it did. */
export class AiModelError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly details?: FailureDetails,
  ) {
    super(message);
  }
}

/** A model as the clients take it: where it is, what it is called there, and the key when it has one. */
export interface ModelAccess {
  kind: "openai" | "anthropic";
  baseUrl: string;
  model: string;
  key?: string;
}

/** A tool's arguments as the model wrote them, read as a JSON object. */
export function readArguments(written: string): Pick<AiToolCall, "args" | "bad"> {
  if (!written.trim()) return { args: {} };
  try {
    const parsed = JSON.parse(written) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return { args: parsed as Record<string, unknown> };
  } catch {
    // Said to the model below.
  }
  return { args: {}, bad: "The arguments were not a JSON object." };
}

/** What a model wrote where a JSON value was asked for: the value, with a code fence around it taken off. */
export function readJson(text: string): unknown {
  const bare = text.trim().replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/, "");
  if (!bare) return undefined;
  try {
    return JSON.parse(bare) as unknown;
  } catch {
    return undefined;
  }
}

/** The line a server that takes no schema of its own is given instead. */
export const schemaInWords = (schema: Record<string, unknown>): string =>
  `Answer with one JSON value that fits this JSON schema, and nothing else — no words around it, no code fence:\n${JSON.stringify(schema)}`;

/** The caller's signal and the deadline, as one. */
export function deadline(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
