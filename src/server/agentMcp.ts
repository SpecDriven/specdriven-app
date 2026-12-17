// The MCP servers the core asks an agent to start beside itself
// (specs/agents/agent-plugins.feature.md): the specs server (src/mcp/specs.ts,
// specs/agents/mcp-server-for-specs.feature.md "An agent session gets the
// specs server"), for a session started in a spec folder once it is
// switched on in Settings. The provider runs the command however its agent
// takes MCP servers; the core only says what to run, and on which folder.
//
// The web server points the command at its own source. The desktop app,
// which runs no bun, sets it (src/electron/main.ts): its bundle run as node.

import { fileURLToPath } from "node:url";
import type { AgentMcpServer } from "./agentTypes";
import { isDemoMode } from "./demoMode";
import { directoryExists } from "./fsx";
import { readOnlyReason, writeAccessOf } from "./git";
import { isHostedMode } from "./hostedMode";
import { getAppRoot } from "./paths";
import { isReadOnlyMode } from "./readOnlyMode";
import { normalizeSpecsMcp, readState } from "./state";
import { isSpecFolder } from "../mcp/specsStore";
import { SPECS_MCP_SERVER, SPECS_READONLY_ENV } from "../mcp/specsTools";

/** How to start the app's MCP server on this install. */
export interface McpLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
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
 * The servers a session starting now in `dataRepo` should have: the specs
 * server for a spec folder. None in the demo or hosted app.
 */
export async function agentMcpServers(dataRepo?: string | null): Promise<AgentMcpServer[]> {
  if (isDemoMode() || isHostedMode()) return [];
  return specsServer(dataRepo);
}
