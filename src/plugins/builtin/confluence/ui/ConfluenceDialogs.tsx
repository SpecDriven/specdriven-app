// The plugin's dialogs (specs/external-links/confluence-wiki.feature.md):
// publishing the open feature, or every feature of a folder. The Specs tab
// renders this beside its own dialogs whatever the pane shows, and it shows
// the one the store names. What a publish answered goes back into the open
// feature through the app.

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  fetchConfluenceTokens,
  toast,
  useAppDialog,
  useFocusTrap,
  type ConfluencePublishResult,
  type ConfluenceWiki,
  type FeatureDialogProps,
} from "../../../sdk/client";
import { ConfluenceFolderPublishDialog } from "./FolderPublishDialog";
import { ConfluencePublishDialog } from "./PublishDialog";
import { confluenceStore } from "./store";

/** What a folder's finished run says: "Published 2, updated 3 in Confluence". */
export function finishedMessage(results: ConfluencePublishResult[]): string {
  const created = results.filter((r) => r.created).length;
  const said = [
    ...(created > 0 ? [`published ${created}`] : []),
    ...(results.length - created > 0 ? [`updated ${results.length - created}`] : []),
  ].join(", ");
  return `${said.charAt(0).toUpperCase()}${said.slice(1)} in Confluence`;
}

export function ConfluenceDialogs({
  file,
  feature,
  applyFeature,
  confluencePublished,
  openObservability,
}: FeatureDialogProps) {
  const open = useSyncExternalStore(confluenceStore.subscribe, confluenceStore.state, confluenceStore.state);
  const close = confluenceStore.close;
  // A feature's dialog is about the feature open in the pane: gone with it.
  const featureOpen = open?.kind === "feature" && open.file === file && feature !== null;
  const shown = featureOpen || open?.kind === "folder";
  const orphaned = open?.kind === "feature" && !featureOpen;
  useEffect(() => {
    if (orphaned) close();
  }, [orphaned, close]);
  useAppDialog(shown, close);
  const trapRef = useFocusTrap(shown);
  // The wikis this device holds a token for, read each time a dialog opens:
  // one may have been added in Settings since.
  const [wikis, setWikis] = useState<ConfluenceWiki[]>([]);
  useEffect(() => {
    if (!shown) return;
    let live = true;
    void fetchConfluenceTokens().then((next) => {
      if (live) setWikis(next);
    });
    return () => {
      live = false;
    };
  }, [shown]);
  const openLogs = () => {
    close();
    openObservability("confluence");
  };

  if (featureOpen) {
    return (
      <ConfluencePublishDialog
        file={open.file}
        featureName={feature.name}
        linkedUrl={feature.confluence?.url}
        initialParentUrl={feature.confluencePage?.parentUrl ?? ""}
        wikis={wikis}
        trapRef={trapRef}
        onClose={close}
        onOpenLogs={openLogs}
        onPublished={(result) => {
          confluencePublished(result);
          close();
        }}
        onSavedFile={(saved) => {
          close();
          toast.success(`Saved “${saved.name}” — open it and copy the page into Confluence`);
          if (saved.warning) toast.error(saved.warning);
        }}
      />
    );
  }
  if (open?.kind !== "folder") return null;
  return (
    <ConfluenceFolderPublishDialog
      key={`${open.path}:${open.features === null ? "loading" : "ready"}`}
      folderPath={open.path}
      folderLabel={open.label}
      features={open.features}
      wikis={wikis}
      trapRef={trapRef}
      onClose={close}
      onOpenLogs={openLogs}
      // The open feature, when it is one of them, now links its page.
      onPublished={applyFeature}
      onSavedFile={(saved, count) => {
        close();
        toast.success(
          `Saved ${count} page${count === 1 ? "" : "s"} as “${saved.name}” — open each file and copy its page into Confluence`,
        );
        if (saved.warning) toast.error(saved.warning);
      }}
      onFinished={(results) => {
        close();
        toast.success(finishedMessage(results));
        const warnings = results.flatMap((r) => (r.warning ? [`${r.title}: ${r.warning}`] : []));
        if (warnings.length > 0) toast.error(warnings.join(" "));
      }}
    />
  );
}
