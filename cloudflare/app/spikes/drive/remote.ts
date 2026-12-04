// A git remote on this machine for the spike drivers: bare repositories
// filled from a folder, served over smart HTTP by the app's own test helper
// (tests/helpers/gitHttpServer.ts), which needs the `git` binary.

import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "../../../..");
export const SPECS_DIR = process.env.SPIKE_SPECS_DIR ?? resolve(ROOT, "../specs-specdriven");

export const work = mkdtempSync(join(tmpdir(), "spike-git-"));
export const remotes = join(work, "remotes");
mkdirSync(remotes);

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Driver",
  GIT_AUTHOR_EMAIL: "driver@example.com",
  GIT_COMMITTER_NAME: "Driver",
  GIT_COMMITTER_EMAIL: "driver@example.com",
};

export function git(cwd: string, ...args: string[]): string {
  const res = Bun.spawnSync(["git", ...args], { cwd, env: GIT_ENV });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} in ${cwd}: ${res.stderr.toString()}`);
  return res.stdout.toString().trim();
}

/** A bare repository under the served root, filled from a folder's files as one commit. */
export function publish(name: string, fill: (tree: string) => void): void {
  const tree = join(work, `${name}-seed`);
  mkdirSync(tree);
  git(tree, "init", "-q", "-b", "main");
  fill(tree);
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "Initial data");
  const bare = join(remotes, `${name}.git`);
  git(work, "clone", "-q", "--bare", tree, bare);
  git(bare, "config", "http.receivepack", "true");
}

export function copyTree(from: string, to: string): void {
  cpSync(from, to, { recursive: true, filter: (path) => !path.endsWith("/.git") });
}

export interface Step {
  step: string;
  exitCode: number;
  ms: number;
  stdout: string;
  stderr: string;
}

export function failed(steps: Step[]): Step | undefined {
  return steps.find((step) => step.exitCode !== 0);
}
