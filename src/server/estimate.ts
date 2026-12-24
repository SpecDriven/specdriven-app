// How long a task is estimated to take (specs/app/tasks.feature.md "Add task to
// Google Calendar"), as text: written on its page as one metadata line —
// `**Estimate:** 1h 30m` — which the page parser (src/server/parser.ts)
// reads and writes. Pure, so the browser reads it with the same code. What
// proposes an estimate and what makes a calendar event of one are the tasks
// plugin's, in the SpecDriven/plugins repository.

/** The longest estimate a task can carry: a week, in minutes. */
export const MAX_ESTIMATE_MINUTES = 7 * 24 * 60;

const HOURS = String.raw`(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)`;
const MINUTES = String.raw`(\d+)\s*(?:m|mins?|minutes?)`;
const ESTIMATE_RE = new RegExp(
  `^(?:${HOURS}(?:\\s*${MINUTES})?|${MINUTES}|(\\d+))$`,
  "i",
);

/**
 * The minutes an estimate stands for, or null when the text is not one.
 * Read: `30m`, `2h`, `1.5h`, `1h30m`, `1 hour 30 minutes`, and a bare
 * number of minutes, so the picker's field is forgiving. Not read, on
 * purpose: days, "half day", ranges — a hand-written `**Estimate:** two
 * days` stays in the task's body as ordinary text, the way a
 * `**Status:** Blocked` does, rather than being swallowed and lost.
 */
export function parseEstimate(text: string): number | null {
  const m = text.trim().match(ESTIMATE_RE);
  if (!m) return null;
  const [, hours, hoursMinutes, onlyMinutes, bare] = m;
  let minutes: number;
  if (hours !== undefined) {
    minutes = Math.round(Number(hours) * 60) + (hoursMinutes ? Number(hoursMinutes) : 0);
  } else if (onlyMinutes !== undefined) {
    minutes = Number(onlyMinutes);
  } else {
    minutes = Number(bare);
  }
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_ESTIMATE_MINUTES) return null;
  return minutes;
}

/** The canonical form of an estimate: `30m`, `2h`, `1h 30m`. */
export function formatEstimate(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

// The metadata line, shaped like the assignment's (src/server/parser.ts
// formatAssigned): bold label, the estimate, nothing else on the line.
const ESTIMATE_LINE_RE = /^\s{0,3}\*\*Estimate:\*\*\s*(.+?)\s*$/i;

/** The markdown line an estimate is written as. */
export function formatEstimateLine(minutes: number): string {
  return `**Estimate:** ${formatEstimate(minutes)}`;
}

/** The minutes a line of markdown estimates, or null when it is not one. */
export function parseEstimateLine(line: string): number | null {
  const m = line.match(ESTIMATE_LINE_RE);
  if (!m) return null;
  return parseEstimate(m[1]!);
}
