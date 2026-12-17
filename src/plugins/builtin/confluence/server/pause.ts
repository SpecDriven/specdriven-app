// The pause between the plugin's calls to a wiki
// (specs/external-links/confluence-wiki.feature.md "Publishing pauses between
// its calls to the wiki"): its default, and the key it is kept under in the
// plugin's own settings — the name the app's setting had, so the one saved
// before Confluence was a plugin is taken over as it is (HostConfig.settings
// `adopt`). Pure and import-free: Settings shows the default too.

export const DEFAULT_PAUSE_SECONDS = 1.5;

export const PAUSE_KEY = "confluencePauseSeconds";
