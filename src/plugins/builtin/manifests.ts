// The built-in plugins' manifests, in load order — what the profile falls
// back to, what the demo enables, and what either loader lists. Kept apart
// from the halves so the server, the demo and the browser can all read it
// without pulling in a plugin's code.

import { compareVersions, type PluginManifest } from "../manifest";
import type { ServiceMap } from "../requirements";
import { manifest as ai } from "./ai/manifest";
import { manifest as notebook } from "./notebook/manifest";
import { manifest as project } from "./project/manifest";
import { manifest as selfFix } from "./self-fix/manifest";
import { manifest as specs } from "./specs/manifest";

export const builtinManifests: readonly PluginManifest[] = [
  specs,
  notebook,
  selfFix,
  project,
];

/**
 * The shared services the app provides itself, whatever a folder has
 * switched on (specs/app/plugins.feature.md "A plugin says which services
 * it needs"): the AI service, whose plugin is mounted for good.
 */
export const appServices: ServiceMap = { ...ai.provides };

/** The manifest of a built-in plugin, by id. */
export function builtinManifest(id: string): PluginManifest | undefined {
  return builtinManifests.find((m) => m.id === id);
}

/**
 * Built-ins that left the tree for the marketplace — the Event Models, now
 * the `event-model` plugin of the SpecDriven/plugins index, the three coding
 * agents (specs/agents/agent-plugins.feature.md), which the app installs by
 * itself where it finds their commands, and qTest's publishing, Jira's
 * issue reading, Confluence's publishing and page reading, the import of
 * specs, test management, the roadmap, the tasks and the GitHub issues,
 * which the app installs by itself where they were on (`autoInstall`), and
 * Excalidraw, which it installs for everyone. Kept for the
 * profile alone: a settings file from before plugins with the old switch on
 * (`models: true`, `qtestLinks: true`, `jiraEnabled: true`,
 * `confluenceEnabled: true`, `testing: true`,
 * `roadmap: true`, `tasks: true`, `issues: true`) still lists the plugin, a folder's list from
 * when the agents, Jira or Confluence were built in still names them, and
 * Settings → Plugins names each and offers to install it rather than
 * reporting an unknown id.
 */
export const retiredManifests: readonly PluginManifest[] = [
  {
    id: "event-model",
    api: "1",
    displayName: "Event models",
    description: "Event Models drawn on a canvas, sliced into specs",
    defaultEnabled: false,
    legacyKey: "models",
  },
  // qTest (specs/external-links/qtest-test-cases.feature.md): built in until
  // 0.1.306, now the `qtest` plugin of the SpecDriven/plugins index, which
  // brings everything about qTest; `qtestLinks` is the switch from before.
  // A version before 2.0.0 looks for a test case where this app no longer
  // keeps it: publishing would create every test case again and delete the
  // ones it had made. So it is never loaded.
  {
    id: "qtest",
    api: "1",
    displayName: "qTest",
    description: "A feature's scenarios published as qTest test cases, with the qTest token in Settings",
    defaultEnabled: false,
    legacyKey: "qtestLinks",
    autoInstall: true,
    minVersion: "2.0.0",
  },
  // Jira (specs/jira-integration/jira-plugin.feature.md): built in as a
  // plugin in 0.1.324, now the `jira` plugin of the SpecDriven/plugins
  // index. Import from Jira/Wiki, the ticket links and what makes a url an
  // issue's stayed in the core; the plugin reads the issues and keeps the
  // tokens. `jiraEnabled` is the switch Settings → Jira had before plugins.
  {
    id: "jira",
    api: "1",
    displayName: "Jira",
    description: "Jira issues read into a new feature from a folder's ⋯ menu, with a Jira token per site in Settings",
    defaultEnabled: false,
    legacyKey: "jiraEnabled",
    autoInstall: true,
  },
  // Confluence (specs/external-links/confluence-wiki.feature.md): built in as
  // a plugin in 0.1.328, now the `confluence` plugin of the SpecDriven/plugins
  // index. The link a published feature carries (`[Confluence:99999](url)`),
  // its chip, what makes a url a page's and Import from Jira/Wiki stayed in
  // the core; the plugin publishes the pages, reads them for the import, and
  // keeps the tokens and the page's template. `confluenceEnabled` is the
  // switch Settings → Confluence had before plugins.
  {
    id: "confluence",
    api: "1",
    displayName: "Confluence",
    description:
      "Features published as pages of a Confluence wiki, or as files to copy into it, and wiki pages read into a new feature, with a token per wiki in Settings",
    defaultEnabled: false,
    legacyKey: "confluenceEnabled",
    autoInstall: true,
  },
  // Excalidraw (specs/editor/excalidraw-support.feature.md, specs/image-editor
  // -markup.feature.md): built in until 0.1.337 and on in every folder, now
  // the `excalidraw` plugin of the SpecDriven/plugins index. The place its
  // tools plug into (src/plugins/client/imageTools.ts) and the drawings, which
  // are images like any other, stayed in the core. Everyone had it, so the app
  // installs it for everyone, new installs included; off here, since the
  // installed plugin's own manifest is what switches it on in a folder. The
  // hosted image carries it instead (src/gateway/imagePlugins.ts).
  {
    id: "excalidraw",
    api: "1",
    displayName: "Excalidraw",
    description:
      "Diagrams drawn in Excalidraw from any Markdown editor's toolbar and kept as images in the data folder, and boxes and arrows drawn over an image already in the text",
    defaultEnabled: false,
    autoInstall: "everyone",
  },
  // Import specs (specs/jira-wiki-import.feature.md, specs/external-links/
  // aha-import.feature.md): built in until 0.1.338 and on in every folder,
  // now the `import-specs` plugin of the SpecDriven/plugins index. The
  // readers it asks (`importReaders`), what makes a url an issue's, a page's
  // or an Aha! record's, and the links stayed in the core, as did the imports
  // from OpenSpec and from code. It switched itself on in every folder, so a
  // folder's list names it unless it was switched off there, and the app
  // installs it where one does. The hosted app never offered it, and its
  // image does not carry it.
  {
    id: "import-specs",
    api: "1",
    displayName: "Import specs",
    description:
      "Features made from what a team already wrote: Jira issues and Confluence pages proposed as scenarios by a model, and Aha! features read with their requirements",
    defaultEnabled: false,
    autoInstall: true,
  },
  // Test management (specs/app/tests.feature.md): built in until 0.1.339, now
  // the `tests` plugin of the SpecDriven/plugins index, tagged experimental
  // there. The app installs it where it was on all the same: the tag keeps a
  // plugin from being offered, not from staying with who had it. The document
  // its cases, plans and runs are in stayed in the core, which syncs it. The
  // hosted app has no Tests: its image does not carry the plugin
  // (src/gateway/imagePlugins.ts). `testing` was its switch before plugins.
  {
    id: "tests",
    api: "1",
    displayName: "Test management",
    description: "Test cases, plans and runs on their own tab",
    defaultEnabled: false,
    legacyKey: "testing",
    autoInstall: true,
  },
  // The roadmap (specs/app/roadmap.feature.md): built in until 0.1.341, now
  // the `roadmap` plugin of the SpecDriven/plugins index. The app installs it
  // where it was on; the hosted app's image, the demo and the read-only site
  // bring it themselves. The folder and its pages (src/server/pages.ts) stayed
  // in the core, which its sync, search and commit messages share with the
  // tasks and the notebook, and which the plugin takes from the SDK
  // (`pageFolderHost`, `pageFolderClient`). `roadmap` was its switch before
  // plugins.
  {
    id: "roadmap",
    api: "1",
    displayName: "Roadmap",
    description: "Markdown roadmap pages on their own tab",
    defaultEnabled: false,
    legacyKey: "roadmap",
    autoInstall: true,
  },
  // Tasks (specs/app/tasks.feature.md): built in until 0.1.345, now the
  // `tasks` plugin of the SpecDriven/plugins index, with the calendar chip,
  // the estimate asked of a model and the Google Calendar switch. The app
  // installs it where it was on; the hosted app's image and the demo bring it
  // themselves. The folder, its pages, their order and projects, and an
  // estimate as a page's line (src/server/estimate.ts) stayed in the core.
  // `tasks` was its switch before plugins.
  {
    id: "tasks",
    api: "1",
    displayName: "Tasks",
    description: "Tasks to assign, tick off and put on the calendar",
    defaultEnabled: false,
    legacyKey: "tasks",
    autoInstall: true,
  },
  // GitHub issues (specs/app/github-issues.feature.md): built in until
  // 0.1.346, now the `github-issues` plugin of the SpecDriven/plugins index.
  // The app installs it where it was on; the hosted app's image and the demo
  // bring it themselves. Which repository a folder's issues are in, the
  // sign-in and the request to GitHub (src/server/issues.ts) stayed in the
  // core, which the plugin takes them from through the SDK. It was called
  // `issues` until 0.1.345: a list that names it so reads as this one
  // (src/plugins/profile.ts RENAMED_PLUGINS), and `issues` was its switch
  // before plugins.
  {
    id: "github-issues",
    api: "1",
    displayName: "GitHub issues",
    description: "The code repo's GitHub issues on their own tab",
    defaultEnabled: false,
    legacyKey: "issues",
    autoInstall: true,
  },
  {
    id: "agent-claude",
    api: "1",
    displayName: "Claude agent",
    description: "Claude Code in the coding agent pane, with its sign-in (your Claude account or the API) in Settings",
    defaultEnabled: false,
  },
  {
    id: "agent-codex",
    api: "1",
    displayName: "Codex agent",
    description: "OpenAI Codex in the coding agent pane, with its sign-in (your ChatGPT account or the API) in Settings",
    defaultEnabled: false,
  },
  {
    id: "agent-pi",
    api: "1",
    displayName: "Pi agent",
    description: "Pi in the coding agent pane",
    defaultEnabled: false,
  },
];

/** A retired built-in's manifest, by id. */
export function retiredManifest(id: string): PluginManifest | undefined {
  return retiredManifests.find((m) => m.id === id);
}

/**
 * Why this app does not load a plugin at a version, or null: older than the
 * oldest one the app works with (PluginManifest.minVersion). One that names
 * no version cannot be told from an old one, and is refused too.
 */
export function pluginBelowMinimum(id: string, version: string | undefined): string | null {
  const row = retiredManifest(id);
  if (!row?.minVersion || (version && compareVersions(version, row.minVersion) >= 0)) return null;
  return `SpecDriven needs ${row.displayName} ${row.minVersion} or newer; this is ${version || "a copy that names no version"}`;
}

/** What the profile reads the legacy switches through: the built-ins and the retired ones. */
export const profileManifests: readonly PluginManifest[] = [...builtinManifests, ...retiredManifests];
