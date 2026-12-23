// Add a task to Google Calendar (specs/app/tasks.feature.md "Add task to
// Google Calendar"): the presets the form offers and the prefilled Google
// Calendar event an estimate becomes. Pure over strings and dates; how an
// estimate is written on a task is the app's (`parseEstimate`).

/** The picker's choices when nothing proposes an estimate: 15m … 8h. */
export const ESTIMATE_PRESETS: readonly number[] = [15, 30, 60, 120, 240, 480];

/**
 * The default start for the event: the next quarter hour from now, seconds
 * dropped — a moment already on the quarter is kept. Chosen on the client,
 * whose clock and zone are the person's; the server may run elsewhere.
 */
export function nextQuarterHour(now: Date): Date {
  const next = new Date(now.getTime());
  next.setSeconds(0, 0);
  const over = next.getMinutes() % 15;
  if (over !== 0 || now.getSeconds() !== 0) {
    next.setMinutes(next.getMinutes() - over + 15);
  }
  return next;
}

/** A moment as Google's `dates` parameter spells it, in UTC: `20260916T141500Z`. */
function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/** The `dates` parameter: start and end, UTC, a `/` between. */
export function calendarDates(start: Date, minutes: number): string {
  const end = new Date(start.getTime() + minutes * 60_000);
  return `${utcStamp(start)}/${utcStamp(end)}`;
}

export interface CalendarEvent {
  title: string;
  start: Date;
  /** How long the event runs — the task's estimate. */
  minutes: number;
  /** The event's description; a link in it is what Google shows as one. */
  details: string;
}

/**
 * The link that opens Google Calendar on a prefilled event — Google's
 * `render?action=TEMPLATE` form. Both times carry `Z`, so no `ctz` is
 * sent: with one, Google labels the event "GMT+00:00" instead of converting
 * it. Nothing is written to the person's calendar until they save the
 * event there.
 */
export function googleCalendarUrl(event: CalendarEvent): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: calendarDates(event.start, event.minutes),
    details: event.details,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** A moment as an `<input type="datetime-local">` holds it: local `yyyy-mm-ddThh:mm`. */
export function localInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** The moment a `datetime-local` value names, in the local zone, or null. */
export function fromLocalInput(value: string): Date | null {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const date = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    0,
    0,
  );
  return Number.isNaN(date.getTime()) ? null : date;
}
