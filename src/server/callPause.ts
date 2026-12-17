// The pause between a plugin's calls to a site that counts them — a
// Confluence wiki a folder's pages are published to, a Jira site issues are
// read from: a site's rate limit counts every call, and a run of them sent
// as fast as the site answers runs into it. What a pause may be and how long
// a call waits, shared by the plugins through `@specdriven/host` and
// `@specdriven/client`; its length is each plugin's own setting, in seconds.
// Pure, so a Settings field reads the same numbers the server does.

/** The longest pause a setting takes. */
export const MAX_PAUSE_SECONDS = 60;

/** Whether a value is a pause: a number of seconds from 0 (no pause) to the maximum. */
export function isPauseSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_PAUSE_SECONDS;
}

/**
 * What a Settings field saves for what was typed: the number, held to the
 * range a pause may be and to the millisecond, or `current` for a field left
 * empty or holding no number.
 */
export function pauseSecondsFromDraft(draft: string, current: number): number {
  const n = draft.trim() === "" ? Number.NaN : Number(draft);
  if (!Number.isFinite(n) || n < 0) return current;
  return Math.round(Math.min(n, MAX_PAUSE_SECONDS) * 1000) / 1000;
}

/**
 * How long (ms) a call waits before it is sent, given when the last call to
 * the site ended: what is left of the pause, nothing for a site's first call
 * or once the pause has passed on its own — and never more than the pause,
 * whatever the clock says.
 */
export function pauseBefore(lastEndedAt: number | undefined, now: number, pauseMs: number): number {
  if (lastEndedAt === undefined || pauseMs <= 0) return 0;
  return Math.min(pauseMs, Math.max(0, lastEndedAt + pauseMs - now));
}
