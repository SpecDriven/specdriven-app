// Confluence (specs/external-links/confluence-wiki.feature.md) as a plugin:
// what both halves and both loaders know about it. The plugin publishes
// features as pages of a wiki, or as files to copy in by hand, keeps the
// Confluence tokens and the page's template, and reads wiki pages for the
// app's Import from Jira/Wiki. The link a published feature carries
// (`[Confluence:99999](url)`), its chip and what makes a url a page's stay in
// the core. "Publish pages to Confluence" (`confluenceEnabled`), the switch
// Settings → Confluence had, is the plugin's switch: a settings file with it
// on has the plugin on.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "confluence",
  api: "1",
  displayName: "Confluence",
  description:
    "Features published as pages of a Confluence wiki, or as files to copy into it, and wiki pages read into a new feature, with a token per wiki in Settings",
  defaultEnabled: false,
  legacyKey: "confluenceEnabled",
};
