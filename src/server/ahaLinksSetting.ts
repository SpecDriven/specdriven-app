// Aha! links switched on (specs/external-links/aha-import.feature.md "The
// feature links its Aha! record"): an import that links a feature to its
// Aha! record turns the core's Aha! links switch on, so the chips show. For
// the import-specs plugin, which reaches it through `@specdriven/host`.

import { getAppRoot } from "./paths";
import { readState, writeState } from "./state";

/** Turn Aha! links on in the app's settings; nothing is written when they are on already. */
export async function switchOnAhaLinks(): Promise<void> {
  const state = await readState(getAppRoot());
  if (state.ahaLinks === true) return;
  state.ahaLinks = true;
  await writeState(state, getAppRoot());
}
