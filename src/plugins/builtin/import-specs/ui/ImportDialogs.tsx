// The plugin's dialogs (specs/jira-wiki-import.feature.md, external-links/
// aha-import.feature.md): the import an agent drafts from Jira issues and
// Confluence pages, and Aha!'s one-to-one import. The Specs tab renders this
// beside its own dialogs whatever the pane shows, and it shows the one the
// store names. A feature created opens in the app, its folder revealed.

import { useEffect, useState, useSyncExternalStore } from "react";
import { toast, useAppDialog, useFocusTrap, type FeatureDialogProps } from "../../../sdk/client";
import type { ImportSite } from "../server/sources";
import { AhaImportDialog } from "./AhaImportDialog";
import { fetchAhaTokens, type AhaSite } from "./AhaToken";
import { ImportFromJiraWikiDialog, fetchImportSites, type ImportMode } from "./ImportDialog";
import { importStore } from "./store";

/** Which kinds the dialog takes: both while both are read here, else the one that is. */
export function importMode(kinds: readonly string[]): ImportMode {
  const jira = kinds.includes("jira");
  const wiki = kinds.includes("wiki");
  return jira && wiki ? "both" : jira ? "jira" : "wiki";
}

export function ImportDialogs({ featureCreated, refreshSettings }: FeatureDialogProps) {
  const { open, kinds, agents, agentModels } = useSyncExternalStore(
    importStore.subscribe,
    importStore.state,
    importStore.state,
  );
  const close = importStore.close;
  const shown = open !== null;
  useAppDialog(shown, close);
  const trapRef = useFocusTrap(shown);
  // The sites the readers hold a token for, and Aha!'s, read each time a
  // dialog opens: one may have been added in Settings since.
  const [sites, setSites] = useState<Record<string, ImportSite[]>>({});
  const [ahaSites, setAhaSites] = useState<AhaSite[]>([]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    if (open.kind === "import") {
      void fetchImportSites().then((next) => {
        if (live) setSites(next);
      });
    } else {
      void fetchAhaTokens().then((next) => {
        if (live) setAhaSites(next);
      });
    }
    return () => {
      live = false;
    };
  }, [open]);

  if (open?.kind === "import") {
    return (
      <ImportFromJiraWikiDialog
        folder={open.folder}
        mode={importMode(kinds)}
        jiraSites={sites.jira ?? []}
        wikis={sites.wiki ?? []}
        agents={agents}
        agentModels={agentModels}
        trapRef={trapRef}
        onClose={close}
        onCreated={(data) => {
          close();
          featureCreated(data.fileName, open.folder);
          toast.success(`Imported “${data.title}” with ${data.scenarios} scenario${data.scenarios === 1 ? "" : "s"}`);
        }}
      />
    );
  }
  if (open?.kind === "aha") {
    return (
      <AhaImportDialog
        // The sites arrive after the dialog opens; the site picker starts on the one remembered among them.
        key={ahaSites.map((s) => s.base).join(" ")}
        folder={open.folder}
        sites={ahaSites}
        trapRef={trapRef}
        onClose={close}
        onImported={(data) => {
          close();
          // The import switched Aha! links on server-side, so the chips show.
          if (data.ahaLinks) refreshSettings();
          featureCreated(data.fileName, open.folder);
          const link = { label: "Open in Aha!", run: () => window.open(data.url, "_blank", "noreferrer") };
          const what = data.scenarios > 0 ? ` with ${data.scenarios} scenario${data.scenarios === 1 ? "" : "s"}` : "";
          toast.success(`Imported “${data.title}” from Aha!${what}`, { action: link });
          if (data.warning) toast.error(data.warning);
        }}
      />
    );
  }
  return null;
}
