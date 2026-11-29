// qTest's dialogs as the feature page shows them
// (src/plugins/client/featureActions.ts FeatureDialog): rendered always
// beside the Specs tab's own, each showing itself while the store says it
// is open for the feature in the pane. What a run answered is written into
// that feature through the host, and the toast says what was written —
// the same for the qTest dialog and the Wiki & qTest one.

import { useEffect, useState } from "react";
import {
  fetchConfluenceTokens,
  toast,
  useAppDialog,
  useFocusTrap,
  type ConfluenceWiki,
  type FeatureDialogProps,
} from "../../../sdk/client";
import { QtestPublishDialog, type QtestPublishResult } from "./QtestPublishDialog";
import { fetchQtestTokens } from "./QtestToken";
import { WikiQtestPublishDialog } from "./WikiQtestPublishDialog";
import { qtestStore, useQtestStore } from "./store";

/**
 * The toast for a run that wrote something (specs/external-links/qtest-test-
 * cases.feature.md "Create qTest test cases from a feature"): how many test
 * cases were created, updated and deleted, the requirements they now cover,
 * and "Open module".
 */
export function qtestPublishedToast(data: QtestPublishResult): void {
  const open = { label: "Open module", run: () => window.open(data.module.url, "_blank", "noreferrer") };
  const what = [
    data.created > 0 ? `created ${data.created}` : "",
    data.updated > 0 ? `updated ${data.updated}` : "",
    // Test cases of scenarios no longer in the feature (or out of scope), removed from the module.
    (data.deleted ?? 0) > 0 ? `deleted ${data.deleted}` : "",
    // The requirements of the feature's Jira issues they cover, those found and linked.
    (() => {
      const pids = (data.requirements ?? []).filter((r) => r.linked + r.alreadyLinked > 0).map((r) => r.pid);
      return pids.length > 0 ? `linked to ${pids.join(", ")}` : "";
    })(),
  ]
    .filter(Boolean)
    .join(", ");
  // A run refused at its first test case wrote nothing to report.
  if (what || !data.failure) toast.success(`qTest: ${what || "nothing to write"} for “${data.title}”`, { action: open });
  if (data.warning) toast.error(data.warning);
}

export function QtestDialogs(props: FeatureDialogProps) {
  const { file, feature, applyFeature, confluencePublished, openObservability } = props;
  const { open, sites, parentUrl } = useQtestStore();
  // Open for the feature in the pane; another feature opened closes it.
  const showing = open !== null && feature !== null && open.file === file ? open.kind : null;
  const [wikis, setWikis] = useState<ConfluenceWiki[]>([]);
  const qtestTrapRef = useFocusTrap(showing === "qtest");
  const wikiTrapRef = useFocusTrap(showing === "wiki-qtest");
  useAppDialog(showing !== null, () => qtestStore.closeDialog());

  useEffect(() => {
    if (open !== null && open.file !== file) qtestStore.closeDialog();
  }, [open, file]);

  // The sites with a token — and for the Wiki & qTest dialog the wikis —
  // read each time a dialog opens, so a token just added in Settings counts.
  useEffect(() => {
    if (showing === null) return;
    let live = true;
    void fetchQtestTokens().then((next) => {
      if (live) qtestStore.setSites(next);
    });
    if (showing === "wiki-qtest") {
      void fetchConfluenceTokens().then((next) => {
        if (live) setWikis(next);
      });
    }
    return () => {
      live = false;
    };
  }, [showing]);

  if (showing === null || !file || !feature) return null;

  // The feature and its scenarios link what was written, and the parent is remembered.
  const published = (data: QtestPublishResult) => {
    applyFeature(file, data);
    qtestStore.setParentUrl(data.parentUrl);
    qtestPublishedToast(data);
    // A test case qTest refused keeps the dialog open on it, with its details.
    if (!data.failure) qtestStore.closeDialog();
  };
  const leaveFor = (component: string) => {
    qtestStore.closeDialog();
    openObservability(component);
  };
  const close = () => qtestStore.closeDialog();
  const initialParentModuleUrl = feature.qtestModule?.parentUrl ?? parentUrl;

  return showing === "qtest" ? (
    <QtestPublishDialog
      file={file}
      featureName={feature.name}
      linkedUrl={feature.qtest?.url}
      initialParentUrl={initialParentModuleUrl}
      sites={sites}
      trapRef={qtestTrapRef}
      onClose={close}
      onOpenLogs={() => leaveFor("qtest")}
      onPublished={published}
    />
  ) : (
    <WikiQtestPublishDialog
      file={file}
      featureName={feature.name}
      linkedPageUrl={feature.confluence?.url}
      linkedModuleUrl={feature.qtest?.url}
      initialParentPageUrl={feature.confluencePage?.parentUrl ?? ""}
      initialParentModuleUrl={initialParentModuleUrl}
      wikis={wikis}
      sites={sites}
      trapRef={wikiTrapRef}
      onClose={close}
      onOpenLogs={leaveFor}
      onPagePublished={confluencePublished}
      onCasesPublished={published}
    />
  );
}
