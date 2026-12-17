// Whether a feature's scenarios are told apart as positive and negative here
// (specs/ui/scenario-polarity.feature.md): the Settings switch as it stands
// now. For a plugin that lays a feature out elsewhere — the Confluence page
// groups its scenarios by it — which reaches it through `@specdriven/host`.

import { getAppRoot } from "./paths";
import { normalizeScenarioPolarity } from "./settingsModel";
import { readState } from "./state";

export async function scenarioPolarityOn(): Promise<boolean> {
  return normalizeScenarioPolarity((await readState(getAppRoot())).scenarioPolarity);
}
