// The roadmap (specs/app/roadmap.feature.md) as a plugin: what both halves
// and both loaders know about it.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "roadmap",
  api: "1",
  displayName: "Roadmap",
  description: "Markdown roadmap pages on their own tab",
  // Off unless turned on; `roadmap` was its switch before the profile.
  defaultEnabled: false,
  legacyKey: "roadmap",
  paths: ["/roadmap"],
};
