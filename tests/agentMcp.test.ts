// Automates specs/agents/mcp-server-for-specs.feature.md "An agent session
// gets the specs server" on the core's side (src/server/agentMcp.ts): the
// specs server for a session started in a spec folder, on that folder and
// no other, none for a code repository opened on its own, none in the demo
// or hosted app, and a read-only folder said in the server's environment.

import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeSettings } from "../src/server/settingsFormat";
import { normalizeSpecsMcp } from "../src/server/settingsModel";
import { agentMcpServers, setSpecsMcpLauncher, setSpecsMcpReadOnly } from "../src/server/agentMcp";

let home: string;
const realHome = process.env.SPECDRIVEN_HOME;
const realRoot = process.env.SPECDRIVEN_ROOT;
const ENV = ["DEMO_MODE", "SPECDRIVEN_HOSTED", "SPECDRIVEN_READONLY"] as const;
const realEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

/** A spec folder as the app keeps one: its `.specdriven` folder and a `specs` folder of feature files. */
async function specFolder(name = "specs-acme"): Promise<string> {
  const dir = join(home, name);
  await mkdir(join(dir, ".specdriven"), { recursive: true });
  await mkdir(join(dir, "specs", "billing"), { recursive: true });
  await writeFile(join(dir, "specs", "billing", "dunning.feature.md"), "# Dunning\n");
  return dir;
}

/** Write the settings file SPECDRIVEN_ROOT points agentMcpServers() at. */
async function writeSettings(state: Record<string, unknown>): Promise<void> {
  await mkdir(join(home, ".specdriven"), { recursive: true });
  await writeFile(join(home, ".specdriven", "settings.yaml"), serializeSettings(state));
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "specdriven-agent-mcp-"));
  process.env.SPECDRIVEN_HOME = home;
  process.env.SPECDRIVEN_ROOT = home;
  for (const k of ENV) delete process.env[k];
  // The specs server on for these tests; the off cases are tests of their own.
  await writeSettings({ specsMcp: true });
  // The remote is not asked in these tests; the read-only cases say so themselves.
  setSpecsMcpReadOnly(async () => false);
});

afterEach(async () => {
  setSpecsMcpLauncher(null);
  setSpecsMcpReadOnly(null);
  if (realHome === undefined) delete process.env.SPECDRIVEN_HOME;
  else process.env.SPECDRIVEN_HOME = realHome;
  if (realRoot === undefined) delete process.env.SPECDRIVEN_ROOT;
  else process.env.SPECDRIVEN_ROOT = realRoot;
  for (const k of ENV) {
    if (realEnv[k] === undefined) delete process.env[k];
    else process.env[k] = realEnv[k]!;
  }
  await rm(home, { recursive: true, force: true });
});

test("a session started in a spec folder is handed the specs server, on that folder", async () => {
  const dir = await specFolder();
  const servers = await agentMcpServers(dir);
  expect(servers).toHaveLength(1);
  const [s] = servers;
  expect(s!.name).toBe("specdriven-specs");
  expect(s!.command).toBe(process.execPath);
  expect(s!.args).toHaveLength(2);
  expect(s!.args[0]).toEndWith(join("src", "mcp", "specs.ts"));
  // The folder the session was started for, and no other.
  expect(s!.args[1]).toBe(dir);
  expect(s!.env).toEqual({});
  const other = await specFolder("specs-other");
  expect((await agentMcpServers(other))[0]!.args[1]).toBe(other);
});

test("a session with no spec folder gets no specs server", async () => {
  expect(await agentMcpServers()).toEqual([]);
  expect(await agentMcpServers(null)).toEqual([]);
  expect(await agentMcpServers(join(home, "gone"))).toEqual([]);
  // A code repository opened on its own: the app's folder, no specs of its own.
  const code = join(home, "billing-service");
  await mkdir(join(code, ".specdriven"), { recursive: true });
  await mkdir(join(code, "src"), { recursive: true });
  expect(await agentMcpServers(code)).toEqual([]);
  // A folder of feature files the app never opened as a spec folder.
  const loose = join(home, "loose");
  await mkdir(join(loose, "specs"), { recursive: true });
  expect(await agentMcpServers(loose)).toEqual([]);
});

test("the demo and the hosted app hand out no specs server", async () => {
  const dir = await specFolder();
  process.env.DEMO_MODE = "1";
  expect(await agentMcpServers(dir)).toEqual([]);
  delete process.env.DEMO_MODE;
  process.env.SPECDRIVEN_HOSTED = "1";
  expect(await agentMcpServers(dir)).toEqual([]);
});

test("the desktop app says how to run the specs server from its bundle", async () => {
  const dir = await specFolder();
  setSpecsMcpLauncher(() => ({ command: "/Applications/SpecDriven.app/Contents/MacOS/SpecDriven", args: ["/bundle/mcp/specs.js"], env: { ELECTRON_RUN_AS_NODE: "1" } }));
  expect(await agentMcpServers(dir)).toEqual([
    {
      name: "specdriven-specs",
      command: "/Applications/SpecDriven.app/Contents/MacOS/SpecDriven",
      args: ["/bundle/mcp/specs.js", dir],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    },
  ]);
});

test("a spec folder the user cannot push to is said read-only to its specs server", async () => {
  const dir = await specFolder();
  const other = await specFolder("specs-other");
  setSpecsMcpReadOnly(async (folder) => folder === dir);
  expect((await agentMcpServers(dir))[0]!.env).toEqual({ SPECDRIVEN_SPECS_READONLY: "1" });
  expect((await agentMcpServers(other))[0]!.env).toEqual({});
});

test("the read-only app says every spec folder read-only to its specs server", async () => {
  const dir = await specFolder();
  setSpecsMcpReadOnly(null);
  process.env.SPECDRIVEN_READONLY = "1";
  expect((await agentMcpServers(dir))[0]!.env).toEqual({ SPECDRIVEN_SPECS_READONLY: "1" });
});

test("the specs server is off until it is switched on in Settings", async () => {
  const dir = await specFolder();
  // Absent from Settings, the default: no server.
  await writeSettings({});
  expect(await agentMcpServers(dir)).toEqual([]);
  await writeSettings({ specsMcp: false });
  expect(await agentMcpServers(dir)).toEqual([]);
  await writeSettings({ specsMcp: true });
  expect((await agentMcpServers(dir)).map((s) => s.name)).toEqual(["specdriven-specs"]);
});

test("Confluence on, with a wiki token saved, brings no server of its own", async () => {
  // The app had a Confluence server until 0.1.327; an old settings file still has the switch, and a token may be kept.
  await writeSettings({ confluenceEnabled: true });
  await writeFile(join(home, "confluence-tokens.json"), JSON.stringify([{ base: "https://wiki.acme.com", token: "pat", user: "me" }]));
  expect(await agentMcpServers(await specFolder())).toEqual([]);
});

test("the specs server setting is off unless explicitly true", () => {
  expect(normalizeSpecsMcp(undefined)).toBe(false);
  expect(normalizeSpecsMcp("yes")).toBe(false);
  expect(normalizeSpecsMcp(1)).toBe(false);
  expect(normalizeSpecsMcp(false)).toBe(false);
  expect(normalizeSpecsMcp(true)).toBe(true);
});
