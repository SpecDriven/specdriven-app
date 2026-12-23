// The plugin's id — its folder of pages, its tab, its Settings section and
// the start of its routes.

export const PLUGIN_ID = "tasks";

/** The Google Calendar switch in the plugin's settings; the app kept it under the same name before. */
export const CALENDAR_KEY = "googleCalendar";

/** `GET` and `PUT`: the switches, as `{ googleCalendar }`. Not under `/api/tasks/`, where a task's file would be. */
export const SETTINGS_ROUTE = "/api/tasks-settings";
