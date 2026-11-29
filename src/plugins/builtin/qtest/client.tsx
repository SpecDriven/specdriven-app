// qTest's browser half (specs/external-links/qtest-test-cases.feature.md):
// two items in a feature's ⋯ menu — "Publish qTest Test Cases…" and, while
// Confluence is on, "Publish to Wiki & qTest…" — the dialogs they open, and
// the token form under Settings → qTest. None of it in the demo or the
// hosted app. The link chip and field are the core's (they show while this
// plugin is on).

import { ClipboardCheck } from "lucide-react";
import type { Context, FeatureActionContext, Plugin } from "../../sdk/client";
import { QtestDialogs } from "./ui/QtestDialogs";
import { QtestSettings } from "./ui/QtestSettings";
import { qtestStore } from "./ui/store";
import { QTEST_CSS } from "./ui/styles";
import { manifest } from "./manifest";

interface QtestConfig {
  demo?: boolean;
  settings?: Record<string, unknown>;
}

/** Publishing writes to qTest and to the data repo: neither the demo nor the hosted app. */
const canPublish = (ctx: FeatureActionContext) => !ctx.demo && !ctx.hosted;

const plugin: Plugin<Context, QtestConfig> = {
  name: manifest.id,
  inject: ["featureActions", "featureDialogs", "settings"],
  apply(ctx, config) {
    qtestStore.applySettings(config?.settings);
    ctx.on("settings/changed", (state) => qtestStore.applySettings(state as Record<string, unknown>));
    ctx.effect(() => () => qtestStore.reset());
    if (typeof document !== "undefined") {
      ctx.effect(() => {
        const style = document.createElement("style");
        style.dataset.plugin = manifest.id;
        style.textContent = QTEST_CSS;
        document.head.appendChild(style);
        return () => style.remove();
      });
    }
    const actions = ctx.need("featureActions");
    // "Publish qTest Test Cases…" (specs/external-links/qtest-test-cases
    // .feature.md "A feature with no Confluence page asks first"): each test
    // case links its scenario on the feature's Confluence page, so without
    // one it would only name the spec file — asked before the dialog opens.
    ctx.effect(() =>
      actions.add({
        id: "qtest",
        label: "Publish qTest Test Cases…",
        icon: <ClipboardCheck size={13} />,
        order: 700,
        when: canPublish,
        async run({ file, feature }, app) {
          if (!feature.confluence) {
            const ok = await app.confirm({
              title: "No Confluence page",
              body: `“${feature.name}” has not been published to Confluence, so its test cases cannot link their scenarios there — they will name the spec file instead. Create the qTest test cases anyway?`,
              confirmLabel: "Create anyway",
              danger: false,
            });
            if (!ok) return;
          }
          qtestStore.openDialog("qtest", file);
        },
      }),
    );
    // Both at once ("Publish the page and the test cases from one dialog"):
    // the page first, so the test cases link their scenarios on it. The
    // page needs Confluence on, so this shows only then.
    ctx.effect(() =>
      actions.add({
        id: "wiki-qtest",
        label: "Publish to Wiki & qTest…",
        icon: <ClipboardCheck size={13} />,
        order: 701,
        when: (c) => canPublish(c) && qtestStore.state().confluenceEnabled,
        run: ({ file }) => qtestStore.openDialog("wiki-qtest", file),
      }),
    );
    ctx.effect(() => ctx.need("featureDialogs").add({ id: "qtest", order: 700, Component: QtestDialogs }));
    ctx.effect(() =>
      ctx.need("settings").add({
        id: "qtest-token",
        title: "qTest token",
        // Right after the core's qTest section, which holds the switch.
        order: 700,
        when: ({ demo, hosted }) => !demo && !hosted,
        Component: QtestSettings,
      }),
    );
  },
};

export default plugin;
