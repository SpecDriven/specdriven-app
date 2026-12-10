// The MCP servers the core asks an agent to start beside itself
// (specs/agents/agent-plugins.feature.md): the specs server (src/mcp/specs.ts,
// specs/agents/mcp-server-for-specs.feature.md "An agent session gets the
// specs server"), for a session started in a spec folder once it is
// switched on in Settings, and the
// Confluence server (src/mcp/confluence.ts, specs/external-links/confluence-
// wiki.feature.md "An agent session can read the wiki"), offered while
// Confluence is switched on in Settings and a wiki token is saved. The
// provider runs the command however its agent takes MCP servers; the core
// only says what to run, on which folder, and where the tokens are.
//
// The web server points each command at its own source and the Confluence
// server at its own token file. The desktop app, which keeps tokens
// OS-encrypted and runs no bun, sets all three (src/electron/main.ts): its
// bundle run as node, and a 0600 file it writes while it runs.

import { fileURLToPath } from "node:url";
import type { AgentMcpServer } from "./agentTypes";
import { confluenceTokenPath, listConfluenceTokens } from "./confluenceTokens";
import { isDemoMode } from "./demoMode";
import { directoryExists } from "./fsx";
import { readOnlyReason, writeAccessOf } from "./git";
import { isHostedMode } from "./hostedMode";
import { getAppRoot } from "./paths";
import { isReadOnlyMode } from "./readOnlyMode";
import { normalizeConfluenceEnabled, normalizeSpecsMcp, readState } from "./state";
import { CONFLUENCE_MCP_SERVER, CONFLUENCE_TOKENS_FILE_ENV } from "../mcp/confluenceTools";
import { isSpecFolder } from "../mcp/specsStore";
import { SPECS_MCP_SERVER, SPECS_READONLY_ENV } from "../mcp/specsTools";

/** How to start one of the app's MCP servers on this install. */
export interface McpLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

const defaultLauncher = (): McpLaunch => ({
  command: process.execPath,
  args: [fileURLToPath(new URL("../mcp/confluence.ts", import.meta.url))],
});

let launcher: () => McpLaunch = defaultLauncher;
let tokensFile: () => Promise<string> = async () => confluenceTokenPath();

/** How the Confluence server is started here; null restores `bun src/mcp/confluence.ts`. */
export function setConfluenceMcpLauncher(fn: (() => McpLaunch) | null): void {
  launcher = fn ?? defaultLauncher;
}

/** Where the server finds the tokens; null restores the app's own token file. */
export function setConfluenceMcpTokensFile(fn: (() => Promise<string>) | null): void {
  tokensFile = fn ?? (async () => confluenceTokenPath());
}

const defaultSpecsLauncher = (): McpLaunch => ({
  command: process.execPath,
  args: [fileURLToPath(new URL("../mcp/specs.ts", import.meta.url))],
});

/**
 * Whether a spec folder takes no writes: the read-only app, or a folder
 * whose remote turned this computer down (git-operations.md "a spec folder
 * that cannot be pushed to opens read only") — by the answer the app last
 * had, never waited for.
 */
const defaultSpecsReadOnly = async (dataRepo: string): Promise<boolean> =>
  isReadOnlyMode() || readOnlyReason(await writeAccessOf(dataRepo)) !== null;

let specsLauncher: () => McpLaunch = defaultSpecsLauncher;
let specsReadOnly: (dataRepo: string) => Promise<boolean> = defaultSpecsReadOnly;

/** How the specs server is started here; null restores `bun src/mcp/specs.ts`. */
export function setSpecsMcpLauncher(fn: (() => McpLaunch) | null): void {
  specsLauncher = fn ?? defaultSpecsLauncher;
}

/** Whether a spec folder is read-only; null restores the app's own answer. */
export function setSpecsMcpReadOnly(fn: ((dataRepo: string) => Promise<boolean>) | null): void {
  specsReadOnly = fn ?? defaultSpecsReadOnly;
}

/**
 * The specs server for a session started in `dataRepo`: none until it is
 * switched on in Settings (specs/agents/mcp-server-for-specs.feature.md "The
 * specs server is switched on in Settings"), and none without a spec folder
 * — a code repository opened on its own has neither the app's `.specdriven`
 * folder nor a `specs` folder of its own. The folder is the command's
 * argument; a read-only one is said in its environment.
 */
async function specsServer(dataRepo: string | null | undefined): Promise<AgentMcpServer[]> {
  if (!dataRepo || !normalizeSpecsMcp((await readState(getAppRoot())).specsMcp)) return [];
  if (!(await directoryExists(`${dataRepo}/.specdriven`)) || !(await isSpecFolder(dataRepo))) return [];
  const launch = specsLauncher();
  return [
    {
      name: SPECS_MCP_SERVER,
      command: launch.command,
      args: [...launch.args, dataRepo],
      env: { ...launch.env, ...((await specsReadOnly(dataRepo)) ? { [SPECS_READONLY_ENV]: "1" } : {}) },
    },
  ];
}

/**
 * The Confluence server: none while Confluence is switched off in Settings
 * (specs/external-links/confluence-wiki.feature.md), none without a wiki
 * token.
 */
async function confluenceServer(): Promise<AgentMcpServer[]> {
  if (!normalizeConfluenceEnabled((await readState(getAppRoot())).confluenceEnabled)) return [];
  if ((await listConfluenceTokens()).length === 0) return [];
  const launch = launcher();
  return [
    {
      name: CONFLUENCE_MCP_SERVER,
      command: launch.command,
      args: [...launch.args],
      env: { ...launch.env, [CONFLUENCE_TOKENS_FILE_ENV]: await tokensFile() },
    },
  ];
}

/**
 * The servers a session starting now in `dataRepo` should have: the specs
 * server for a spec folder, the Confluence server when a wiki can be read.
 * None in the demo or hosted app.
 */
export async function agentMcpServers(dataRepo?: string | null): Promise<AgentMcpServer[]> {
  if (isDemoMode() || isHostedMode()) return [];
  return [...(await specsServer(dataRepo)), ...(await confluenceServer())];
}
