// The calendar chip in a task's header (specs/app/tasks.feature.md "Add task
// to Google Calendar"): the task's estimate, or the invitation to make one
// and put the task on the calendar. Only with the Google Calendar switch on.

import { useEffect, useRef, useState } from "react";
import { CalendarPlus } from "lucide-react";
import {
  Popover,
  formatEstimate,
  parseEstimate,
  parseFolderPage,
  serializeFolderPage,
  shareUrl,
  toast,
  type PageChipProps,
} from "../../../sdk/client";
import { AddToCalendarForm, type EstimateProposal } from "./AddToCalendarForm";
import { fromLocalInput, googleCalendarUrl, localInputValue, nextQuarterHour } from "./calendar";
import { useCalendarSwitch } from "./calendarSwitch";

/** The most of a task's text the event's description carries. */
const EXCERPT_MAX = 300;

/**
 * What the server says of a task's estimate: the minutes a model proposed,
 * `null` when nothing here proposes one (no model, the hosted app), or the
 * words of what went wrong.
 */
async function proposedEstimate(fileName: string, signal: AbortSignal): Promise<number | string | null> {
  const res = await fetch(`/api/tasks/${encodeURIComponent(fileName)}/estimate`, { method: "POST", signal });
  const data = (await res.json().catch(() => ({}))) as { minutes?: unknown; error?: string };
  if (res.ok && typeof data.minutes === "number") return data.minutes;
  if (res.status === 503 || res.status === 403) return null;
  return data.error ?? null;
}

export function CalendarChip({ page, text, link, save }: PageChipProps) {
  const on = useCalendarSwitch();
  const [open, setOpen] = useState(false);
  const [estimateText, setEstimateText] = useState("");
  const [proposal, setProposal] = useState<EstimateProposal>("manual");
  const [startLocal, setStartLocal] = useState("");
  const asking = useRef<AbortController | null>(null);

  const close = () => {
    asking.current?.abort();
    asking.current = null;
    setOpen(false);
  };
  // The switch turned off takes the open form with it.
  useEffect(() => {
    if (!on) close();
  }, [on]);
  useEffect(() => () => asking.current?.abort(), []);

  /**
   * Open the form: the estimate already on the task, else one a model
   * proposes, else an empty field with the presets; and the next quarter
   * hour as the start.
   */
  const show = () => {
    asking.current?.abort();
    setStartLocal(localInputValue(nextQuarterHour(new Date())));
    setOpen(true);
    if (page.estimate) {
      setEstimateText(formatEstimate(page.estimate));
      setProposal("stored");
      return;
    }
    setEstimateText("");
    setProposal("loading");
    const abort = new AbortController();
    asking.current = abort;
    void proposedEstimate(page.fileName, abort.signal)
      .catch((e: Error) => `Could not ask for an estimate: ${e.message}`)
      .then((answer) => {
        if (abort.signal.aborted) return;
        if (typeof answer === "number") {
          setEstimateText(formatEstimate(answer));
          setProposal("claude");
          return;
        }
        if (answer) toast.error(answer);
        setProposal("manual");
      });
  };

  /** Write the task's `**Estimate:** 1h 30m` line, so the chip and the next visit start from it. */
  const keepEstimate = async (minutes: number) => {
    if ((page.estimate ?? 0) === minutes) return;
    const next = serializeFolderPage({ ...parseFolderPage(text), estimate: minutes });
    if (await save(next, "estimate")) toast.success(`Estimated at ${formatEstimate(minutes)} — saved locally.`);
  };

  /** The link was followed: keep the estimate on the task, and close. */
  const submit = () => {
    const minutes = parseEstimate(estimateText);
    if (minutes !== null) void keepEstimate(minutes);
    close();
  };

  /** The prefilled event for the task, or null until the form makes one. */
  const eventUrl = (): string | null => {
    const minutes = parseEstimate(estimateText);
    const start = fromLocalInput(startLocal);
    if (minutes === null || start === null) return null;
    const shared = shareUrl(link);
    const body = parseFolderPage(text).body.trim();
    const excerpt = body.length > EXCERPT_MAX ? `${body.slice(0, EXCERPT_MAX)}…` : body;
    return googleCalendarUrl({
      title: page.name,
      start,
      minutes,
      details: excerpt ? `${excerpt}\n\n${shared}` : shared,
    });
  };

  if (!on) return null;
  return (
    <span className="chip-anchor calendar-anchor">
      <button
        type="button"
        className={`chip page-estimate${page.estimate ? " has-estimate" : " muted"}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : show())}
      >
        <CalendarPlus size={14} aria-hidden="true" />
        {page.estimate ? formatEstimate(page.estimate) : "Add to calendar"}
      </button>
      <Popover
        open={open}
        onClose={close}
        label="Add this task to Google Calendar"
        className="chip-popover"
        containerSelector=".calendar-anchor"
      >
        {open && (
          <AddToCalendarForm
            estimateText={estimateText}
            onEstimateChange={setEstimateText}
            startLocal={startLocal}
            onStartChange={setStartLocal}
            proposal={proposal}
            url={eventUrl()}
            onSubmit={submit}
            onCancel={close}
          />
        )}
      </Popover>
    </span>
  );
}
