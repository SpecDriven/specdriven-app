// Settings → Confluence (specs/external-links/confluence-wiki.feature.md):
// the section the plugin adds while it is on — the wikis this device holds a
// token for and the form that adds one, the pause between a publish's calls,
// and the open data folder's page template. Read from the plugin's routes
// when the section shows. Not in the demo or the hosted app, which keep no
// device tokens.

import { useEffect, useState } from "react";
import {
  fetchConfluenceTokens,
  toast,
  useRepoReadOnly,
  type ConfluenceWiki,
  type SettingsSectionProps,
} from "../../../sdk/client";
import { DEFAULT_PAUSE_SECONDS } from "../server/pause";
import { ConfluencePause, fetchConfluencePause, saveConfluencePause } from "./ConfluencePause";
import { ConfluenceTokens } from "./ConfluenceToken";
import { ConfluenceTemplateSetting } from "./TemplateSetting";

export function ConfluenceSettings({ settings }: SettingsSectionProps) {
  const [wikis, setWikis] = useState<ConfluenceWiki[]>([]);
  const [pause, setPause] = useState(DEFAULT_PAUSE_SECONDS);
  useEffect(() => {
    let live = true;
    void fetchConfluenceTokens().then((next) => {
      if (live) setWikis(next);
    });
    void fetchConfluencePause().then((next) => {
      if (live) setPause(next);
    });
    return () => {
      live = false;
    };
  }, []);
  // A pause that could not be saved is said, and the field goes back to the one kept.
  const [attempt, setAttempt] = useState(0);
  const save = (seconds: number) =>
    saveConfluencePause(seconds).then(setPause, (e: Error) => {
      toast.error(e.message);
      setAttempt((n) => n + 1);
    });
  // A folder the user cannot write shows its template without the means to change it.
  const locked = useRepoReadOnly() !== null || settings.readOnly === true;
  const dataDir = typeof settings.dataDir === "string" ? settings.dataDir : "";
  return (
    <>
      <div className="settings-row">
        <span className="settings-row-label">
          Confluence personal access tokens
          <span className="settings-row-hint">
            With a token for the wiki, "Publish to Confluence…" in a feature's ⋯ menu publishes it as a page, a folder's
            publishes all its features, and "Import from Confluence…" reads pages into a new feature. Without one,
            "Publish to Confluence…" can still save a page as a file to copy into the wiki.
          </span>
          <ConfluenceTokens wikis={wikis} onChange={setWikis} />
        </span>
      </div>
      <ConfluencePause key={attempt} seconds={pause} onSave={save} />
      {/* The open data folder's own, so another folder's is read afresh. */}
      <ConfluenceTemplateSetting key={dataDir} readOnly={locked} />
    </>
  );
}
