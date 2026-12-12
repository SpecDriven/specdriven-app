// Jira's browser half (specs/jira-integration/jira-plugin.feature.md "Jira
// is on while the plugin is on"): the token form under Settings → Jira,
// there while the plugin is on. The import dialog and its ⋯ menu item are
// the core's; they follow the reader the host half registers. None of it in
// the demo or the hosted app.

import type { Context, Plugin } from "../../sdk/client";
import { JiraSettings } from "./ui/JiraSettings";

/** The plugin's id, as its manifest names it. */
const ID = "jira";

const plugin: Plugin<Context> = {
  name: ID,
  inject: ["settings"],
  apply(ctx) {
    ctx.effect(() =>
      ctx.need("settings").add({
        id: ID,
        title: "Jira",
        hint: "Read Jira issues into a new feature, from a folder's ⋯ menu. One personal access token per Jira site, kept on this device.",
        // Where the core's own Jira section sat: after qTest, before Confluence.
        order: 750,
        when: ({ demo, hosted }) => !demo && !hosted,
        Component: JiraSettings,
      }),
    );
  },
};

export default plugin;
