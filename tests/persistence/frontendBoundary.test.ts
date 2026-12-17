// Effect and the services built on it stay on the server. The browser
// bundle is built from src/index.html's entry; nothing it imports for its
// value — directly or through another module — may be `effect`, an
// `@effect/*` package, or a file under src/server/persistence,
// src/server/sync or src/server/effect. A type-only import is erased before
// bundling and does not count.
//
// The Promise facades (fsx.ts, automerge/store.ts, state.ts, tokenStore.ts,
// secrets.ts, siteTokens.ts and the per-site token files, run.ts,
// git/index.ts, reload.ts, shutdown.ts) run on Effect, so one of them
// reaching the frontend would carry the whole runtime into the page; this
// walk names the chain if it ever happens.
//
// The specs MCP server (src/mcp/specs.ts) is a bundle of its own that the
// desktop app starts beside an agent session. It reads the spec folder's
// files with the app's own parser and nothing of its storage, so it stays
// clear of the storage core too.

import { expect, test } from "bun:test";
import { join } from "node:path";
import { chain, effectReached, reachableFrom, ROOT } from "../helpers/importWalk";

const ENTRY = join(ROOT, "src/frontend/main.tsx");

test("the browser bundle reaches neither Effect nor the storage core", () => {
  const { cameFrom, packages } = reachableFrom(ENTRY);
  // The walk really followed the app: the entry leads to shared server modules.
  expect(cameFrom.size).toBeGreaterThan(100);
  expect(cameFrom.has(join(ROOT, "src/server/parser.ts"))).toBe(true);
  expect(packages.has("react")).toBe(true);

  expect(effectReached({ cameFrom, packages })).toEqual([]);

  const facades = [
    "fsx.ts",
    "state.ts",
    "automerge/store.ts",
    "tokenStore.ts",
    "secrets.ts",
    "siteTokens.ts",
    "ahaTokens.ts",
    "run.ts",
    "git/index.ts",
    "reload.ts",
    "shutdown.ts",
  ]
    .map((name) => join(ROOT, "src/server", name))
    .filter((file) => cameFrom.has(file))
    .map((file) => chain(cameFrom, file));
  expect(facades).toEqual([]);
});

test("the specs MCP server reaches neither Effect nor the storage core", () => {
  const reached = reachableFrom(join(ROOT, "src/mcp/specs.ts"));
  // The walk really followed the server: it parses feature files and searches them as the app does.
  expect(reached.cameFrom.has(join(ROOT, "src/server/parser.ts"))).toBe(true);
  expect(reached.cameFrom.has(join(ROOT, "src/server/searchText.ts"))).toBe(true);
  expect(reached.cameFrom.has(join(ROOT, "src/mcp/specsStore.ts"))).toBe(true);
  expect(effectReached(reached)).toEqual([]);
  // Nothing that opens the folder's documents: the app beside it owns them.
  const core = ["fsx.ts", "features.ts", "members.ts", "search.ts", "pages.ts", "agentsFile.ts", "state.ts"].filter((f) =>
    reached.cameFrom.has(join(ROOT, "src/server", f)),
  );
  expect(core).toEqual([]);
});
