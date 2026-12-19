// Import specs (specs/jira-wiki-import.feature.md, external-links/aha-import
// .feature.md) as a plugin: what both halves and both loaders know about it.
// The plugin turns what a team already wrote into features — Jira issues and
// Confluence pages proposed as scenarios by a model, an Aha! feature read
// one-to-one — and keeps the Aha! API keys. The Jira and the Confluence
// plugins read their own sources for it (the app's `importReaders`). It has
// no tab, so it switches itself on in every folder (`autoEnable`): a folder
// from before it keeps the import it had.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "import-specs",
  api: "1",
  displayName: "Import specs",
  description:
    "Features made from what a team already wrote: Jira issues and Confluence pages proposed as scenarios by a model, and Aha! features read with their requirements",
  defaultEnabled: true,
  autoEnable: true,
};
