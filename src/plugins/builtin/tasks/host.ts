// The tasks' host half (specs/app/tasks.feature.md): the markdown pages in
// the data repo's `tasks` folder — listed with their projects, created,
// ordered, read, saved, renamed and deleted — what makes a task a task (its
// estimate, for Google Calendar), and the folder kept in step with the repo
// on every sync tick. The route groups are the special folders' shared ones
// (src/plugins/builtin/shared/page-folder/host.ts).

import type { Context, Plugin } from "../../kernel";
import { json } from "../../../server/http";
import { TASKS, readPage } from "../../../server/pages";
import { EstimateError, estimateMinutes } from "../../../server/estimate";
import { parsePage } from "../../../server/parser";
import { normalizeGoogleCalendar, readState } from "../../../server/state";
import { getAppRoot } from "../../../server/paths";
import { isDemoMode } from "../../../server/demoMode";
import { HOSTED_REFUSAL, isHostedMode } from "../../../server/hostedMode";
import {
  addListAndCreate,
  addOrderRoutes,
  addPageRoutes,
  addProjectRoutes,
  apiBase,
  keepFolderInStep,
  pageRoutes,
  type DirHandler,
} from "../shared/page-folder/host";

/**
 * Add a task to Google Calendar (specs/app/tasks.feature.md): one short turn
 * of the developer's `claude` CLI proposes how long the task takes
 * (src/server/estimate.ts); the person confirms it in the client, which
 * writes the estimate on the page and opens the prefilled event itself.
 * Closed while the Google Calendar switch is off. In demo mode the seam holds
 * the scripted agent, which has no number to give, so the route proposes one
 * of its own.
 */
const DEMO_ESTIMATE_MINUTES = 30;

const estimateTask: DirHandler = async (dir, _req, params) => {
  if (!normalizeGoogleCalendar((await readState(getAppRoot())).googleCalendar)) {
    return json({ error: "Google Calendar is switched off in Settings" }, 404);
  }
  const page = await readPage(dir, TASKS, params.file ?? "");
  if (page === null) return json({ error: "Task not found" }, 404);
  if (isDemoMode()) return json({ minutes: DEMO_ESTIMATE_MINUTES });
  // The estimate is a one-turn local Claude run; a hosted worker runs none.
  if (isHostedMode()) return json({ error: HOSTED_REFUSAL }, 403);
  try {
    return json({ minutes: await estimateMinutes(parsePage(page.content), dir) });
  } catch (e) {
    if (e instanceof EstimateError) return json({ error: e.message }, e.status);
    return json({ error: (e as Error).message }, 502);
  }
};

const tasks: Plugin<Context> = {
  name: TASKS.folder,
  inject: ["routes", "data", "sync"],
  apply(ctx) {
    const add = pageRoutes(ctx);
    addListAndCreate(add, TASKS);
    addOrderRoutes(add, TASKS);
    addProjectRoutes(add, TASKS);
    add("POST", `${apiBase(TASKS)}/:file/estimate`, estimateTask);
    addPageRoutes(add, TASKS);
    keepFolderInStep(ctx, TASKS);
  },
};

export default tasks;
