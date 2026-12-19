// The Specs tab's own dialogs — a publish the server refused over a merge
// conflict, a plugin's dialogs for a feature or a folder (Confluence's and
// qTest's publishing, the import-specs plugin's imports, say), and the
// OpenSpec import into a spec folder — rendered whatever the pane shows: an
// import opens from the tree or the palette while the pane is the folder's
// README (src/plugins/client/tabs.ts Overlay). Which one is open is in
// ./dialogs.ts and ./editorState.ts.

import { featureDialogs } from "../../plugins/client/featureActions";
import { useRegistry, type TabApp } from "../../plugins/client/tabs";
import { OpenSpecImportDialog, importSummary } from "../OpenSpecImportDialog";
import { toast } from "../Toasts";
import { backdropDismiss } from "../backdropDismiss";
import { useSpellCheck } from "../spellCheckPref";
import { useFocusTrap } from "../useFocusTrap";
import { setOpenSpecImportOpen, useSpecsDialogs } from "./dialogs";
import { setConflictDraft, useEditorState } from "./editorState";
import type { SpecsActions } from "./host";
import { setDirty, setFeature, useOpenFeature } from "./openFeature";
import { featureFromResponse } from "./scenarioEdit";
import { setCollapsed } from "./treeState";

export function SpecsDialogs({ app, actions }: { app: TabApp; actions: SpecsActions }) {
  const { conflict, resolving, conflictDraft } = useEditorState();
  const { openSpecImportOpen } = useSpecsDialogs();
  const { selected, feature } = useOpenFeature();
  const spellCheckOn = useSpellCheck();
  const pluginDialogs = useRegistry(featureDialogs);
  const conflictTrapRef = useFocusTrap(conflict !== null);
  const openSpecTrapRef = useFocusTrap(openSpecImportOpen !== null);
  // What App.tsx still owns (./host.ts SpecsActions).
  const { confluencePublished, demo, dismissConflict, hosted, markSaved, openObservability, refreshSettings, resolveWith } =
    actions;
  // A feature a plugin's dialog created: its folder opened in the tree — a
  // selected folder may be collapsed — and the feature opened.
  const featureCreated = (fileName: string, folder: string | null) => {
    if (folder) {
      setCollapsed((prev) => {
        const next = new Set(prev);
        next.delete(folder);
        return next;
      });
    }
    void app.featureCreated(fileName);
  };
  return (
    <>
    {/* crud-feature.md "Publish feature with merge conflict": a
        dialog rather than a strip appended to the page, so the two sides
        never push the resolutions out of view. The dialog is capped to the
        window; each side scrolls inside its own pane and the three
        resolutions stay pinned at the bottom (specs/ui/ui.feature.md "Merge
        conflict dialog"). */}
    {conflict && (
      <div className="dialog-backdrop" {...backdropDismiss(() => resolving === null && dismissConflict())}>
        <div
          className="dialog conflict-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Merge conflict"
          ref={conflictTrapRef}
          onClick={(e) => e.stopPropagation()}
        >
          <h3>Merge conflict</h3>
          <p className="hint">
            Compare the two sides, then accept one or publish an edit that combines them.
            {conflict.message ? ` — ${conflict.message}` : ""}
          </p>
          <div className="conflict-panes">
            <section className="conflict-pane">
              <header>
                <h4>Yours</h4>
                <span className="hint">what you are publishing</span>
              </header>
              <pre>{conflict.ours}</pre>
            </section>
            <section className="conflict-pane">
              <header>
                <h4>Theirs</h4>
                <span className="hint">what is on the remote</span>
              </header>
              {conflict.theirs ? (
                <pre>{conflict.theirs}</pre>
              ) : (
                <pre className="conflict-missing">No such file on the remote.</pre>
              )}
            </section>
          </div>
          <section className="conflict-edit">
            <header>
              <h4>Manual edit</h4>
              <span className="hint">
                Start from{" "}
                <button className="link" onClick={() => setConflictDraft(conflict.ours)}>
                  yours
                </button>{" "}
                or{" "}
                <button className="link" onClick={() => setConflictDraft(conflict.theirs)}>
                  theirs
                </button>
              </span>
            </header>
            <textarea
              className="conflict-draft"
              value={conflictDraft}
              onChange={(e) => setConflictDraft(e.target.value)}
              spellCheck={spellCheckOn}
            />
          </section>
          <div className="dialog-actions conflict-actions">
            <button
              className="btn btn-secondary"
              onClick={dismissConflict}
              disabled={resolving !== null}
            >
              Cancel
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void resolveWith("ours", conflict.ours)}
              disabled={resolving !== null}
            >
              {resolving === "ours" ? "Publishing…" : "Accept yours"}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void resolveWith("theirs", conflict.theirs)}
              disabled={resolving !== null}
            >
              {resolving === "theirs" ? "Publishing…" : "Accept theirs"}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void resolveWith("draft", conflictDraft)}
              disabled={resolving !== null}
            >
              {resolving === "draft" ? "Publishing…" : "Publish manual edit"}
            </button>
          </div>
        </div>
      </div>
    )}
    {/* What plugins add (src/plugins/client/featureActions.ts): Confluence's
        publish dialogs, say — each rendered always, showing itself when
        its own store says so. */}
    {pluginDialogs.map(({ id, Component }) => (
      <Component
        key={id}
        file={selected}
        feature={feature}
        demo={demo}
        hosted={hosted}
        applyFeature={(file, data) => {
          if (file !== selected) return;
          setFeature(featureFromResponse(data, file));
          setDirty(false);
          markSaved();
        }}
        confluencePublished={confluencePublished}
        featureCreated={featureCreated}
        refreshSettings={refreshSettings}
        openObservability={openObservability}
        confirm={app.confirm}
      />
    ))}
    {openSpecImportOpen !== null && (
      <OpenSpecImportDialog
        folder={openSpecImportOpen.folder}
        trapRef={openSpecTrapRef}
        onClose={() => setOpenSpecImportOpen(null)}
        onImported={(data) => {
          const { folder } = openSpecImportOpen;
          setOpenSpecImportOpen(null);
          // Reveal the new features: a selected folder may be collapsed.
          if (folder) {
            setCollapsed((prev) => {
              const next = new Set(prev);
              next.delete(folder);
              return next;
            });
          }
          void app.featureCreated(data.created[0]!.fileName);
          if (data.failed.length > 0) toast.error(importSummary(data));
          else toast.success(importSummary(data));
        }}
      />
    )}
    </>
  );
}
