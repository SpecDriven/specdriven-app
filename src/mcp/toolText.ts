// What the app's MCP server's tools share, apart from the wire (the specs
// server, ./specsTools.ts): a refusal a tool answers with, and a long text
// cut to what one call hands back, saying so.

/** How much of a page's text one call hands back. */
export const PAGE_TEXT_MAX = 60_000;

/** A refusal a tool answers with (`isError`), never a crash. */
export class ToolError extends Error {}

/** The text cut to `max` characters, saying so. */
export function truncate(text: string, max = PAGE_TEXT_MAX): string {
  if (text.length <= max) return text;
  const n = (v: number) => v.toLocaleString("en-US");
  return `${text.slice(0, max)}\n\n[Truncated: ${n(max)} of ${n(text.length)} characters shown.]`;
}
