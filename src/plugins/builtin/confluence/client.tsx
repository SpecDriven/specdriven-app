// Confluence's browser half (specs/external-links/confluence-wiki.feature
// .md): "Publish to Confluence…" in a feature's ⋯ menu and in a folder's,
// the dialogs they open, and the section under Settings → Confluence. The
// page's chip on a feature and the import dialog are the core's; the import
// follows the reader the host half registers. None of it in the demo or the
// hosted app.

import { BookOpen } from "lucide-react";
import type { Context, Plugin } from "../../sdk/client";
import { ConfluenceDialogs } from "./ui/ConfluenceDialogs";
import { ConfluenceSettings } from "./ui/ConfluenceSettings";
import { confluenceStore } from "./ui/store";
import { CONFLUENCE_CSS } from "./ui/styles";

/** The plugin's id, as its manifest names it. */
const ID = "confluence";
const LABEL = "Publish to Confluence…";

/** Publishing needs a device token and writes to the data folder: neither the demo nor the hosted app. */
const canPublish = (ctx: { demo: boolean; hosted: boolean }) => !ctx.demo && !ctx.hosted;

const plugin: Plugin<Context> = {
  name: ID,
  inject: ["featureActions", "featureDialogs", "folderActions", "settings"],
  apply(ctx) {
    ctx.effect(() => () => confluenceStore.close());
    if (typeof document !== "undefined") {
      ctx.effect(() => {
        const style = document.createElement("style");
        style.dataset.plugin = ID;
        style.textContent = CONFLUENCE_CSS;
        document.head.appendChild(style);
        return () => style.remove();
      });
    }
    ctx.effect(() =>
      ctx.need("featureActions").add({
        id: ID,
        label: LABEL,
        icon: <BookOpen size={13} />,
        // Before qTest's, which also publish a page.
        order: 100,
        when: canPublish,
        run: ({ file }) => confluenceStore.openFeature(file),
      }),
    );
    ctx.effect(() =>
      ctx.need("folderActions").add({
        id: ID,
        label: LABEL,
        icon: <BookOpen size={13} />,
        order: 100,
        when: canPublish,
        run: (folder) => confluenceStore.openFolder(folder),
      }),
    );
    ctx.effect(() => ctx.need("featureDialogs").add({ id: ID, order: 100, Component: ConfluenceDialogs }));
    ctx.effect(() =>
      ctx.need("settings").add({
        id: ID,
        title: "Confluence",
        hint: "Publish features as pages of a Confluence wiki, from a feature's ⋯ menu, or as files to copy into it by hand. One personal access token per wiki, kept on this device.",
        // Where the core's own Confluence section sat: after qTest and Jira.
        order: 800,
        when: ({ demo, hosted }) => !demo && !hosted,
        Component: ConfluenceSettings,
      }),
    );
  },
};

export default plugin;
