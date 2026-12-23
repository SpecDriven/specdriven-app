// Nested package copies the lockfile does not name. `bun install` leaves a
// copy an older lockfile put under `node_modules/<a>/node_modules/<b>`, and a
// worktree made from a checkout's node_modules inherits them. A package that
// must load once then loads twice: a grammar with a @lezer/highlight of its
// own colours nothing, two automerge-repo copies split the Repo from its
// network adapter. The preload removes them before any test runs
// (tests/helpers/preload.ts), so a stale folder no longer fails tests that the
// change under test never touched; tests/dependencyDedupe.test.ts checks it.

import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/** The places a lockfile puts packages: `name`, or `outer/inner` for a nested copy. */
export function lockedPlaces(lock: string): Set<string> {
  const places = new Set<string>();
  for (const m of lock.matchAll(/^ {4}"([^"]+)": \[/gm)) places.add(m[1]!);
  return places;
}

/** The packages in a node_modules folder: `name` and `@scope/name`. */
function packagesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    if (entry.startsWith(".")) return [];
    if (!entry.startsWith("@")) return [entry];
    return readdirSync(join(dir, entry)).map((scoped) => `${entry}/${scoped}`);
  });
}

/**
 * The nested copies under `root`'s node_modules that its bun.lock does not
 * name, as paths below node_modules. None when there is no lockfile, or one
 * this cannot read: nothing is called stale on a guess.
 */
export function staleNestedModules(root: string): string[] {
  const lockFile = join(root, "bun.lock");
  if (!existsSync(lockFile)) return [];
  const places = lockedPlaces(readFileSync(lockFile, "utf8"));
  if (places.size === 0) return [];
  const nodeModules = join(root, "node_modules");
  const stale: string[] = [];
  for (const outer of packagesIn(nodeModules)) {
    for (const inner of packagesIn(join(nodeModules, outer, "node_modules"))) {
      const copy = join(outer, "node_modules", inner);
      if (!places.has(`${outer}/${inner}`) && existsSync(join(nodeModules, copy, "package.json"))) stale.push(copy);
    }
  }
  return stale;
}

/** Remove them, and say which went. */
export function removeStaleNestedModules(root: string): string[] {
  const stale = staleNestedModules(root);
  for (const copy of stale) rmSync(join(root, "node_modules", copy), { recursive: true, force: true });
  return stale;
}
