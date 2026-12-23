// The tasks' browser half (specs/app/tasks.feature.md): the tab, its list
// and its editor, from the factory the app shares among its page folders,
// with what only a task has — the calendar chip in its header, and the
// switch for it under Settings → Tasks. Only the SDK is imported, as a
// plugin from the marketplace would.

import { CORE_SETTINGS_ORDER, pageFolderClient, type ClientConfig, type Context, type Plugin } from "../../sdk/client";
import { PLUGIN_ID } from "./ids";
import { TASKS_TAB } from "./tab";
import { CalendarChip } from "./ui/CalendarChip";
import { TasksSettings } from "./ui/TasksSettings";
import { calendarSwitch } from "./ui/calendarSwitch";
import { TASKS_CSS } from "./ui/styles";

const folder = pageFolderClient(TASKS_TAB, { chips: CalendarChip });

const tasks: Plugin<Context, ClientConfig | undefined> = {
  name: PLUGIN_ID,
  inject: ["tabs", "settings"],
  async apply(ctx, config) {
    if (typeof document !== "undefined") {
      ctx.effect(() => {
        const style = document.createElement("style");
        style.dataset.plugin = PLUGIN_ID;
        style.textContent = TASKS_CSS;
        document.head.appendChild(style);
        return () => style.remove();
      });
    }
    ctx.effect(() =>
      ctx.need("settings").add({
        id: PLUGIN_ID,
        title: "Tasks",
        // After the project settings, where the switch sat before.
        order: CORE_SETTINGS_ORDER.project + 50,
        Component: TasksSettings,
      }),
    );
    ctx.effect(() => () => calendarSwitch.reset());
    void calendarSwitch.load();
    await folder.apply(ctx, config);
  },
};

export default tasks;
