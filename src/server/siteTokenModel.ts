// Tokens kept per site — a Confluence wiki, an Aha! site, a qTest site — as
// data: what a record is, how a stored list is read back, where its file
// lives, and the core's one kind (a plugin brings its own: Confluence's, in
// src/plugins/builtin/confluence/server/tokens.ts, and qTest's, in the
// `qtest` marketplace plugin). No I/O beyond naming a path.
//
// The stores are the SiteTokens service (src/server/persistence/
// Credentials.ts); ahaTokens.ts is its Promise form for Aha!.

import { homedir } from "node:os";
import { join } from "node:path";
import { sameAhaBase } from "./ahaUrl";
import { STATE_DIR } from "./settingsModel";

/** A site, the token for it, and who the token signs in as. */
export interface SiteTokenRecord {
  /** The site's base url, normalized by its kind's url module. */
  base: string;
  token: string;
  /** Who, or what, the token reached when it was saved, for Settings to show. */
  user: string;
}

/** How one kind's records are kept, as the app is handed it (Electron safeStorage, a test's file). */
export interface SiteTokenBackend {
  load(): Promise<SiteTokenRecord[]>;
  save(records: SiteTokenRecord[]): Promise<void>;
  clear(): Promise<void>;
}

/** One kind of site: what its store is called, its file, and when two base urls are one site. */
export interface SiteTokenKind {
  readonly name: string;
  /** The file under the app's home the records are kept in by default. */
  readonly file: string;
  readonly same: (a: string, b: string) => boolean;
}

export const AHA_TOKENS: SiteTokenKind = { name: "aha", file: "aha-tokens.json", same: sameAhaBase };

/** A kind's default file as the process sees it now: under $SPECDRIVEN_HOME, else ~/.specdriven. */
export function siteTokenPath(kind: SiteTokenKind): string {
  return join(process.env.SPECDRIVEN_HOME || join(homedir(), STATE_DIR), kind.file);
}

/** The stored records, dropping any that are not one; null when the text is not a list at all. */
export function parseSiteRecords(raw: string): SiteTokenRecord[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.flatMap((r: Partial<SiteTokenRecord> | null) =>
      r && typeof r.base === "string" && r.base && typeof r.token === "string" && r.token
        ? [{ base: r.base, token: r.token, user: typeof r.user === "string" ? r.user : "" }]
        : [],
    );
  } catch {
    return null; // a corrupt file means no tokens, never a crash
  }
}
