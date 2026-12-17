// The pause, read from the plugin's own settings as it is saved now
// (specs/external-links/confluence-wiki.feature.md "Publishing pauses between
// its calls to the wiki"): 1.5 seconds until one is saved, 0 for none. Apart
// from ./pause.ts, which Settings shares and which imports nothing.

import { isPauseSeconds, type PluginSettings } from "../../../sdk/host";
import { DEFAULT_PAUSE_SECONDS, PAUSE_KEY } from "./pause";

/** The pause between two calls to a wiki, in seconds. */
export async function readPause(settings: PluginSettings): Promise<number> {
  const stored = (await settings.read())[PAUSE_KEY];
  return isPauseSeconds(stored) ? stored : DEFAULT_PAUSE_SECONDS;
}

/** Keep a pause, to the millisecond. */
export async function savePause(settings: PluginSettings, seconds: number): Promise<void> {
  await settings.write({ [PAUSE_KEY]: Math.round(seconds * 1000) / 1000 });
}
