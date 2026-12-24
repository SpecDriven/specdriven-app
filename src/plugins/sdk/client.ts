// What a plugin's browser half imports as `@specdriven/client`
// (roadmap/plugin-architecture.md "One React"): the app's own building
// blocks — the crumbs, menus, tooltips, toasts and skeletons its tabs are
// made of — so a plugin's tab looks and behaves like the core's, and the
// singletons behind them (the toast stack above all) are the page's one
// copy. Published on the page with React (src/plugins/client/sdk.ts) and
// reached through a shim the build points the specifier at. Types for the
// tab contract come along.

export { Breadcrumbs } from "../../frontend/Breadcrumbs";
export type { Crumb } from "../../frontend/Breadcrumbs";
export { Menu } from "../../frontend/Menu";
export type { MenuItem } from "../../frontend/Menu";
export { Tooltip } from "../../frontend/Tooltip";
export { SaveIndicator, toast } from "../../frontend/Toasts";
export type { ConfirmOptions, PromptOptions } from "../../frontend/ModalPrompts";
export { createPromiseQueue } from "../../frontend/promiseQueue";
export { PageSkeleton } from "../../frontend/Skeleton";
export { markText } from "../../frontend/highlight";
export { featurePath } from "../../frontend/route";
export { slugify } from "../../server/parser";
export type { Context, Disposer, Plugin } from "../kernel";
export type { ClientConfig } from "../client/loader";
export type { PaletteHit, TabApp, TabPlugin } from "../client/tabs";
export { CORE_SETTINGS_ORDER } from "../client/settings";
export type { SettingsContext, SettingsSection, SettingsSectionProps } from "../client/settings";
export type { AgentDescriptor, AgentOffer } from "../../server/agentTypes";
// The AI service's model field (specs/agents/ai-service.feature.md): what
// Settings → AI shows for a use, for a plugin that lets its own be picked
// where it is used, with the service's description and how to keep a pick.
export { AiPicker } from "../../frontend/AiPicker";
export { aiStore, useAi } from "../../frontend/ai";
export type { AiConnectionInfo, AiDescription, AiPatch, AiPick, AiUseInfo } from "../../server/aiTypes";
export type { FeatureListing } from "../../server/features";
export type { ProjectMember } from "../../server/members";
export type { SearchResultItem } from "../../server/search";
// A dialog of a plugin's own (qTest's publishing): the backdrop, the focus
// trap, the radio group, a failure's line with what the site answered, and
// App's ESC and quiet shortcuts while it is open.
export { backdropDismiss } from "../../frontend/backdropDismiss";
export { useFocusTrap } from "../../frontend/useFocusTrap";
export { PromptChoices } from "../../frontend/ModalPrompts";
export { FailureLine } from "../../frontend/FailureDetails";
export type { FailureDetails } from "../../frontend/FailureDetails";
export { useAppDialog } from "../client/appDialogs";
// The feature page's extension points: ⋯ menu items and dialogs.
export type {
  FeatureAction,
  FeatureActionApp,
  FeatureActionContext,
  FeatureDialog,
  FeatureDialogProps,
} from "../client/featureActions";
export type { ExternalLink, Feature, Scenario } from "../../server/parser";
// A tool whose links are the plugin's: the chip and the field it brings for
// them, and what reads, checks and writes such a link.
export type { FeatureLinkChipProps, LinkProgram, ScenarioLinkFieldProps } from "../client/linkPrograms";
export { featurePluginRecord, linkOfProgram, withLinkOfProgram } from "../../server/programLinks";
export type { FeaturePluginRecord } from "../../server/programLinks";
export { formatExternalLink, isExternalLink } from "../../server/parser";
export { externalLinkLabel } from "../../frontend/externallinks";
// The ⋯ menu of a folder in the Specs tree.
export type {
  FolderAction,
  FolderActionContext,
  FolderActionFeature,
} from "../client/folderActions";
// The Markdown editor's images: a tool that draws one or changes one in the
// text. Its pane is a dialog that asks before it throws work away.
export type {
  ImageTool,
  ImageToolOffer,
  ImageToolOpen,
  ImageToolPaneProps,
  ImageToolResult,
  ToolImage,
} from "../client/imageTools";
export { useModalPrompts } from "../../frontend/ModalPrompts";
// The shell's own places, for a plugin with no tab (the Pomodoro): parts of
// the sidebar and the rail, commands with a key or a palette entry, and text
// in front of the window title.
export type { ShellApp, ShellWidget, ShellWidgetProps } from "../client/shellWidgets";
export type { ShellCommand } from "../client/commands";
export type { TitlePrefix } from "../client/titlePrefix";
// Publishing a feature to Confluence from a plugin's dialog: the Confluence
// plugin's own, and qTest's "Publish to Wiki & qTest…", the same way.
export {
  ConfluenceConflictNotice,
  SCOPES as CONFLUENCE_PUBLISH_SCOPES,
  parentUrlProblem as confluenceParentUrlProblem,
  postConfluencePublish,
} from "../../frontend/confluencePublish";
export type {
  ConfluenceConflict,
  ConfluencePublishResult,
  PublishOutcome as ConfluencePublishOutcome,
  PublishScope,
} from "../../frontend/confluencePublish";
export { fetchConfluenceTokens } from "../../frontend/confluencePublish";
export type { ConfluenceWiki } from "../../frontend/confluencePublish";
// Confluence's urls, kept in the core because the import's source list reads
// them (the Confluence plugin's token form normalizes a wiki with them).
export { normalizeConfluenceBase } from "../../server/confluenceUrl";
// A file a plugin's route answered, handed to the browser to save, and a
// time as the dialogs write it.
export { dispositionFileName, saveBlob } from "../../frontend/saveFile";
export { whenText } from "../../frontend/FailureDetails";
// Why the open data folder cannot be edited, or null: its remote turned this
// computer down.
export { useRepoReadOnly } from "../../frontend/repoReadOnly";
// Jira's urls, kept in the core because ticket links and the import's source
// list read them (the Jira plugin's token form normalizes a site with them).
export { normalizeJiraBase } from "../../server/jiraUrl";
// An import of specifications from a plugin's dialog (the import-specs
// plugin): the agent and model fields an import an agent drafts shows, the
// agents and their models off the state payload, and the urls of the sites
// it reads — Jira's, Confluence's and Aha!'s, kept in the core because links
// read them.
export { modelProblem, oneShotAgents, useAgentPick } from "../../frontend/ai";
export type { AgentPick } from "../../frontend/ai";
export { ModelSelect, agentModelsOf } from "../../frontend/AgentModels";
export type { AgentModels, ModelRow } from "../../frontend/AgentModels";
export { agentsFromState } from "../../frontend/agentChat";
export { parseJiraIssueUrl, sameJiraBase } from "../../server/jiraUrl";
export {
  parseParentPageUrl as parseConfluencePageUrl,
  sameBase as sameConfluenceBase,
} from "../../server/confluenceUrl";
export type { ParentPageRef } from "../../server/confluenceUrl";
export { normalizeAhaBase, parseAhaRecordUrl, parseAhaRef, sameAhaBase } from "../../server/ahaUrl";
export type { AhaRecordKind, AhaRecordRef } from "../../server/ahaUrl";
// The pause between a plugin's calls to a site: what a Settings field saves
// for what was typed, held to the range a pause may be.
export { MAX_PAUSE_SECONDS, pauseSecondsFromDraft } from "../../server/callPause";
// A tab with a list, an editor and a pane of its own (the `tests` plugin):
// the Markdown editor, the sidebar's sections and rows, a popover, the status
// glyphs, how typed text is saved, a link to share, and the urls of a feature
// and its scenarios.
export { MarkdownEditor } from "../../frontend/MarkdownEditor";
export { Popover } from "../../frontend/Popover";
export { ProgressRing, StatusIcon } from "../../frontend/StatusIcon";
export { SectionAction, SidebarSection } from "../../frontend/SidebarSection";
export { SidebarRow } from "../../frontend/SidebarRow";
export { listKeyDown, useRevealActive } from "../../frontend/sidebarList";
export { isTypingTarget } from "../../frontend/shortcuts";
export { shareUrl } from "../../frontend/shareLink";
export { useSpellCheck } from "../../frontend/spellCheckPref";
export { pushHint, useSyncProblem } from "../../frontend/syncProblem";
export { formatWhen } from "../../frontend/formatWhen";
export { SPECS_FOLDER, scenarioPath } from "../../frontend/route";
export { cleanLine, cleanText } from "../../server/text";
export type {
  CasePriority,
  CaseResult,
  ResultStatus,
  SpecRef,
  TestCase,
  TestPlan,
  TestPlanExecution,
} from "../../server/automerge/schema";
// The tab of a plugin that shows one of the app's folders of markdown pages
// (the `roadmap` plugin): the page list, the editor, the palette's search and
// the store behind them, from what the tab is called and what its pages can
// do. The other half is `pageFolderHost` of `@specdriven/host`.
export { pageFolderClient } from "../builtin/shared/page-folder/client";
export type { PageFolderClientOptions } from "../builtin/shared/page-folder/client";
export type { PageTab as PageFolderTab } from "../../frontend/pages/pages";
// What the `tasks` plugin adds to its pages: a chip in a page's header, the
// page's markdown read and written with its metadata lines, and how an
// estimate of a page's time is written on it.
export type { PageChipProps } from "../../frontend/pages/PagesPane";
export { parsePage as parseFolderPage, serializePage as serializeFolderPage } from "../../server/parser";
export type { MarkdownPage as FolderPage } from "../../server/parser";
export { formatEstimate, parseEstimate } from "../../server/estimate";
// What the Issues plugin adds to the above: markdown rendered as the preview
// renders it, and the repository its issues are of.
export { renderMarkdown } from "../../frontend/markdown";
export type { GitHubRepo } from "../../server/repo";
