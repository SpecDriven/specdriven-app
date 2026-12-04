// Spike A: just-git inside a Durable Object, working tree and `.git` both in
// the object's SQLite file store, talking smart HTTP over the Worker's fetch.

import { createGit } from "just-git";
import { gitFileSystem, type SqlFiles } from "./sqlFs";

export interface StepResult {
  step: string;
  exitCode: number;
  ms: number;
  stdout: string;
  stderr: string;
}

const IDENTITY = { name: "Spike", email: "spike@users.noreply.github.com", locked: true };

function clip(text: string): string {
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

export class GitSpike {
  readonly #files: SqlFiles;

  constructor(files: SqlFiles) {
    this.#files = files;
  }

  /** One git command in the store, as src/server/git/js.ts runs one on disk. */
  async run(cwd: string, args: string[]): Promise<StepResult> {
    const fs = gitFileSystem(this.#files);
    const git = createGit({ fs, identity: IDENTITY, credentials: () => null });
    const started = Date.now();
    try {
      const res = await git.execute(args, { fs, cwd, env: new Map<string, string>(), stdin: "" } as never);
      return {
        step: `git ${args.join(" ")}`,
        exitCode: res.exitCode,
        ms: Date.now() - started,
        stdout: clip(res.stdout),
        stderr: clip(res.stderr),
      };
    } catch (error) {
      return {
        step: `git ${args.join(" ")}`,
        exitCode: -1,
        ms: Date.now() - started,
        stdout: "",
        stderr: clip(error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error)),
      };
    }
  }

  async clone(remote: string, depth: number | null): Promise<StepResult[]> {
    this.#files.remove("/repo", { recursive: true, force: true });
    const args = depth ? ["clone", "--depth", String(depth), remote, "repo"] : ["clone", remote, "repo"];
    return [await this.run("/", args), await this.run("/repo", ["log", "--oneline", "-3"])];
  }

  /** An edit as the app makes one: files change in the tree, then add, commit, push. */
  async commitAndPush(note: string): Promise<StepResult[]> {
    const text = new TextEncoder().encode(`# Spike\n\n${note}\n`);
    this.#files.mkdir("/repo/notebook", true);
    this.#files.write(`/repo/notebook/spike-${note}.md`, text);
    const steps: StepResult[] = [];
    for (const args of [
      ["status", "--porcelain"],
      ["add", "-A"],
      ["commit", "-m", `Spike edit ${note}`],
      ["push", "origin", "HEAD"],
      ["status", "--porcelain"],
    ]) {
      steps.push(await this.run("/repo", args));
    }
    return steps;
  }

  /** What someone else pushed, brought in: fetch and merge. */
  async pull(): Promise<StepResult[]> {
    return [await this.run("/repo", ["pull", "--no-rebase"]), await this.run("/repo", ["log", "--oneline", "-3"])];
  }
}
