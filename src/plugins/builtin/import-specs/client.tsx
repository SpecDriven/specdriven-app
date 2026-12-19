// Import specs' browser half (specs/jira-wiki-import.feature.md,
// external-links/aha-import.feature.md): "Import here…" and "Import from
// Aha! here…" in a folder's ⋯ menu, the same two in the palette for the
// folder selected, the dialogs they open, and the section under Settings →
// Import specs. "Import here…" shows while a plugin reads Jira issues or
// Confluence pages for the open folder; Aha!'s while its switch is on. None
// of it in the demo or the hosted app, which keep no tokens and no agent.

import { Import } from "lucide-react";
import { CORE_SETTINGS_ORDER, type Context, type Plugin } from "../../sdk/client";
import { PLUGIN_ID } from "./ids";
import { ImportDialogs } from "./ui/ImportDialogs";
import { ImportSettings } from "./ui/ImportSettings";
import { importStore } from "./ui/store";

interface ImportConfig {
  demo?: boolean;
  settings?: Record<string, unknown>;
}

/** Whether the import an agent drafts is offered: a plugin reads Jira issues or Confluence pages here. */
const canImport = () => importStore.state().kinds.some((k) => k === "jira" || k === "wiki");
const canImportAha = () => importStore.state().aha;
/** The palette's commands open a dialog the Specs tab draws: only while it is on. */
const specsOn = () => importStore.state().specs;

const plugin: Plugin<Context, ImportConfig> = {
  name: PLUGIN_ID,
  inject: ["folderActions", "featureDialogs", "commands", "settings"],
  apply(ctx, config) {
    // A device's tokens and agents: never the demo's nor the hosted app's
    // (its client knows no `hosted` flag here; the hosted state names no
    // import kinds, and the routes refuse there).
    const live = config?.demo !== true;
    importStore.apply(config?.settings ?? {});
    ctx.on("settings/changed", (state) => importStore.apply(state));
    ctx.effect(() => () => importStore.reset());
    const offered = (ctx: { demo: boolean; hosted: boolean }) => live && !ctx.demo && !ctx.hosted;
    ctx.effect(() =>
      ctx.need("folderActions").add({
        id: PLUGIN_ID,
        label: "Import here…",
        icon: <Import size={13} />,
        // Before the plugins that publish a folder (Confluence's at 100).
        order: 50,
        when: (folder) => offered(folder) && canImport(),
        run: ({ path }) => importStore.open("import", path),
      }),
    );
    ctx.effect(() =>
      ctx.need("folderActions").add({
        id: "import-aha",
        label: "Import from Aha! here…",
        icon: <Import size={13} />,
        order: 51,
        when: (folder) => offered(folder) && canImportAha(),
        run: ({ path }) => importStore.open("aha", path),
      }),
    );
    ctx.effect(() =>
      ctx.need("commands").add({
        id: PLUGIN_ID,
        label: "Import…",
        keys: [],
        group: "Create",
        icon: <Import size={14} />,
        order: 50,
        when: () => live && specsOn() && canImport(),
        run: (app) => importStore.open("import", app.selectedFolder()),
      }),
    );
    ctx.effect(() =>
      ctx.need("commands").add({
        id: "import-aha",
        label: "Import from Aha!…",
        keys: [],
        group: "Create",
        icon: <Import size={14} />,
        order: 51,
        when: () => live && specsOn() && canImportAha(),
        run: (app) => importStore.open("aha", app.selectedFolder()),
      }),
    );
    ctx.effect(() => ctx.need("featureDialogs").add({ id: PLUGIN_ID, order: 50, Component: ImportDialogs }));
    ctx.effect(() =>
      ctx.need("settings").add({
        id: PLUGIN_ID,
        title: "Import specs",
        hint: "Features made from what a team already wrote. Jira issues and Confluence pages are read by those plugins, with a token for the site, and a model proposes the scenarios; an Aha! feature comes in with its requirements as scenarios.",
        // After the link sections, where Aha!'s import switch sat.
        order: CORE_SETTINGS_ORDER.links + 50,
        when: ({ demo, hosted }) => !demo && !hosted,
        Component: ImportSettings,
      }),
    );
  },
};

export default plugin;
