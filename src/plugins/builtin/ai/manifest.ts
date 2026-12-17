// The AI service's plugin (specs/agents/ai-service.feature.md): the routes
// and the Settings → AI section of a service that is the app's own
// (src/plugins/host/ai.ts). Unlike the other built-ins it is on no folder's
// list and has no switch: both loaders mount it for good (src/plugins/host/
// loader.ts, src/plugins/client/loader.ts), since the app's own features ask
// the service whatever a folder has switched on. The manifest names it for
// the scope and for the service it provides.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "ai",
  api: "1",
  displayName: "AI",
  description: "The model the app and its plugins ask, set once in Settings → AI",
  defaultEnabled: true,
  provides: { ai: "1" },
};
