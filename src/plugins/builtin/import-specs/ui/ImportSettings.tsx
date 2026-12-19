// Settings → Import specs (specs/external-links/aha-import.feature.md
// "Import from Aha! is switched on in Settings", "An Aha! API key is kept
// per site on this device"): the section the plugin adds while it is on.
// "Import features from Aha!" — opt-in, off as no entry at all — and, while
// it is on, the Aha! sites this device holds an API key for with the form
// that adds one. Not in the demo or the hosted app, which keep no device
// secrets.

import { useEffect, useState } from "react";
import type { SettingsSectionProps } from "../../../sdk/client";
import { AHA_IMPORT_KEY, PLUGIN_ID } from "../ids";
import { AhaTokens, fetchAhaTokens, type AhaSite } from "./AhaToken";
import { ahaImportIn } from "./store";

export function ImportSettings({ settings, patchSettings }: SettingsSectionProps) {
  const saved = ahaImportIn(settings);
  const [on, setOn] = useState(saved);
  useEffect(() => setOn(saved), [saved]);
  const [sites, setSites] = useState<AhaSite[]>([]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void fetchAhaTokens().then((next) => {
      if (live) setSites(next);
    });
    return () => {
      live = false;
    };
  }, [on]);
  // Off is stored as false, not removed: the app's own `ahaImport` stays in
  // older settings files, and the start-up take-over copies it only while the
  // plugin's section has no entry. A switch the server refused goes back.
  const toggle = async (next: boolean) => {
    setOn(next);
    if (!(await patchSettings({ pluginSettings: { [PLUGIN_ID]: { [AHA_IMPORT_KEY]: next } } }))) {
      setOn(!next);
    }
  };
  return (
    <>
      <label className="settings-row">
        <span className="settings-row-label">
          Import features from Aha!
          <span className="settings-row-hint">
            {on
              ? `With a key for the site, "Import from Aha!…" turns an Aha! feature into a feature here: its name and description, its requirements as scenarios, each linking its Aha! record. Importing switches Aha! links on.`
              : "Import from Aha! is off: nothing in the app offers it. Keys already saved are kept."}
          </span>
        </span>
        <span className="switch">
          <input
            type="checkbox"
            role="switch"
            aria-label="Import features from Aha!"
            checked={on}
            onChange={(e) => void toggle(e.target.checked)}
          />
          <span className="switch-track" aria-hidden="true" />
        </span>
      </label>
      {on && (
        <div className="settings-row">
          <span className="settings-row-label">
            Aha! API keys
            <AhaTokens sites={sites} onChange={setSites} />
          </span>
        </div>
      )}
    </>
  );
}
