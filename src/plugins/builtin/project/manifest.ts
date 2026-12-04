// The Project tab (specs/app/project-plugin.feature.md) as a plugin: what
// both halves and both loaders know about it.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "project",
  api: "1",
  displayName: "Project",
  description: "The code repository's files on their own tab, opened in the code editor",
  // Off unless turned on: a tab of its own, and no data of its own in the
  // folder to say it is wanted.
  defaultEnabled: false,
  paths: ["/project"],
};
