// A feature title or a scenario name as an agent or another tool wrote it,
// made fit for the spec's headings: one line, without what the heading
// syntax would misread. Shared by every import that writes headings — the
// import-specs plugin's (through `@specdriven/host` as `cleanSpecName`),
// OpenSpec's (./openspecImport.ts) and Extract specs (./intentDraft.ts).
// Pure.

/** A line of text, with what the spec syntax would misread taken out, cut to 200 characters. */
export function cleanName(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^#+\s*/, "")
    .replace(/^S\d+:\s*/i, "")
    .replace(/\s*@v\d+\b/gi, "")
    .replace(/\s*\[(implemented|published|proposed|draft)\]/gi, "")
    .replace(/\//g, "-")
    .trim()
    .slice(0, 200)
    .trim();
}
