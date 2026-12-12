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
  RouteRegistry,
  SearchScopes,
  SessionContributor,
  SessionParts,
  ShellPaths,
  SyncHooks,
} from "../host/services";
export type { SearchSource } from "../../server/search";
// Features as the editor saves them, the links they carry, and what an
// integration that publishes a feature elsewhere reuses (qTest's plugin):
// Confluence's anchors and escaping, a Jira issue's key, what a failed call
// to a site answered, and the per-site token stores.
export { readFeatureView, saveFeature, saveQtestModule } from "../../server/features";
export type { FeatureView } from "../../server/features";
export { QTEST_PROGRAM, scenarioNumbers, serializeFeature } from "../../server/parser";
export type { ExternalLink, Feature, QtestModule, Scenario } from "../../server/parser";
export { escapeXml, isPublishScope } from "../../server/confluenceStorage";
export type { PublishScope } from "../../server/confluenceStorage";
export { scenarioAnchorUrl } from "../../server/confluenceUrl";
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
export {
  moduleIdFromUrl,
  moduleWebUrl,
  normalizeQtestBase,
  onQtestBase,
  parseModuleUrl,
  requirementWebUrl,
  sameQtestBase,
  testCaseIdFromUrl,
  testCaseWebUrl,
} from "../../server/qtestUrl";
export type { ModuleRef } from "../../server/qtestUrl";
export { siteTokens } from "../../server/siteTokens";
export type { SiteTokenFunctions } from "../../server/siteTokens";
export type { SiteTokenBackend, SiteTokenKind, SiteTokenRecord } from "../../server/siteTokenModel";
export type { SessionSection } from "../../server/agent";
// The pause between a plugin's calls to a site that counts them (Confluence
// publishing in the core, the Jira plugin's reads): what a stored pause may
// be, and how long a call waits given when the site's last one ended.
export {
  MAX_CONFLUENCE_PAUSE_SECONDS as MAX_PAUSE_SECONDS,
  isConfluencePauseSeconds as isPauseSeconds,
  pauseBefore,
} from "../../server/confluencePause";
