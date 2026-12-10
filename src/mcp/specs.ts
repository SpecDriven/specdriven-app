// The specs MCP server as a process
// (specs/agents/mcp-server-for-specs.feature.md "An agent session gets the
// specs server", "A terminal session uses the same server"):
// `bun src/mcp/specs.ts <spec folder>`, or the bundle the desktop app runs as
// node. Speaks MCP over stdio until the agent closes it.

import "./stdoutGuard";
import { runSpecsMcpServer } from "./specsServer";

await runSpecsMcpServer();
