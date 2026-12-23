// The tasks' host half (specs/app/tasks.feature.md): the markdown pages in
// the data repo's `tasks` folder — listed with their projects, created,
// ordered, read, saved, renamed and deleted — and the folder kept in step
// with the repo on every sync tick, all from what the app shares among its
// page folders. What only a task has is here: an estimate of the time it
// takes, for Google Calendar, and the switch that offers it. Only the SDK is
// imported, as a plugin from the marketplace would.

import {
  HOSTED_REFUSAL,
  isDemoMode,
  isHostedMode,
  json,
  pageFolderHost,
  pageFolderNamed,
  parseFolderPage,
  readFolderPage,
  requestBody,
  type Context,
  type HostConfig,
  type PageRouteHandler,
  type Plugin,
  type PluginSettings,
} from "../../sdk/host";
import { CALENDAR_KEY, PLUGIN_ID, SETTINGS_ROUTE } from "./ids";
import { EstimateError, estimateMinutes } from "./server/estimate";

/** What the demo proposes: its scripted agent has no number to give. */
const DEMO_ESTIMATE_MINUTES = 30;

/**
 * The Google Calendar switch, off unless turned on. The app kept it before
 * the tasks were a plugin, and it is taken over here as it is first read —
 * not at mount, when the app may be saving its settings too. Off is stored as
 * false: with no entry the old switch would be taken over again.
 */
async function calendarOn(settings: PluginSettings): Promise<boolean> {
  await settings.adopt([CALENDAR_KEY]);
  return (await settings.read())[CALENDAR_KEY] === true;
}

/**
 * Add a task to Google Calendar: one short turn of a model proposes how long
 * the task takes (./server/estimate.ts); the person confirms it in the
 * browser, which writes the estimate on the page and opens the prefilled
 * event itself. Closed while the switch is off.
 */
const estimateTask =
  (settings: PluginSettings): PageRouteHandler =>
  async (dir, _req, params) => {
    if (!(await calendarOn(settings))) return json({ error: "Google Calendar is switched off in Settings" }, 404);
    const page = await readFolderPage(dir, pageFolderNamed(PLUGIN_ID)!, params.file ?? "");
    if (page === null) return json({ error: "Task not found" }, 404);
    if (isDemoMode()) return json({ minutes: DEMO_ESTIMATE_MINUTES });
    // The estimate is a one-turn local run; a hosted worker runs none.
    if (isHostedMode()) return json({ error: HOSTED_REFUSAL }, 403);
    try {
      return json({ minutes: await estimateMinutes(parseFolderPage(page.content), dir) });
    } catch (e) {
      return json({ error: (e as Error).message }, e instanceof EstimateError ? e.status : 502);
    }
  };

const tasks: Plugin<Context, HostConfig> = {
  name: PLUGIN_ID,
  inject: ["routes", "data", "sync"],
  apply(ctx, { settings }) {
    return pageFolderHost(PLUGIN_ID, {
      routes(add) {
        add("GET", SETTINGS_ROUTE, async () => json({ [CALENDAR_KEY]: await calendarOn(settings) }));
        add("PUT", SETTINGS_ROUTE, async (_dir, req) => {
          const on = ((await requestBody(req)) as Record<string, unknown> | null)?.[CALENDAR_KEY];
          if (typeof on !== "boolean") return json({ error: `${CALENDAR_KEY} must be a boolean` }, 400);
          await settings.write({ [CALENDAR_KEY]: on });
          return json({ [CALENDAR_KEY]: on });
        });
        add("POST", "/api/tasks/:file/estimate", estimateTask(settings));
      },
    }).apply(ctx, undefined);
  },
};

export default tasks;
