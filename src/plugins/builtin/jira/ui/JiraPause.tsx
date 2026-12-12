// "Pause between calls" in Settings → Jira
// (specs/jira-integration/jira-plugin.feature.md "The plugin pauses between
// its calls to Jira"): how long the plugin waits after each call to a Jira
// site before the next, kept in the plugin's own settings through its route.

import { useEffect, useState } from "react";
import { MAX_PAUSE_SECONDS, pauseSecondsFromDraft } from "../../../sdk/client";

/** The pause until one is saved; the server's default (server/pace.ts). */
export const DEFAULT_JIRA_PAUSE_SECONDS = 1.5;

/** The saved pause, in seconds; the default when the route does not answer. */
export async function fetchJiraPause(): Promise<number> {
  try {
    const res = await fetch("/api/jira/pause");
    const body = (await res.json()) as { pauseSeconds?: unknown };
    return res.ok && typeof body.pauseSeconds === "number" ? body.pauseSeconds : DEFAULT_JIRA_PAUSE_SECONDS;
  } catch {
    return DEFAULT_JIRA_PAUSE_SECONDS;
  }
}

/** Save a pause; answers what is kept, or throws what the plugin refused. */
export async function saveJiraPause(seconds: number): Promise<number> {
  const res = await fetch("/api/jira/pause", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pauseSeconds: seconds }),
  });
  const body = (await res.json().catch(() => ({}))) as { pauseSeconds?: number; error?: string };
  if (!res.ok || typeof body.pauseSeconds !== "number") throw new Error(body.error ?? "The pause was not saved");
  return body.pauseSeconds;
}

/**
 * The field: a number of seconds, saved on blur or Enter. What was typed is
 * held to 0…the longest pause; an empty field or one with no number keeps
 * the pause it had, and only a value that changed is saved.
 */
export function JiraPause({ seconds, onSave }: { seconds: number; onSave: (seconds: number) => void | Promise<unknown> }) {
  const [draft, setDraft] = useState(String(seconds));
  useEffect(() => setDraft(String(seconds)), [seconds]);
  const commit = () => {
    const next = pauseSecondsFromDraft(draft, seconds);
    setDraft(String(next));
    if (next !== seconds) void onSave(next);
  };
  return (
    <label className="settings-row">
      <span className="settings-row-label">
        Pause between calls (seconds)
        <span className="settings-row-hint">
          An import waits this long after each call to a Jira site before the next, so reading several issues stays
          under the site&apos;s rate limit. 0 is no pause; the default is {DEFAULT_JIRA_PAUSE_SECONDS}.
        </span>
      </span>
      <input
        type="number"
        aria-label="Pause between calls to Jira, in seconds"
        min={0}
        max={MAX_PAUSE_SECONDS}
        step={0.1}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </label>
  );
}
