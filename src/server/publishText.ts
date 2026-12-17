// What an integration that writes a feature to another tool starts from
// (Confluence's pages, qTest's test cases): which scenarios go out, and text
// made safe to put in markup. Pure, and the core's, because plugins of both
// tools share it through `@specdriven/host` (src/plugins/sdk/host.ts).

/** Which scenarios go out: every one, or only the published. */
export type PublishScope = "all" | "published";

export function isPublishScope(value: unknown): value is PublishScope {
  return value === "all" || value === "published";
}

/** Text as XML character data or an attribute value. */
export function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" }[c]};`);
}
