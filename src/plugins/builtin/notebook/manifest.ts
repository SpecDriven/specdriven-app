// The engineering notebook (specs/app/engineering-notebook.feature.md) as a
// plugin: what both halves and both loaders know about it.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "notebook",
  api: "1",
  displayName: "Engineering notebook",
  description: "A shared, dated log of observations and decisions",
  // The one module that starts on: a profile that never named it has it.
  defaultEnabled: true,
  legacyKey: "notebook",
  paths: ["/notebook"],
};
