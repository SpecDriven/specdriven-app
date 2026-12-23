// Settings → Tasks (specs/app/tasks.feature.md "Add task to Google
// Calendar"): the Google Calendar switch, opt-in. Off, the chip goes and
// nothing else changes — the estimates already on tasks stay in their files.

import { toast } from "../../../sdk/client";
import { calendarSwitch, useCalendarSwitch } from "./calendarSwitch";

export function TasksSettings() {
  const on = useCalendarSwitch();
  const toggle = async (next: boolean) => {
    const refusal = await calendarSwitch.save(next);
    if (refusal) toast.error(refusal);
  };
  return (
    <label className="settings-row">
      <span className="settings-row-label">
        Google Calendar
        <span className="settings-row-hint">
          {on
            ? "An Add to calendar button on every task: an estimate of the time it takes, proposed by the model set in Settings → AI, and a prefilled Google Calendar event. Nothing is sent to Google until you confirm the event there."
            : "Tasks have no calendar button."}
        </span>
      </span>
      <span className="switch">
        <input
          type="checkbox"
          role="switch"
          aria-label="Google Calendar"
          checked={on}
          onChange={(e) => void toggle(e.target.checked)}
        />
        <span className="switch-track" aria-hidden="true" />
      </span>
    </label>
  );
}
