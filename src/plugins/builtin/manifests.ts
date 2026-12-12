// The built-in plugins' manifests, in load order — what the profile falls
// back to, what the demo enables, and what either loader lists. Kept apart
// from the halves so the server, the demo and the browser can all read it
// without pulling in a plugin's code.

import type { PluginManifest } from "../manifest";
import { manifest as issues } from "./issues/manifest";
import { manifest as jira } from "./jira/manifest";
import { manifest as notebook } from "./notebook/manifest";
import { manifest as project } from "./project/manifest";
import { manifest as roadmap } from "./roadmap/manifest";
import { manifest as selfFix } from "./self-fix/manifest";
import { manifest as specs } from "./specs/manifest";
import { manifest as tasks } from "./tasks/manifest";
import { manifest as tests } from "./tests/manifest";

export const builtinManifests: readonly PluginManifest[] = [
  specs,
  roadmap,
  tasks,
  notebook,
  issues,
  tests,
  selfFix,
  project,
  jira,
];

/** The manifest of a built-in plugin, by id. */
export function builtinManifest(id: string): PluginManifest | undefined {
  return builtinManifests.find((m) => m.id === id);
}

/**
 * Built-ins that left the tree for the marketplace — the Event Models, now
 * the `event-model` plugin of the SpecDriven/plugins index, the three coding
 * agents (specs/agents/agent-plugins.feature.md), which the app installs by
 * itself where it finds their commands, and qTest's publishing, which the
 * app installs by itself where qTest was on (`autoInstall`). Kept for the
 * profile alone: a settings file from before plugins with the old switch on
 * (`models: true`, `qtestLinks: true`) still lists the plugin, a folder's
 * list from when the agents were built in still names them, and Settings →
 * Plugins names each and offers to install it rather than reporting an
 * unknown id.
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
  // 0.1.306, now the `qtest` plugin of the SpecDriven/plugins index. Its
  // links — the chip, the field, `[qTest:…](url)` in the files — stayed in
  // the core and show while it is on; `qtestLinks` is still the core's
  // Settings → qTest switch.
  {
    id: "qtest",
    api: "1",
    displayName: "qTest",
    description: "A feature's scenarios published as qTest test cases, with the qTest token in Settings",
    defaultEnabled: false,
    legacyKey: "qtestLinks",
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

/** What the profile reads the legacy switches through: the built-ins and the retired ones. */
export const profileManifests: readonly PluginManifest[] = [...builtinManifests, ...retiredManifests];
