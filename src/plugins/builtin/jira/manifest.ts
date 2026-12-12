// Jira (specs/jira-integration/jira-plugin.feature.md) as a plugin: what
// both halves and both loaders know about it. The plugin keeps the Jira
// tokens — the form under Settings → Jira and its routes — and reads Jira
// issues for the app's Import from Jira/Wiki, which stays in the core with
// the ticket links (`[Jira:ABC-1](url)`) and what makes a url an issue's.
// "Import issues from Jira" (`jiraEnabled`), the switch Settings → Jira had,
// is the plugin's switch: a settings file with it on has the plugin on.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "jira",
  api: "1",
  displayName: "Jira",
  description: "Jira issues read into a new feature from a folder's ⋯ menu, with a Jira token per site in Settings",
  defaultEnabled: false,
  legacyKey: "jiraEnabled",
};
