import type { Feature } from "../server/parser";
import { parseParentPageUrl, sameBase } from "../server/confluenceUrl";
import type { PublishScope } from "../server/publishText";
import { whenText, type FailureDetails } from "./FailureDetails";

// Publishing a feature to Confluence from a plugin's dialog: the wikis this
// device holds a token for, what is wrong with a parent page's url, the
// request itself, and the notice for a page changed in Confluence since. The
// routes are the Confluence plugin's (`confluence` in the SpecDriven
// marketplace), and so are its dialogs; this much is the app's because more than one plugin
// publishes a page — qTest's "Publish to Wiki & qTest…" does, the same way —
// and both reach it through `@specdriven/client` (src/plugins/sdk/client.ts).

export type { PublishScope };

/** A wiki with a token on this device. */
export interface ConfluenceWiki {
  base: string;
  user: string;
}

export async function fetchConfluenceTokens(): Promise<ConfluenceWiki[]> {
  try {
    const res = await fetch("/api/confluence/tokens");
    if (!res.ok) return [];
    const data = (await res.json()) as { tokens?: ConfluenceWiki[] };
    return data.tokens ?? [];
  } catch {
    return [];
  }
}

/** What the publish route answers: the page, and the feature as saved. */
export interface ConfluencePublishResult {
  id: string;
  url: string;
  created: boolean;
  /** The page's version now, as recorded in the feature. */
  version: number;
  title: string;
  parentUrl: string;
  content: string;
  parsed: Feature;
  message?: string;
  warning?: string;
}

/** Why a publish stopped: the page's version in Confluence is past the one last published. */
export interface ConfluenceConflict {
  pageId: string;
  url: string;
  version: number;
  lastVersion: number;
  by?: string;
  when?: string;
}

/**
 * The notice a conflict shows in the dialog: who changed the page in
 * Confluence and when, that publishing would replace it, and the page to
 * look at first.
 */
export function ConfluenceConflictNotice({ conflict }: { conflict: ConfluenceConflict }) {
  const who = conflict.by ? ` by ${conflict.by}` : "";
  const when = conflict.when ? ` on ${whenText(conflict.when)}` : "";
  return (
    <div className="confluence-conflict" role="alert">
      <p>
        <strong>This page was changed in Confluence</strong> since it was last published from here: version{" "}
        {conflict.version}
        {who}
        {when} (the last publish wrote version {conflict.lastVersion}).
      </p>
      <p>
        Publishing will replace those changes.{" "}
        <a href={conflict.url} target="_blank" rel="noreferrer">
          Open the page
        </a>{" "}
        to see them first.
      </p>
    </div>
  );
}

export const SCOPES = [
  { value: "all", label: "All scenarios", hint: "Published, proposed and draft, each with its status" },
  { value: "published", label: "Published scenarios only" },
];

/**
 * What stands between the url typed and a publish: nothing (null), or the
 * one sentence the dialog shows under the field.
 */
export function parentUrlProblem(parentUrl: string, wikis: ConfluenceWiki[]): string | null {
  if (!parentUrl.trim()) return "Paste the url of the page to publish under.";
  const ref = parseParentPageUrl(parentUrl);
  if (!ref) return "Not a Confluence page url — open the parent page and copy its address.";
  if (!wikis.some((w) => sameBase(w.base, ref.base))) {
    return `No token for ${ref.base} — add one in Settings → Confluence.`;
  }
  return null;
}

/** How one feature's publish ended, as the dialogs show it. */
export type PublishOutcome =
  | { kind: "done"; result: ConfluencePublishResult }
  | { kind: "conflict"; conflict: ConfluenceConflict }
  | { kind: "failed"; error: string; status?: number; details?: FailureDetails };

/**
 * Publish one feature through its route: the page, a conflict to ask about
 * (the page changed in Confluence since), or the failure as one sentence
 * with what the server knows of the call. `force` is the user's answer to a
 * conflict shown before.
 */
export async function postConfluencePublish(
  file: string,
  p: { parentUrl: string; scope: PublishScope; force?: boolean },
): Promise<PublishOutcome> {
  try {
    const res = await fetch(`/api/features/${encodeURIComponent(file)}/confluence`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentUrl: p.parentUrl.trim(), scope: p.scope, ...(p.force ? { force: true } : {}) }),
    });
    const data = (await res.json()) as ConfluencePublishResult & {
      error?: string;
      conflict?: ConfluenceConflict;
      details?: FailureDetails;
    };
    if (res.status === 409 && data.conflict) return { kind: "conflict", conflict: data.conflict };
    if (!res.ok) {
      return {
        kind: "failed",
        error: data.error ?? `Confluence publish failed (HTTP ${res.status})`,
        status: res.status,
        ...(data.details ? { details: data.details } : {}),
      };
    }
    return { kind: "done", result: data };
  } catch {
    return { kind: "failed", error: "Could not publish — is the server running?" };
  }
}
