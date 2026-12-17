import { useEffect, useState } from "react";
import { MAX_PAUSE_SECONDS, pauseSecondsFromDraft } from "../../../sdk/client";
import { DEFAULT_PAUSE_SECONDS } from "../server/pause";

/** The pause as the plugin keeps it; the default while the plugin does not say. */
export async function fetchConfluencePause(): Promise<number> {
  try {
    const res = await fetch("/api/confluence/pause");
    if (!res.ok) return DEFAULT_PAUSE_SECONDS;
    const { pauseSeconds } = (await res.json()) as { pauseSeconds?: unknown };
    return typeof pauseSeconds === "number" ? pauseSeconds : DEFAULT_PAUSE_SECONDS;
  } catch {
    return DEFAULT_PAUSE_SECONDS;
  }
}

/** Save a pause; answers what is kept, or throws what the plugin refused. */
export async function saveConfluencePause(seconds: number): Promise<number> {
  const res = await fetch("/api/confluence/pause", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pauseSeconds: seconds }),
  });
  const body = (await res.json().catch(() => ({}))) as { pauseSeconds?: number; error?: string };
  if (!res.ok || typeof body.pauseSeconds !== "number") throw new Error(body.error ?? "The pause was not saved");
  return body.pauseSeconds;
}

/**
 * Settings → Confluence, the pause row (specs/external-links/confluence-wiki
 * .feature.md "Publishing pauses between its calls to the wiki"): how long
 * publishing waits between one call to the wiki and the next. Like the other
 * number fields it saves when it is left (blur or Enter), never mid-typing,
 * and only a value that changed.
 */
export function ConfluencePause({
  seconds,
  onSave,
}: {
  seconds: number;
  onSave: (seconds: number) => void | Promise<unknown>;
}) {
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
          Publishing waits this long after each call to the wiki before the next, so a folder&apos;s worth of
          pages stays under the wiki&apos;s rate limit. 0 is no pause; the default is{" "}
          {DEFAULT_PAUSE_SECONDS}.
        </span>
      </span>
      <input
        type="number"
        aria-label="Pause between calls to Confluence, in seconds"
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
