// GitHub issue tracking (specs/app/github-issues.feature.md): the issues of
// the repository the data repo's code repo pushes to, read and written
// through the GitHub REST API. Nothing is stored locally — GitHub is the
// source of truth, and the app is one more client of it: list, open one with
// its comments, create, edit, close and reopen, comment. Which repository,
// the token and how a refusal is worded are the app's (the SDK's
// `readIssuesRepo` and `githubApi`).

import {
  GitHubError,
  IMAGES_ROUTE,
  cleanLine,
  cleanText,
  currentImageName,
  githubApi,
  readImage,
  referencedImageNames,
  type GitHubRepo,
} from "../../../sdk/host";

export type { GitHubRepo };

/** One issue, as the client shows it — never a pull request. */
export interface Issue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  /** GitHub's reason for a closed issue: completed or not_planned. */
  stateReason: string | null;
  /** The issue's page on GitHub. */
  url: string;
  author: string | null;
  assignees: string[];
  labels: { name: string; color: string }[];
  /** How many comments it holds. */
  comments: number;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface IssueComment {
  id: number;
  body: string;
  author: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export type IssueState = "open" | "closed" | "all";

/** GitHub's issue shape, the fields the app reads. */
interface RawIssue {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  state_reason?: string | null;
  html_url: string;
  user?: { login?: string } | null;
  assignees?: { login?: string }[] | null;
  labels?: (string | { name?: string; color?: string | null })[] | null;
  comments?: number;
  created_at: string;
  updated_at: string;
  closed_at?: string | null;
  pull_request?: unknown;
}

interface RawComment {
  id: number;
  body?: string | null;
  html_url: string;
  user?: { login?: string } | null;
  created_at: string;
  updated_at: string;
}

export function toIssue(raw: RawIssue): Issue {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    state: raw.state === "closed" ? "closed" : "open",
    stateReason: raw.state_reason ?? null,
    url: raw.html_url,
    author: raw.user?.login ?? null,
    assignees: (raw.assignees ?? []).map((a) => a.login ?? "").filter(Boolean),
    labels: (raw.labels ?? [])
      .map((l) => (typeof l === "string" ? { name: l, color: "" } : { name: l.name ?? "", color: l.color ?? "" }))
      .filter((l) => l.name),
    comments: raw.comments ?? 0,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    closedAt: raw.closed_at ?? null,
  };
}

function toComment(raw: RawComment): IssueComment {
  return {
    id: raw.id,
    body: raw.body ?? "",
    author: raw.user?.login ?? null,
    url: raw.html_url,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

const repoPath = (repo: GitHubRepo) =>
  `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

/**
 * The repository's issues in one state, most recently updated first. GitHub
 * lists pull requests among issues; those are left out — the module tracks
 * bugs, not reviews. At most the first hundred.
 */
export async function listIssues(repo: GitHubRepo, state: IssueState = "open"): Promise<Issue[]> {
  const raw = await githubApi<RawIssue[]>(
    repo.host,
    `${repoPath(repo)}/issues?state=${state}&sort=updated&direction=desc&per_page=100`,
  );
  return raw.filter((i) => i.pull_request === undefined).map(toIssue);
}

export async function getIssue(repo: GitHubRepo, number: number): Promise<Issue> {
  const raw = await githubApi<RawIssue>(repo.host, `${repoPath(repo)}/issues/${number}`);
  if (raw.pull_request !== undefined) {
    throw new GitHubError(`#${number} is a pull request, not an issue`, 404);
  }
  return toIssue(raw);
}

export async function listComments(repo: GitHubRepo, number: number): Promise<IssueComment[]> {
  const raw = await githubApi<RawComment[]>(repo.host, `${repoPath(repo)}/issues/${number}/comments?per_page=100`);
  return raw.map(toComment);
}

// --- Embedded images -----------------------------------------------------------------

/** Where in the code repo an app image is committed so GitHub can show it. */
const ISSUE_IMAGES_DIR = ".specdriven/issue-images";

/** The part of GitHub's contents-API answer that names the file's page. */
interface ContentsFile {
  html_url?: string | null;
}

/**
 * Commit an image's bytes to the code repo's default branch through the
 * contents API and return the url an issue shows it by: the file's GitHub
 * page with `?raw=true`, which carries no expiring token, so the image shows
 * on a private repository too. The name is content-addressed (images.ts
 * currentImageName), so a GET first finds a screenshot already committed and
 * the PUT only runs for a new one.
 */
async function uploadIssueImage(repo: GitHubRepo, name: string, bytes: Uint8Array): Promise<string | null> {
  const stored = currentImageName(name, bytes);
  const path = `${repoPath(repo)}/contents/${ISSUE_IMAGES_DIR}/${encodeURIComponent(stored)}`;
  const existing = await githubApi<ContentsFile>(repo.host, path).catch(() => null);
  const htmlUrl =
    existing?.html_url ??
    (
      await githubApi<{ content?: ContentsFile | null }>(repo.host, path, {
        method: "PUT",
        json: { message: `Add issue image: ${stored}`, content: Buffer.from(bytes).toString("base64") },
      })
    ).content?.html_url;
  return htmlUrl ? `${htmlUrl}?raw=true` : null;
}

/**
 * A body with its app-stored images (specs/images.feature.md) made reachable
 * from GitHub: every `/api/images/<name>` is a file only this app serves, so
 * each is committed to the code repo and its url rewritten to the raw one
 * GitHub serves (uploadIssueImage). An image whose bytes are not on disk, or
 * that GitHub will not host, is left as it was — better a dead local link than
 * a lost issue. Unchanged, and untouched, when the body names no such image.
 */
export async function uploadBodyImages(repo: GitHubRepo, dataDir: string, body: string): Promise<string> {
  const names = referencedImageNames(body);
  if (names.size === 0) return body;
  const uploaded = new Map<string, string>();
  for (const name of names) {
    const bytes = await readImage(dataDir, name);
    if (!bytes) continue;
    // A refused upload (no push access, a rate limit) leaves this one link
    // local rather than failing the whole issue: a dead image beats a lost one.
    const url = await uploadIssueImage(repo, name, bytes).catch(() => null);
    if (url) uploaded.set(name, url);
  }
  let rewritten = body;
  for (const [name, url] of uploaded) {
    // A stored name is letters, digits, dashes and a dot (images.ts), so it
    // needs no escaping to match literally and nothing else collides with it.
    rewritten = rewritten.replaceAll(`${IMAGES_ROUTE}${name}`, url);
  }
  return rewritten;
}

/** A title is the one thing an issue must have. */
function requireTitle(value: unknown): string {
  const title = typeof value === "string" ? cleanLine(value) : "";
  if (!title) throw new GitHubError("An issue needs a title", 400);
  return title;
}

export async function createIssue(
  repo: GitHubRepo,
  dataDir: string,
  input: { title?: unknown; body?: unknown },
): Promise<Issue> {
  const payload: { title: string; body?: string } = { title: requireTitle(input.title) };
  if (typeof input.body === "string" && input.body.trim()) {
    payload.body = await uploadBodyImages(repo, dataDir, cleanText(input.body));
  }
  return toIssue(await githubApi<RawIssue>(repo.host, `${repoPath(repo)}/issues`, { method: "POST", json: payload }));
}

/**
 * Edit an issue: any of its title, body and state. Closing takes GitHub's
 * "completed" reason unless the caller names "not_planned"; reopening
 * clears the reason.
 */
export async function updateIssue(
  repo: GitHubRepo,
  dataDir: string,
  number: number,
  input: { title?: unknown; body?: unknown; state?: unknown; stateReason?: unknown },
): Promise<Issue> {
  const payload: Record<string, string | null> = {};
  if (input.title !== undefined) payload.title = requireTitle(input.title);
  if (input.body !== undefined) {
    if (typeof input.body !== "string") throw new GitHubError("body must be a string", 400);
    payload.body = await uploadBodyImages(repo, dataDir, cleanText(input.body));
  }
  if (input.state !== undefined) {
    if (input.state !== "open" && input.state !== "closed") {
      throw new GitHubError("state must be open or closed", 400);
    }
    payload.state = input.state;
    if (input.state === "closed") {
      payload.state_reason = input.stateReason === "not_planned" ? "not_planned" : "completed";
    } else {
      payload.state_reason = null;
    }
  }
  if (Object.keys(payload).length === 0) {
    throw new GitHubError("Nothing to change: give a title, body or state", 400);
  }
  return toIssue(
    await githubApi<RawIssue>(repo.host, `${repoPath(repo)}/issues/${number}`, { method: "PATCH", json: payload }),
  );
}

export async function addComment(
  repo: GitHubRepo,
  dataDir: string,
  number: number,
  body: unknown,
): Promise<IssueComment> {
  const text = typeof body === "string" ? cleanText(body) : "";
  if (!text.trim()) throw new GitHubError("A comment needs some text", 400);
  return toComment(
    await githubApi<RawComment>(repo.host, `${repoPath(repo)}/issues/${number}/comments`, {
      method: "POST",
      json: { body: await uploadBodyImages(repo, dataDir, text) },
    }),
  );
}

/** The issue number a route segment names, or a 400 for anything else. */
export function parseIssueNumber(segment: string | undefined): number {
  const n = Number(segment);
  if (!Number.isInteger(n) || n <= 0) throw new GitHubError("An issue number is a positive integer", 400);
  return n;
}
