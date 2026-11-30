// Where a code project's test links point (specs/app/extract-specs-from-
// code.feature.md "Test links are built by the app"): a test link is a
// GitHub `blob` url naming a line (src/server/parser.ts isTestLink,
// src/server/testName.ts parseTestUrl), so a project can have its tests
// linked when it has a repository on GitHub — github.com, or a GitHub
// Enterprise host. The url is made of that repository, its default branch,
// and the file's path from the repository's top — the project may be a
// folder inside it.
//
// The repository is found from the project's `origin` remote ("Test links
// point at GitHub Enterprise too"). One on github.com is certain. Any other
// host may be a GitHub Enterprise one — its name does not say — so the
// dialogs show what was found in a "GitHub URL" field, to be corrected, and
// hand back what the field holds.
//
// Node APIs only: this module also runs under Electron (src/server/run.ts).

import { stat } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { defaultBranch, type BranchGit } from "./defaultBranch";
import { originUrl } from "./git/origin";
import { GITHUB_COM, githubRepoOfRemoteUrl, githubRepoOfWebUrl, notGitHubUrl, type GitHubRepoUrl } from "./githubRepoUrl";
import { run } from "./run";

/** Why a project's tests cannot be linked, as the dialogs say it. */
export const NO_GITHUB_REMOTE =
  "Test links point at files on GitHub, and this project's origin remote names no repository there";

export type TestLinkBase =
  | {
      /** Everything in front of a file's path: `https://<host>/<owner>/<repo>/blob/<branch>/<prefix>`. */
      base: string;
      /** `<owner>/<repo>`, for the dialogs to name. */
      repo: string;
      branch: string;
    }
  | { base: null; problem: string };

/** What a dialog needs to offer test linking for a project: how many test files it has, and where links would point. */
export interface TestLinking {
  /** How many test files the project has. */
  files: number;
  /** `<owner>/<repo>`, where the links point; null when the app found no repository on GitHub for the project. */
  repo: string | null;
  /**
   * The project's repository is not on github.com — on a GitHub Enterprise
   * host, or nowhere the app could find — so the dialog asks for its GitHub
   * URL, starting from `url`.
   */
  askUrl?: boolean;
  /** The repository's url as the origin remote names it, when `askUrl` and the app found one. */
  url?: string;
  /** Why its tests cannot be linked, whatever the url. */
  problem?: string;
}

const systemGit: BranchGit = (cwd, args) =>
  run("git", ["-C", cwd, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

/** The top folder of the git repository `dir` is in, or null when it is in none. */
async function repoTop(dir: string): Promise<string | null> {
  for (let at = resolve(dir); ; at = dirname(at)) {
    try {
      await stat(resolve(at, ".git"));
      return at;
    } catch {
      // Not here: look one folder up.
    }
    if (dirname(at) === at) return null;
  }
}

/** A path as a url carries it: each segment escaped, so a space or a `]` never ends a `[test: … ]` token. */
const urlPath = (path: string): string => path.split("/").filter(Boolean).map(encodeURIComponent).join("/");

/** The repository on GitHub a project's `origin` remote names — the project's own, or the one it is a folder of — or null. */
export async function discoverGitHubRepo(codeDir: string): Promise<GitHubRepoUrl | null> {
  const top = await repoTop(codeDir);
  const origin = top ? await originUrl(top) : null;
  return origin ? githubRepoOfRemoteUrl(origin) : null;
}

/** What a dialog is told about linking a project's tests, given how many test files it has. */
export async function testLinking(codeDir: string, files: number): Promise<TestLinking> {
  const found = await discoverGitHubRepo(codeDir);
  const none = files === 0 ? { problem: "No tests were found in this project" } : {};
  if (!found) return { files, repo: null, askUrl: true, ...none };
  const repo = `${found.owner}/${found.name}`;
  return found.host === GITHUB_COM ? { files, repo, ...none } : { files, repo, askUrl: true, url: found.url, ...none };
}

/**
 * The base of a code project's test links, or why it has none. The
 * repository is the one `githubUrl` names — what the dialog's GitHub URL
 * field held — and without one, the one the origin remote names. The branch
 * is the repository's default one — what the remote's HEAD names, as far as
 * the checkout knows without asking over the network — else `main`.
 */
export async function testLinkBase(codeDir: string, git: BranchGit = systemGit, githubUrl?: string): Promise<TestLinkBase> {
  const typed = githubUrl?.trim() ?? "";
  const repo = typed ? githubRepoOfWebUrl(typed) : await discoverGitHubRepo(codeDir);
  if (!repo) return { base: null, problem: typed ? notGitHubUrl(typed) : NO_GITHUB_REMOTE };
  // A project in no git repository is its own top: its files are linked from there.
  const top = await repoTop(codeDir);
  let branch = "main";
  try {
    const found = top ? await defaultBranch(git, top, { ask: false }) : null;
    if (found?.branch) branch = found.branch;
  } catch {
    // No git to ask: `main` it is.
  }
  const prefix = urlPath(relative(top ?? resolve(codeDir), resolve(codeDir)).split(sep).join("/"));
  return {
    base: `${repo.url}/blob/${urlPath(branch)}/${prefix ? `${prefix}/` : ""}`,
    repo: `${repo.owner}/${repo.name}`,
    branch,
  };
}

/** The link to a test: its file under the base, anchored at its line. */
export const testUrl = (base: string, path: string, line: number): string => `${base}${urlPath(path)}#L${line}`;
