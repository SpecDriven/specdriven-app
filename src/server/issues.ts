// The app's way into GitHub's REST API: which GitHub repository a local
// folder pushes to, and one request to that host with the user's token. Test
// links (testName.ts), the pull requests a feature links, cloning a code repo
// and the GitHub issues plugin (SpecDriven/plugins, through the SDK) all go
// through here.
//
// Which GitHub repository a folder pushes to comes from its git config —
// its `origin` remote — read from disk rather than through a git subprocess,
// so it works on every git engine (git-operations.md), including
// the bundled JavaScript one on a machine with no git at all.
//
// Requests go to the API of the host the repository lives on — github.com
// or a GitHub Enterprise host — and carry the app's own GitHub sign-in token
// (src/server/tokenStore.ts) only when it was made on that host, else the
// GitHub CLI's for github.com; a token is never offered to another host, the
// rule git follows too. Without either, reads of a public repository still
// work within GitHub's anonymous rate limit, and a write answers with a
// clear "sign in" message.

import { getAuth } from "./auth";
import { DEMO_ISSUES_REPO, isDemoMode } from "./demoMode";
import { appAuth } from "./git/cli";
import { ghAccountInUse, ghToken } from "./git/gh";
import { originUrl } from "./git/origin";
import { GITHUB_HOST, apiBase, sameHost, webBase } from "./github";
import { readProjectSettings } from "./members";
import { parseGitHubUrl, type GitHubRepo } from "./repo";
import type { PullRequestState } from "./pullRequests";

export type { GitHubRepo };

/** A failed GitHub call, with the HTTP status so the route can pass it on. */
export class GitHubError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

// --- Which repository -----------------------------------------------------------------

export { originUrl, parseOriginUrl } from "./git/origin";

/**
 * The GitHub repository a remote url names, or null for any other host.
 * Beside the https and scp-like ssh forms, the explicit `ssh://` one git
 * also writes.
 */
export function githubRepoOfRemote(url: string): GitHubRepo | null {
  const trimmed = url.trim();
  const ssh = trimmed.match(/^ssh:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/(.+)$/i);
  const repo = parseGitHubUrl(ssh ? `https://github.com/${ssh[1]}` : trimmed);
  // An Enterprise remote counts only on the sign-in's host (enterpriseRepoOfRemote).
  return repo?.host === GITHUB_HOST ? repo : null;
}

/**
 * The repository a remote url names on one GitHub Enterprise host — the
 * app's sign-in host, the only Enterprise host the app knows to be a GitHub
 * — or null for any other host. The https, scp-like ssh and `ssh://` forms
 * alike; an ssh remote names the host without the web port.
 */
export function enterpriseRepoOfRemote(url: string, host: string): GitHubRepo | null {
  if (sameHost(undefined, host)) return null;
  const trimmed = url.trim();
  const ssh =
    trimmed.match(/^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i) ?? trimmed.match(/^[^@/:]+@([^/:]+):(?!\/)(.+)$/);
  if (ssh) {
    if (ssh[1]!.toLowerCase() !== host.replace(/:\d+$/, "").toLowerCase()) return null;
    return parseGitHubUrl(`${webBase(host)}/${ssh[2]}`);
  }
  const repo = parseGitHubUrl(trimmed);
  return repo && sameHost(repo.host, host) ? repo : null;
}

/**
 * The GitHub repository a local folder pushes to, or null: a github.com one,
 * or one on `enterpriseHost` when the app is signed in there.
 */
export async function repoOfFolder(dir: string, enterpriseHost?: string): Promise<GitHubRepo | null> {
  const url = await originUrl(dir);
  if (!url) return null;
  return githubRepoOfRemote(url) ?? (enterpriseHost ? enterpriseRepoOfRemote(url, enterpriseHost) : null);
}

/**
 * The repository whose issues the app tracks for a data repo: the one its
 * project-settings.yaml `code-repo` pushes to. Null when the file names no
 * code repo, or the code repo is not a GitHub one — then there is no Issues
 * tab. A GitHub Enterprise code repo counts when the app's sign-in was made
 * on its host: that is how the app knows the host is a GitHub at all.
 *
 * The demo is the exception: its dataset is a copy with no .git anywhere, so
 * no remote can be read from it. It tracks the app's own public repo instead
 * (DEMO_ISSUES_REPO), read-only through the anonymous rate limit, so the
 * Issues tab has something real to show.
 */
export async function readIssuesRepo(dataDir: string): Promise<GitHubRepo | null> {
  if (isDemoMode()) return DEMO_ISSUES_REPO;
  const { codeRepo } = await readProjectSettings(dataDir);
  if (codeRepo === null) return null;
  return repoOfFolder(codeRepo, (await getAuth())?.host);
}

// --- The GitHub API -----------------------------------------------------------------

/**
 * The token a request to `host` carries, from the Git access in effect
 * (src/server/git/access.ts): with the GitHub CLI, gh's token for that host;
 * under the token or the account sign-in, the app's own sign-in when it was
 * made on that host; else none — as under git on this computer, where the
 * app holds no sign-in to send.
 * gh's is asked for on every call rather than cached — `gh auth logout` must
 * take effect without a restart.
 */
export async function issuesToken(host: string = GITHUB_HOST): Promise<string | null> {
  if (await ghAccountInUse()) return ghToken(sameHost(undefined, host) ? undefined : host);
  const auth = await appAuth();
  if (auth && sameHost(auth.host, host)) return auth.token;
  return null;
}

const API_VERSION = "2022-11-28";

/** One request to a GitHub host's REST API, with the token and headers it wants. */
async function githubRequest(
  host: string,
  path: string,
  accept: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<Response> {
  const token = await issuesToken(host);
  const headers: Record<string, string> = {
    Accept: accept,
    "User-Agent": "SpecDriven",
    "X-GitHub-Api-Version": API_VERSION,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.json !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${apiBase(host)}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  if (!res.ok) throw await describeFailure(res, token !== null);
  return res;
}

/** One JSON call to a GitHub host's REST API; a refusal throws GitHubError. */
export async function githubApi<T>(host: string, path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const res = await githubRequest(host, path, "application/vnd.github+json", init);
  return (await res.json()) as T;
}

/**
 * A file's raw text through the contents endpoint —
 * `/repos/{owner}/{repo}/contents/{path}?ref={ref}` with GitHub's raw media
 * type — as src/server/testName.ts reads a test's source. Same token rule,
 * same failure wording as every other call here.
 */
export async function githubText(path: string, host: string = GITHUB_HOST): Promise<string> {
  const res = await githubRequest(host, path, "application/vnd.github.raw+json");
  return res.text();
}

/** A GitHub failure as one sentence the pane can show, with the status kept. */
async function describeFailure(res: Response, signedIn: boolean): Promise<GitHubError> {
  const detail = ((await res.json().catch(() => null)) as { message?: string } | null)?.message;
  if (res.status === 401) {
    return new GitHubError(
      signedIn
        ? "GitHub rejected the sign-in token; sign in again in Settings."
        : "Sign in to GitHub in Settings to work with issues.",
      401,
    );
  }
  if (res.status === 403 || res.status === 429) {
    const limited = res.headers.get("x-ratelimit-remaining") === "0";
    return new GitHubError(
      limited
        ? signedIn
          ? "GitHub's API rate limit is used up; try again later."
          : "GitHub's anonymous rate limit is used up; sign in to GitHub in Settings."
        : `GitHub refused the request${detail ? `: ${detail}` : ""}`,
      403,
    );
  }
  if (res.status === 404) {
    return new GitHubError(
      signedIn
        ? "GitHub reports no such repository or issue, or the token cannot see it."
        : "GitHub reports no such repository or issue; a private one needs a sign-in in Settings.",
      404,
    );
  }
  return new GitHubError(`GitHub answered HTTP ${res.status}${detail ? `: ${detail}` : ""}`, 502);
}

/** The fields of GitHub's pull request object the lookup reads. */
interface RawPullRequest {
  number: number;
  title: string;
  state: string;
  draft?: boolean;
  merged_at?: string | null;
}

/**
 * One pull request, for the editor's "Pull requests" field
 * (specs/external-links/related-pull-requests.feature.md): its title and
 * where it stands — draft, open, merged or closed. The same token and
 * failure wording as the issue calls; the caller names the repository from
 * the url typed, which need not be the code repo.
 */
export async function getPullRequest(
  owner: string,
  name: string,
  number: number,
): Promise<{ number: number; title: string; state: PullRequestState }> {
  // A pull request url is a github.com one (src/server/pullRequests.ts).
  const raw = await githubApi<RawPullRequest>(
    GITHUB_HOST,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${number}`,
  );
  const state: PullRequestState = raw.merged_at
    ? "merged"
    : raw.state === "closed"
      ? "closed"
      : raw.draft
        ? "draft"
        : "open";
  return { number: raw.number, title: raw.title, state };
}
