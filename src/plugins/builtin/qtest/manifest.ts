// qTest test cases (specs/external-links/qtest-test-cases.feature.md) as a
// plugin: what both halves and both loaders know about it. The links a
// feature and its scenarios carry to qTest are the core's — the parser,
// the documents, the chip and the field — and stay put whether or not the
// plugin is on; publishing a feature's scenarios as test cases, the token
// it takes and the dialogs it opens are the plugin's. The Settings switch
// "qTest test cases" (`qtestLinks`) is the plugin's switch.

import type { PluginManifest } from "../../manifest";

export const manifest: PluginManifest = {
  id: "qtest",
  api: "1",
  displayName: "qTest",
  description:
    "Links from features and scenarios to the qTest test cases covering them, and a feature's scenarios published as test cases",
  defaultEnabled: false,
  legacyKey: "qtestLinks",
};
