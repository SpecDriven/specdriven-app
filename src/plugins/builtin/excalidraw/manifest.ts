// Excalidraw (specs/editor/excalidraw-support.feature.md, specs/image-editor
// -markup.feature.md) as a plugin: what both halves and both loaders know
// about it. Diagrams and image markup are one plugin, since both are drawn
// in the same library. It has no tab, so it switches itself on in every
// folder (`autoEnable`): a folder from before it keeps the button it had.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "excalidraw",
  api: "1",
  displayName: "Excalidraw",
  description:
    "Diagrams drawn in Excalidraw from any Markdown editor's toolbar and kept as images in the data folder, and boxes and arrows drawn over an image already in the text",
  defaultEnabled: true,
  autoEnable: true,
};
