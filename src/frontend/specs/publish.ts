// Publishing from a feature's page (specs/ui/ui.feature.md "Main page",
// specs/external-links/): publishing its proposed scenarios or one of them,
// what a publish to Confluence answered written into the feature, and
// deleting the feature. Moved out of App.tsx
// as they were, into a hook App.tsx calls: each handler sees the same
// render's values it saw there.

import { type RefObject } from "react";
import { type FeatureListing } from "../../server/features";
import { type Feature, type PublishedStatus, type ScenarioTarget, serializeFeature } from "../../server/parser";
import { type ConfluencePublishResult } from "../confluencePublish";
import { type ConfirmOptions } from "../ModalPrompts";
import { type PromiseQueue } from "../promiseQueue";
import { toast } from "../Toasts";
import { setConflict, setConflictDraft, setPublishing } from "./editorState";
import { type Listing } from "./listing";
import {
  type OpenOptions,
  setDirty,
  setEditing,
  setFeature,
  setSelected,
  setSelectedScenario,
  useOpenFeature,
} from "./openFeature";
import { type Placement, featureFromResponse } from "./scenarioEdit";
import { scenarioKey } from "./selection";

export interface PublishDeps {
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  descSaveQueue: RefObject<PromiseQueue>;
  editorRef: RefObject<{ close: () => Promise<{ ok: boolean; placed: Placement; }> | null; back: () => void; flush: () => Promise<void>; seal: () => void; }>;
  featureEditorsRetiring: RefObject<boolean>;
  loadFeatures: () => Promise<Listing | null>;
  markSaved: () => void;
  openFeature: (file: string, opts?: OpenOptions) => Promise<void>;
  scenarioSaveQueue: RefObject<PromiseQueue>;
  selectedRef: RefObject<string | null>;
  unsealFeatureEditors: () => void;
}

export function usePublish(deps: PublishDeps) {
  const { feature, selected } = useOpenFeature();
  const {
    confirm,
    descSaveQueue,
    editorRef,
    featureEditorsRetiring,
    loadFeatures,
    markSaved,
    openFeature,
    scenarioSaveQueue,
    selectedRef,
    unsealFeatureEditors,
  } = deps;

  // A feature's page is published (specs/external-links/confluence-wiki.feature.md
  // "Publish a feature to Confluence"): the feature now links it, shown as
  // saved, and the toast offers "Open page". For plugins' feature dialogs:
  // Confluence's, and one that publishes the page with something else.
  const confluencePublished = (data: ConfluencePublishResult) => {
    if (!selected) return;
    setFeature(featureFromResponse(data, selected));
    setDirty(false);
    markSaved();
    const open = { label: "Open page", run: () => window.open(data.url, "_blank", "noreferrer") };
    toast.success(`${data.created ? "Published" : "Updated"} “${data.title}” in Confluence`, { action: open });
    if (data.warning) toast.error(data.warning);
  };

  // Delete (specs/ui/ui.feature.md "Feature entry menu"): removes the feature
  // file after a confirmation — a `git rm`, committed and pushed on the server.
  const removeFeature = async (f: FeatureListing) => {
    const ok = await confirm({
      title: "Delete feature",
      body: `Delete "${f.name}" (${f.fileName})?`,
      confirmLabel: "Delete feature",
    });
    if (!ok) return;
    // Seal without a parting save: writing the file back would undo the
    // delete, the way an open page seals before its DELETE. Saves already
    // away finish first, or they would recreate the file after git rm.
    const retiring = selected === f.fileName;
    if (retiring) {
      featureEditorsRetiring.current = true;
      await scenarioSaveQueue.current.idle();
      await descSaveQueue.current.idle();
      editorRef.current.seal();
    }
    try {
      const res = await fetch(`/api/features/${encodeURIComponent(f.fileName)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (res.ok) {
        if (selected === f.fileName) {
          // An editor open on the deleted feature has nothing left to save into.
          setEditing(null);
          setSelected(null);
          setFeature(null);
          setSelectedScenario(null);
        }
        await loadFeatures();
        toast.success(`Deleted "${f.name}" — ${data.message}.`);
      } else {
        toast.error(data.error ?? "Delete failed");
      }
    } finally {
      if (retiring) unsealFeatureEditors();
    }
  };

  // Publish buttons (specs/ui/ui.feature.md "Main page"): same style and
  // behavior as Sync — disabled with a progress label while running, no
  // "Published" status line at the bottom of the page. Without a target every
  // scenario is published (the upper-left "Publish All"); with one, only that
  // scenario (crud-feature.md "publish each scenario individually").
  // `over` carries content the state hasn't caught up with yet: the dialog's
  // Publish saves its scenario into the feature and publishes in one motion.
  // The target carries the scenario's document id, so one going out under a
  // new name or version is published as itself, not as a second scenario.
  // `as` "implemented" takes the one scenario straight to [implemented]
  // (specs/domain/specification-states.feature.md); who calls it has asked
  // whether it was tested.
  const publish = async (
    scenario?: ScenarioTarget,
    over?: Feature,
    file = selected,
    as: PublishedStatus = "published",
  ) => {
    const content = over ?? feature;
    if (!file || !content) return;
    const failed = as === "implemented" ? "Marking as implemented failed" : "Publish failed";
    setPublishing(scenario ? scenarioKey(scenario) : "all");
    try {
      const res = await fetch(`/api/features/${encodeURIComponent(file)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: serializeFeature(content), scenario, implemented: as === "implemented" }),
      });
      const data = await res.json();
      // The dialog's Publish can wait behind an autosave tick, long enough
      // for the user to open another feature. Its answer then belongs to a
      // feature no longer on screen: reopening it would pull the user back,
      // and its conflict dialog would resolve against the wrong page.
      const stillHere = selectedRef.current === file;
      if (res.status === 409 && data.status === "conflict") {
        if (stillHere) {
          setConflict({ ours: data.ours, theirs: data.theirs, message: data.message, scenario, as });
          setConflictDraft(data.ours);
          toast.info("Merge conflict — choose a resolution below.");
        } else {
          toast.error(`Merge conflict publishing to ${file} — open it and publish again to resolve.`);
        }
      } else if (res.ok) {
        if (stillHere) await openFeature(file);
        else await loadFeatures();
        if (scenario && as === "implemented") {
          toast.success(`Marked "${scenario.name}" v${scenario.version} as implemented.`);
        }
      } else {
        toast.error(data.error ?? failed);
      }
    } catch {
      toast.error(`${failed} — is the server running?`);
    } finally {
      setPublishing(null);
    }
  };

  return {
    confluencePublished,
    publish,
    removeFeature,
  };
}
