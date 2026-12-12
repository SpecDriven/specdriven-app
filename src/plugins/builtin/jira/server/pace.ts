// The pause between the plugin's calls to a Jira site
// (specs/jira-integration/jira-plugin.feature.md "The plugin pauses between
// its calls to Jira"): a site's rate limit counts every call, and an import
// of several issues sent as fast as Jira answers can run into it. Every
// call the plugin makes goes through `paced`: calls to one site go one at a
// time, each waiting until the pause has passed since that site's last call
// ended. A site's first call, and calls to different sites, do not wait.
// The length is the plugin's own setting, in seconds, edited in Settings →
// Jira. The same clock times the wait Jira asks for when it says it is
// asked too often ("Jira says it is being asked too often").

import { isPauseSeconds, pauseBefore } from "../../../sdk/host";

/** The pause when the setting is absent or unusable. */
export const DEFAULT_JIRA_PAUSE_SECONDS = 1.5;
/** The plugin's setting the pause is kept under. */
export const PAUSE_KEY = "pauseSeconds";
/** The longest wait Jira may ask for that the plugin sits out before asking once more. */
export const LONGEST_WAIT_SECONDS = 60;

/** Effective pause, in seconds, for a stored value: 0 is no pause, anything unusable is the default. */
export function jiraPauseSeconds(stored: unknown): number {
  return isPauseSeconds(stored) ? stored : DEFAULT_JIRA_PAUSE_SECONDS;
}

/** The clock a call waits by; a test hands in its own. */
export interface PaceClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const wallClock: PaceClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

let clock = wallClock;
const defaultPause = async () => DEFAULT_JIRA_PAUSE_SECONDS;
let pause: () => Promise<number> = defaultPause;

/** Where the pause is read from, before each call: the plugin's settings while it is mounted. Null is the default pause. */
export function setJiraPause(read: (() => Promise<number>) | null): void {
  pause = read ?? defaultPause;
}

/** Swap the clock (tests). Null is the wall clock. */
export function setJiraClock(next: PaceClock | null): void {
  clock = next ?? wallClock;
}

export const jiraClock = (): PaceClock => clock;

/** Per site: when its last call ended, and the calls waiting their turn. */
const lastCallEnded = new Map<string, number>();
const turns = new Map<string, Promise<void>>();

/** Forget when each site was last called: the next call to any is sent at once. */
export function forgetJiraCalls(): void {
  lastCallEnded.clear();
}

/** Send one call to a site in its turn, after what is left of the pause. */
export async function paced<T>(base: string, send: () => Promise<T>): Promise<T> {
  // Two urls that differ only in case are one site.
  const site = base.toLowerCase();
  const before = turns.get(site) ?? Promise.resolve();
  let done!: () => void;
  const sent = new Promise<void>((resolve) => (done = resolve));
  // The next call's turn comes once every call before it has ended.
  const mine = before.then(() => sent);
  turns.set(site, mine);
  await before;
  try {
    const pauseMs = (await pause().catch(() => DEFAULT_JIRA_PAUSE_SECONDS)) * 1000;
    const wait = pauseBefore(lastCallEnded.get(site), clock.now(), pauseMs);
    if (wait > 0) await clock.sleep(wait);
    return await send();
  } finally {
    lastCallEnded.set(site, clock.now());
    if (turns.get(site) === mine) turns.delete(site);
    done();
  }
}

/**
 * How long Jira asks to be left alone, in whole seconds, from a
 * `Retry-After` header: a number of seconds, or a date. Null when the
 * header is absent or says neither.
 */
export function retryAfterSeconds(header: string | null, now: number): number | null {
  const value = header?.trim();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) return Math.ceil(Number(value));
  // An HTTP date starts with the day's name; Date.parse alone takes far more than that.
  const at = /^[A-Za-z]{3,}/.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1000));
}

/** A wait as the sentence says it: seconds up to a minute and a half, whole minutes after; "a minute" when Jira did not say. */
export function waitInWords(seconds: number | null): string {
  if (seconds === null) return "a minute";
  if (seconds <= 1) return "a second";
  if (seconds <= 90) return `${seconds} seconds`;
  return `${Math.ceil(seconds / 60)} minutes`;
}
