// The pause between a publish's calls to a Confluence wiki
// (specs/external-links/confluence-wiki.feature.md "Publishing pauses between
// its calls to the wiki"): a wiki's rate limit counts every call, and a
// folder's worth of pages sent as fast as the wiki answers runs into it. The
// length is a setting, in seconds, edited in Settings → Confluence. Pure, so
// the Settings field reads the same numbers the server does.

/** The pause when the setting is absent or unusable. */
export const DEFAULT_CONFLUENCE_PAUSE_SECONDS = 1.5;
/** The longest pause the setting takes. */
export const MAX_CONFLUENCE_PAUSE_SECONDS = 60;

const toMillisecond = (seconds: number) => Math.round(seconds * 1000) / 1000;

/** Whether a value is a pause the setting takes: a number of seconds from 0 (no pause) to the maximum. */
export function isConfluencePauseSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_CONFLUENCE_PAUSE_SECONDS;
}

/**
 * Effective pause, in seconds, for a stored value: 0 is no pause, and
 * anything absent or unusable falls back to the 1.5 second default.
 */
export function normalizeConfluencePauseSeconds(value: unknown): number {
  return isConfluencePauseSeconds(value) ? toMillisecond(value) : DEFAULT_CONFLUENCE_PAUSE_SECONDS;
}

/**
 * What the Settings field saves for what was typed: the number, held to the
 * range the setting takes, or `current` for a field left empty or holding no
 * number.
 */
export function pauseSecondsFromDraft(draft: string, current: number): number {
  const n = draft.trim() === "" ? Number.NaN : Number(draft);
  if (!Number.isFinite(n) || n < 0) return current;
  return toMillisecond(Math.min(n, MAX_CONFLUENCE_PAUSE_SECONDS));
}

/**
 * How long (ms) a call waits before it is sent, given when the last call to
 * the wiki ended: what is left of the pause, nothing for a wiki's first call
 * or once the pause has passed on its own — and never more than the pause,
 * whatever the clock says.
 */
export function pauseBefore(lastEndedAt: number | undefined, now: number, pauseMs: number): number {
  if (lastEndedAt === undefined || pauseMs <= 0) return 0;
  return Math.min(pauseMs, Math.max(0, lastEndedAt + pauseMs - now));
}
