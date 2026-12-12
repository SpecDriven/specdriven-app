// Settings → Jira (specs/jira-integration/jira-plugin.feature.md): the
// section the plugin adds while it is on — the Jira sites this device holds
// a token for, and the form that adds one. Read from the plugin's route when
// the section shows. Not in the demo or the hosted app, which keep no device
// tokens.

import { useEffect, useState } from "react";
import { JiraTokens, fetchJiraTokens, type JiraSite } from "./JiraToken";

export function JiraSettings() {
  const [sites, setSites] = useState<JiraSite[]>([]);
  useEffect(() => {
    let live = true;
    void fetchJiraTokens().then((next) => {
      if (live) setSites(next);
    });
    return () => {
      live = false;
    };
  }, []);
  return (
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
  );
}
