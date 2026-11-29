// The tasks (specs/app/tasks.feature.md) as a plugin: what both halves and
// both loaders know about it.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "tasks",
  api: "1",
  displayName: "Tasks",
  description: "Tasks to assign, tick off and put on the calendar",
  // Off unless turned on; `tasks` was its switch before the profile.
  defaultEnabled: false,
  legacyKey: "tasks",
  paths: ["/tasks"],
};
