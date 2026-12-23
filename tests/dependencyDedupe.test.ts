// package.json `overrides` pin packages that must load as a single copy: two
// Automerge instances make netsync throw "expected instance of Automerge" (so
// every websocket test in tests/automerge/automergeNetsync.test.ts times out),
// two CodeMirror state/view copies split EditorView for tsc, and a grammar
// that loads its own @codemirror/language or @lezer/highlight parses the text
// into a tree the editor's highlighter never sees — nothing is coloured, and
// nothing fails (tests/codeLanguage.test.tsx is where it would show). bun.lock
// keeps them deduped, but `bun install` never deletes a nested copy an older
// lockfile left in node_modules. The preload removes those before a run
// (tests/helpers/staleModules.ts); this is where one that stayed shows, by
// name, instead of as a pile of unrelated timeouts.
//
// automerge-repo and its WebSocket adapter are not overridden but pinned: the
// adapter depends on one exact automerge-repo, so the two move together, and
// the sync server (cloudflare/sync-server) speaks the same protocol with the
// same version. Dependabot's group for them reaches neither a bump of one
// alone nor the sync server's folder, so that is checked here too.

import { test, expect } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json";
import syncServer from "../cloudflare/sync-server/package.json";

const nodeModules = join(import.meta.dir, "..", "node_modules");

// Every installed package directory one level down: `name` and `@scope/name`.
function installedPackages(): string[] {
  const dirs: string[] = [];
  for (const entry of readdirSync(nodeModules)) {
    if (entry.startsWith(".")) continue;
    if (!entry.startsWith("@")) {
      dirs.push(join(nodeModules, entry));
      continue;
    }
    for (const scoped of readdirSync(join(nodeModules, entry))) {
      dirs.push(join(nodeModules, entry, scoped));
    }
  }
  return dirs;
}

test("overridden packages have no stale nested copies in node_modules", () => {
  const pinned = Object.keys(pkg.overrides);
  const nested = installedPackages().flatMap((dir) =>
    pinned
      .map((name) => join(dir, "node_modules", name))
      .filter((copy) => existsSync(join(copy, "package.json"))),
  );
  const hint = "stale nested copies the preload did not remove; run `rm -rf node_modules && bun install`";
  expect(nested.map((copy) => copy.slice(nodeModules.length + 1)), hint).toEqual([]);
});

test("automerge-repo, its WebSocket adapter and the sync server are on one exact version, locked once", () => {
  const repo = "@automerge/automerge-repo";
  const version = pkg.dependencies[repo];
  expect(version).toMatch(/^\d/);
  expect(pkg.dependencies["@automerge/automerge-repo-network-websocket"]).toBe(version);
  expect(syncServer.dependencies[repo]).toBe(version);
  // A second copy shows in a lockfile as a place below another package.
  for (const dir of ["..", "../cloudflare/sync-server"]) {
    const lock = readFileSync(join(import.meta.dir, dir, "bun.lock"), "utf8");
    expect(lock.match(/^ {4}"[^"]+\/@automerge\/automerge-repo": \[/gm) ?? []).toEqual([]);
    expect(lock).toContain(`"${repo}@${version}"`);
  }
});
