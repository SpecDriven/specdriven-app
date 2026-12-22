// The built-in plugins' browser halves, in load order — the twin of
// src/plugins/builtin/host.ts, kept apart so the server never imports React.

import type { Context, Plugin } from "../kernel";
import type { PluginManifest } from "../manifest";
import excalidraw from "./excalidraw/client";
import { manifest as excalidrawManifest } from "./excalidraw/manifest";
import importSpecs from "./import-specs/client";
import { manifest as importSpecsManifest } from "./import-specs/manifest";
import issues from "./issues/client";
import { manifest as issuesManifest } from "./issues/manifest";
import notebook from "./notebook/client";
import { manifest as notebookManifest } from "./notebook/manifest";
import project from "./project/client";
import { manifest as projectManifest } from "./project/manifest";
import roadmap from "./roadmap/client";
import { manifest as roadmapManifest } from "./roadmap/manifest";
import specs from "./specs/client";
import { manifest as specsManifest } from "./specs/manifest";
import selfFix from "./self-fix/client";
import { manifest as selfFixManifest } from "./self-fix/manifest";
import tasks from "./tasks/client";
import { manifest as tasksManifest } from "./tasks/manifest";
import tests from "./tests/client";
import { manifest as testsManifest } from "./tests/manifest";

export interface ClientPlugin {
  manifest: PluginManifest;
  plugin: Plugin<Context>;
}

export const builtinClientPlugins: ClientPlugin[] = [
  { manifest: specsManifest, plugin: specs },
  // The special folders, each from the shared page-folder factory.
  { manifest: roadmapManifest, plugin: roadmap as Plugin<Context> },
  { manifest: tasksManifest, plugin: tasks as Plugin<Context> },
  { manifest: notebookManifest, plugin: notebook as Plugin<Context> },
  { manifest: issuesManifest, plugin: issues },
  { manifest: testsManifest, plugin: tests },
  { manifest: selfFixManifest, plugin: selfFix },
  // The folder's code repository, shown the way a code repository opened
  // directly is (src/frontend/files/).
  { manifest: projectManifest, plugin: project },
  // Importing specifications: folder menu items, commands and dialogs, no tab.
  { manifest: importSpecsManifest, plugin: importSpecs as Plugin<Context> },
  // Diagrams and image markup: tools of the Markdown editor, no tab.
  { manifest: excalidrawManifest, plugin: excalidraw },
];
