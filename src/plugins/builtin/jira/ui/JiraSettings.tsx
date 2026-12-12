// Settings → Jira (specs/jira-integration/jira-plugin.feature.md): the
// section the plugin adds while it is on — the Jira sites this device holds
// a token for, the form that adds one, and the pause between the plugin's
// calls to a site. Read from the plugin's routes when the section shows. Not in the demo or the hosted app, which keep no device
// tokens.

import { useEffect, useState } from "react";
import { toast } from "../../../sdk/client";
import { DEFAULT_JIRA_PAUSE_SECONDS, JiraPause, fetchJiraPause, saveJiraPause } from "./JiraPause";
import { JiraTokens, fetchJiraTokens, type JiraSite } from "./JiraToken";

export function JiraSettings() {
  const [sites, setSites] = useState<JiraSite[]>([]);
  const [pause, setPause] = useState(DEFAULT_JIRA_PAUSE_SECONDS);
  useEffect(() => {
    let live = true;
    void fetchJiraTokens().then((next) => {
      if (live) setSites(next);
    });
    void fetchJiraPause().then((next) => {
      if (live) setPause(next);
    });
    return () => {
      live = false;
    };
  }, []);
  // A pause that could not be saved is said, and the field goes back to the one kept.
  const [attempt, setAttempt] = useState(0);
  const save = (seconds: number) =>
    saveJiraPause(seconds).then(setPause, (e: Error) => {
      toast.error(e.message);
      setAttempt((n) => n + 1);
    });
  return (
    <>
      <div className="settings-row">
        <span className="settings-row-label">
          Jira personal access tokens
          <span className="settings-row-hint">
            With a token for the site, "Import from Jira…" in a folder's ⋯ menu reads Jira issues into a new feature.
            With Confluence on too, the combined "Import from Jira/Wiki…" reads both.
          </span>
          <JiraTokens sites={sites} onChange={setSites} />
        </span>
      </div>
      <JiraPause key={attempt} seconds={pause} onSave={save} />
    </>
  );
}
