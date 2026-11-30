// The GitHub repository a url names, on github.com or on a GitHub Enterprise
// host — for test links (specs/app/extract-specs-from-code.feature.md "Test
// links point at GitHub Enterprise too"), which are `blob` urls on the
// project's own GitHub. An Enterprise host has any name, so the app cannot
// tell one from the name alone: a git remote is read as the GitHub
// repository it would be, shown to the user in the dialog's "GitHub URL"
// field, and corrected there when the guess is wrong.
//
// Pure: the dialogs check what is typed with the same functions the server
// builds links with, so nothing here may import a Node or Bun API.

/** github.com itself. */
export const GITHUB_COM = "github.com";

/**
 * Well-known hosts that are not GitHub, whatever their urls look like. Any
 * other host may be a GitHub Enterprise Server, whose names are arbitrary.
 */
export const NOT_GITHUB_HOSTS: ReadonlySet<string> = new Set(["gitlab.com", "bitbucket.org", "codeberg.org", "dev.azure.com"]);

/** A repository on a GitHub host. */
export interface GitHubRepoUrl {
  /** `https://<host>/<owner>/<name>`: the repository's page. */
  url: string;
  /** github.com, or the GitHub Enterprise host. */
  host: string;
  owner: string;
  name: string;
}

const NAME = "[A-Za-z0-9._-]+";
const HOST = "[A-Za-z0-9.-]+(?::\\d+)?";

/** A host name as urls are compared by: lowercased, `www.github.com` being github.com. */
export function githubHostOf(host: string): string {
  const lower = host.toLowerCase();
  return lower === `www.${GITHUB_COM}` ? GITHUB_COM : lower;
}

/** Whether a host could be a GitHub: github.com, or any host not known to be something else. */
export function mayBeGitHubHost(host: string): boolean {
  return !NOT_GITHUB_HOSTS.has(githubHostOf(host).replace(/^www\./, "").replace(/:\d+$/, ""));
}

function repoOf(host: string, owner: string, name: string): GitHubRepoUrl | null {
  const bare = name.replace(/\.git$/i, "");
  if (!bare || [owner, bare].some((part) => part === "." || part === "..")) return null;
  const on = githubHostOf(host);
  if (!mayBeGitHubHost(on)) return null;
  return { url: `https://${on}/${owner}/${bare}`, host: on, owner, name: bare };
}

const WEB_RE = new RegExp(`^(?:https:\\/\\/)?(${HOST})\\/(${NAME})\\/(${NAME})(?:[/?#].*)?$`);

/**
 * The repository a typed or pasted GitHub url names: its page, with or
 * without `.git`, or any page inside it (`…/tree/main`, a file) — the part
 * after the repository is dropped. The scheme may be left off; plain http is
 * not a GitHub. Null for anything else, and for a host known not to be one.
 */
export function githubRepoOfWebUrl(input: string): GitHubRepoUrl | null {
  const m = input.trim().match(WEB_RE);
  // Without a scheme only a dotted name is a host: `team/specs/a` is a path.
  if (!m || (!/^https:/i.test(input.trim()) && !m[1]!.includes("."))) return null;
  return repoOf(m[1]!, m[2]!, m[3]!);
}

const HTTPS_REMOTE_RE = new RegExp(`^https:\\/\\/(?:[^@/\\s]+@)?(${HOST})\\/(${NAME})\\/(${NAME})\\/?$`);
const SSH_URL_RE = new RegExp(`^ssh:\\/\\/(?:[^@/\\s]+@)?([A-Za-z0-9.-]+)(?::\\d+)?\\/(${NAME})\\/(${NAME})\\/?$`);
const SCP_RE = new RegExp(`^[^@/:\\s]+@([A-Za-z0-9.-]+):(${NAME})\\/(${NAME})\\/?$`);

/**
 * The repository a git remote would be on GitHub: the https form, the
 * scp-like ssh one (`git@host:owner/repo.git`) and the explicit `ssh://`
 * one. An ssh remote's port is ssh's, not the web's, and is dropped. Null
 * for a remote that is not `<owner>/<repo>` on its host — GitHub has no
 * deeper paths — and for a host known not to be a GitHub.
 */
export function githubRepoOfRemoteUrl(remote: string): GitHubRepoUrl | null {
  const trimmed = remote.trim();
  const m = trimmed.match(HTTPS_REMOTE_RE) ?? trimmed.match(SSH_URL_RE) ?? trimmed.match(SCP_RE);
  return m ? repoOf(m[1]!, m[2]!, m[3]!) : null;
}

/** Where links point, as the dialogs name it: `acme/shop on GitHub`, or `… on github.acme.com`. */
export function githubRepoLabel(repo: GitHubRepoUrl): string {
  return `${repo.owner}/${repo.name} on ${repo.host === GITHUB_COM ? "GitHub" : repo.host}`;
}

/** What a GitHub URL field shows while empty. */
export const GITHUB_URL_PLACEHOLDER = "https://github.example.com/owner/repo";

/** Why a typed url cannot take test links. */
export function notGitHubUrl(url: string): string {
  return `Not a GitHub repository URL: "${url.trim()}" — enter one like https://github.com/owner/repo or ${GITHUB_URL_PLACEHOLDER}`;
}
