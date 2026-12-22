// Excalidraw's host half (specs/editor/excalidraw-support.feature.md). It
// registers nothing: a drawing is an image like any other, and the core's
// image routes keep it. Mounted all the same, so the loader reports the
// plugin active and the browser mounts its tools.

import type { Context, Plugin } from "../../kernel";
import { manifest } from "./manifest";

const plugin: Plugin<Context> = {
  name: manifest.id,
  apply() {},
};

export default plugin;
