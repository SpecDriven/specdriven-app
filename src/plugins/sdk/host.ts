// What a plugin's host half imports as `@specdriven/host`
// (roadmap/plugin-architecture.md "Package shape"): the app's own helpers,
// so a plugin that keeps files in the data repo reads, writes, commits and
// keeps Automerge documents exactly as the core does — the same store, the
// same git engine, the same logger. The build points the specifier at a
// shim over what the loader publishes (src/plugins/host/build.ts), so the
// plugin shares these modules instead of bundling copies; Automerge above
// all, whose documents would not cross between two copies. Types the
// services use come along for authors typing against them.

export * as A from "@automerge/automerge";
export { json } from "../../server/http";
export type { Handler, Params } from "../../server/http";
export {
  createFileDoc,
  fileDocDirRel,
  hasFileDoc,
  listFileDocs,
  loadFileDoc,
  newFileDoc,
  removeFileDoc,
  saveFileDoc,
} from "../../server/automerge/store";
export type { LoadedDoc } from "../../server/automerge/store";
export { createFeature } from "../../server/features";
export { fileExists, readTextFile, writeTextFile } from "../../server/fsx";
export { commitAndPush, removeAndPush } from "../../server/git";
export { slugify, titleFromFileName } from "../../server/parser";
export { run, which } from "../../server/run";
export type { RunOptions, RunResult } from "../../server/run";
export { sessionWorkDir } from "../../server/agent";
export { jsonlReader } from "../../server/jsonl";
export { isDemoMode } from "../../server/demoMode";
export { HOSTED_REFUSAL, isHostedMode } from "../../server/hostedMode";
export type { SecretRecord, SecretStore } from "../../server/secrets";
export type { PluginSettings } from "../host/pluginSettings";
export type { HostConfig } from "../host/loader";
export type { PluginManifest } from "../manifest";
export { AgentError, agents } from "../host/agents";
export type {
  AgentHost,
  AgentMcpAdmin,
  AgentMcpContext,
  AgentProvider,
  AgentReadyInfo,
  AgentReconnect,
  AgentRegistry,
  AgentSession,
  AgentStartOptions,
  OneShotRequest,
  OneShotResult,
  PermissionDecision,
  PermissionOutcome,
  PermissionRequest,
} from "../host/agents";
// The AI service (specs/agents/ai-service.feature.md): a plugin declares
// what it asks a model for and asks its handle; which model answers is set
// once, in Settings → AI.
export { AiError, ai } from "../host/ai";
export type {
  AiBackend,
  AiCompleteRequest,
  AiCompleteResult,
  AiHandle,
  AiModel,
  AiService,
  AiStatus,
  AiUseSpec,
} from "../host/ai";
// A chat turn asked with the caller's tools (`AiHandle.turn`), and the
// failure a model's own server answers with.
export { AiModelError } from "../host/aiModels/types";
export type { AiMessage, AiTool, AiToolCall, AiTurnEvent, AiTurnRequest } from "../host/aiModels/types";
export { agentConnection, agentOfConnection, agentPick, endpointConnection, isEndpointConnection } from "../../server/aiTypes";
export type {
  AiConnectionInfo,
  AiDescription,
  AiEndpointCheck,
  AiEndpointDraft,
  AiEndpointInfo,
  AiEndpointKind,
  AiNeed,
  AiPatch,
  AiPick,
  AiServerAccess,
  AiUseInfo,
} from "../../server/aiTypes";
export type {
  AgentCapabilities,
  AgentChoices,
  AgentConnection,
  AgentDefaultsPatch,
  AgentDescriptor,
  AgentImage,
  AgentMcpServer,
  AgentModelOption,
  EffortLevel,
  AgentOffer,
  AgentOutput,
  AssistantBlock,
  ChatAccount,
  ChatAgent,
  ChatContextUsage,
  ChatEventBody,
  ChatMcpServer,
  ChatStatus,
  ContextDetail,
  ContextItem,
  ContextSlice,
  ImageMediaType,
  AgentMcpList,
  McpManageCapability,
  McpScope,
  McpServerAction,
  McpServerDetail,
  McpServerDraft,
  McpServerStatus,
  McpSignIn,
  McpToolInfo,
  McpTransport,
  NoteCode,
  PermissionMode,
  PermissionSuggestion,
  SlashCommandInfo,
} from "../../server/agentTypes";
export { EFFORT_LEVELS, normalizeEffort, normalizeModel, normalizePermissionMode } from "../../server/agentTypes";
export { getLogger, withSpan } from "../../server/telemetry";
export type { Context, Disposer, Plugin } from "../kernel";
export type {
  DataAccess,
  ImportReader,
  ImportReaders,
  LinkClaims,
  LinkProgramClaim,
  RouteRegistry,
  SearchScopes,
  SessionContributor,
  SessionParts,
  ShellPaths,
  SyncHooks,
} from "../host/services";
export type { SearchSource } from "../../server/search";
// Features as the editor saves them, the links they carry, and what an
// integration that publishes a feature elsewhere reuses:
// Confluence's anchors and escaping, a Jira issue's key, what a failed call
// to a site answered, and the per-site token stores.
export { readFeatureView, saveFeature } from "../../server/features";
// The link a feature or a scenario holds under a tool's name, and the record
// a plugin keeps on a feature: read and written through these, so a plugin
// does not know which field of the document they are in.
export { featurePluginRecord, linkOfProgram, withLinkOfProgram } from "../../server/programLinks";
export type { FeaturePluginRecord } from "../../server/programLinks";
export { saveFeaturePluginRecord } from "../../server/features";
// What an import of specifications needs of the app (the import-specs
// plugin): the readers a window's folder may reach, names fit for headings,
// the Jira issues a feature names as its tickets, the Aha! records it links
// and the switch that shows them, and an Office file's parts.
export { pluginGate } from "../host/gate";
export type { PluginGate } from "../host/services";
export { cleanName as cleanSpecName } from "../../server/specName";
export { MAX_FEATURE_TICKETS, dedupeTicketLinks, formatExternalLink } from "../../server/parser";
export type { ResourceLink } from "../../server/parser";
export { saveResourceLinks } from "../../server/features";
export { switchOnAhaLinks } from "../../server/ahaLinksSetting";
export { ahaRecordUrl, normalizeAhaBase, parseAhaRecordUrl, parseAhaRef, sameAhaBase } from "../../server/ahaUrl";
export type { AhaRecordKind, AhaRecordRef } from "../../server/ahaUrl";
export { unzip as unzipEntries } from "../host/zip";
export type { ZipLimits } from "../host/zip";
export type { FeatureView } from "../../server/features";
export { scenarioNumbers, serializeFeature } from "../../server/parser";
export type { ExternalLink, Feature, Scenario } from "../../server/parser";
export { escapeXml, isPublishScope } from "../../server/publishText";
export type { PublishScope } from "../../server/publishText";
export { scenarioAnchorUrl } from "../../server/confluenceUrl";
// What publishing a feature as a page needs of the app (the Confluence
// plugin): a wiki's urls, kept in the core because the import's source list
// and the page links read them; the features and the images they embed as
// stored; the reading of their markdown the preview uses, so a page says the
// same; and a folder's pages as one zip.
export {
  normalizeConfluenceBase,
  onBase as onConfluenceBase,
  parseParentPageUrl as parseConfluencePageUrl,
  sameBase as sameConfluenceBase,
} from "../../server/confluenceUrl";
export type { ParentPageRef } from "../../server/confluenceUrl";
export { listFeatures, saveConfluencePage } from "../../server/features";
export { CONFLUENCE_PROGRAM, parseTestRef } from "../../server/parser";
export { currentImageName, imageMime, readImage, storedImageName } from "../../server/images";
export { scenarioPolarityOn } from "../../server/polaritySetting";
export * as markdownSyntax from "../../frontend/markdownSyntax";
export { renderTestInEditor } from "../../frontend/testref";
export { webLinkEnd } from "../../frontend/weblinks";
export { zipEntries } from "../host/zip";
export type { ZipEntry } from "../host/zip";
export {
  isJiraIssueKey,
  jiraIssueUrl,
  normalizeJiraBase,
  parseJiraIssueUrl,
  sameJiraBase,
} from "../../server/jiraUrl";
// What a site answered as HTML — a Jira issue's rendered fields — as the
// markdown the editor reads (the Jira plugin's import reader).
export { htmlToMarkdown } from "../../server/html";
export { BODY_EXCERPT_CHARS, bodyExcerpt, failureAttributes } from "../../server/httpFailure";
export type { FailureDetails } from "../../server/httpFailure";
export { siteTokens } from "../../server/siteTokens";
export type { SiteTokenFunctions } from "../../server/siteTokens";
export type { SiteTokenBackend, SiteTokenKind, SiteTokenRecord } from "../../server/siteTokenModel";
export type { SessionSection } from "../../server/agent";
// The pause between a plugin's calls to a site that counts them (Confluence
// publishing, the Jira plugin's reads): what a stored pause may
// be, and how long a call waits given when the site's last one ended.
export { MAX_PAUSE_SECONDS, isPauseSeconds, pauseBefore } from "../../server/callPause";
// What the test management needs of the app (the `tests` plugin): its one
// document per data folder, whose shape and place in the store stay the
// core's, since the sync merges it and /data shows it; how typed text is
// saved; a request's JSON object; and who is signed in.
export { createTestingDoc, loadTestingDoc, newTestingDoc, saveTestingDoc } from "../../server/automerge/store";
export { CASE_PRIORITIES, RESULT_STATUSES } from "../../server/automerge/schema";
export type {
  CasePriority,
  CaseResult,
  ResultStatus,
  SpecRef,
  TestCase,
  TestPlan,
  TestPlanExecution,
  TestingDoc,
} from "../../server/automerge/schema";
export { cleanLine, cleanText } from "../../server/text";
export { bodyOf as requestBody } from "../../server/http";
export { getCurrentUser } from "../../server/user";
export type { CurrentUser } from "../../server/user";
// A plugin that shows one of the app's folders of markdown pages (the
// `roadmap` plugin): its whole host half, by the folder's name. The pages,
// their documents and what a folder can do stay the core's, since the sync,
// the search and the commit messages know them; Notebook is built on the
// same code.
export { pageFolderHost } from "../builtin/shared/page-folder/host";
export type {
  AddRoute as AddPageRoute,
  DirHandler as PageRouteHandler,
  PageFolderHostOptions,
} from "../builtin/shared/page-folder/host";
// What the `tasks` plugin needs of a page beside its routes: the page as
// stored, by its folder, its markdown read with the metadata lines, and the
// most an estimate of its time may be.
export { pageFolderNamed, readPage as readFolderPage } from "../../server/pages";
export { parsePage as parseFolderPage } from "../../server/parser";
export type { MarkdownPage as FolderPage } from "../../server/parser";
export { MAX_ESTIMATE_MINUTES } from "../../server/estimate";
// GitHub as the signed-in user (the Issues plugin): the repository a data
// folder's code repo pushes to, one JSON call to that host's API with the
// user's token, the refusal it throws, and the app-stored images a text
// names, which GitHub cannot reach where they are.
export { GitHubError, githubApi, readIssuesRepo } from "../../server/issues";
export type { GitHubRepo } from "../../server/issues";
export { IMAGES_ROUTE, referencedImageNames } from "../../server/images";
