// The Google Calendar switch in the browser (specs/app/tasks.feature.md "Add
// task to Google Calendar"): read from the plugin's own route at mount, and
// flipped in Settings → Tasks, which every open task's chip follows.

import { useSyncExternalStore } from "react";
import { CALENDAR_KEY, SETTINGS_ROUTE } from "../ids";

let on = false;
/** Bumped by each change made here, so an answer asked for before it is dropped. */
let changes = 0;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (next === on) return;
  on = next;
  for (const l of [...listeners]) l();
}

export const calendarSwitch = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  get: (): boolean => on,
  async load(): Promise<void> {
    const at = changes;
    const res = await fetch(SETTINGS_ROUTE).catch(() => null);
    const data = res?.ok ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null;
    // No answer, or one refused (the read-only site): left as it is.
    if (data && at === changes) set(data[CALENDAR_KEY] === true);
  },
  /** Flip it; the refusal's words when it was refused — and it goes back — else null. */
  async save(next: boolean): Promise<string | null> {
    changes += 1;
    const was = on;
    set(next);
    let refusal: string | null = null;
    try {
      const res = await fetch(SETTINGS_ROUTE, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [CALENDAR_KEY]: next }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        refusal = data.error ?? "Could not save the setting";
      }
    } catch {
      refusal = "Could not save the setting — is the server running?";
    }
    if (refusal !== null) set(was);
    return refusal;
  },
  /** The plugin was switched off. */
  reset(): void {
    changes += 1;
    set(false);
  },
};

export const useCalendarSwitch = (): boolean =>
  useSyncExternalStore(calendarSwitch.subscribe, calendarSwitch.get, calendarSwitch.get);
