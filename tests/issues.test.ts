// What the core keeps of specs/app/github-issues.feature.md: which GitHub
// repository a data repo's code-repo pushes to (read from git config on disk,
// plain repos and worktrees alike), how the features listing names it, and how
// a refusal of GitHub's API is worded, against a stub GitHub on loopback. The
// issues themselves are the github-issues plugin's, and so are their tests
// (SpecDriven/plugins). No network, no real GitHub.

import { test, expect, beforeEach, afterEach, describe } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi } from "../src/server/api";
import { signOut } from "../src/server/auth";
import { GitHubError, githubApi, githubRepoOfRemote, originUrl, parseOriginUrl, readIssuesRepo, repoOfFolder } from "../src/server/issues";
import { writeState } from "../src/server/state";
import { createFileBackend, saveToken, setTokenBackend } from "../src/server/tokenStore";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-issues-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A fake repository: `.git/config` with the given origin, no git needed. */
async function fakeRepo(dir: string, origin: string | null): Promise<void> {
  await mkdir(join(dir, ".git"), { recursive: true });
  const remote = origin === null ? "" : `[remote "origin"]\n\turl = ${origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
  await writeFile(join(dir, ".git", "config"), `[core]\n\tbare = false\n${remote}[branch "main"]\n\tremote = origin\n`);
}

describe("which repository", () => {
  test("the origin url is read from a git config", () => {
    const config = `[core]\n\trepositoryformatversion = 0\n[remote "upstream"]\n\turl = git@github.com:other/thing.git\n[remote "origin"]\n\turl = https://github.com/SpecDriven/specdriven_app.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
    expect(parseOriginUrl(config)).toBe("https://github.com/SpecDriven/specdriven_app.git");
    expect(parseOriginUrl("[core]\n\tbare = false\n")).toBeNull();
  });

  test("GitHub remotes in every spelling name the repo; other hosts do not", () => {
    const expected = { url: "https://github.com/SpecDriven/specdriven_app", host: "github.com", owner: "SpecDriven", name: "specdriven_app" };
    expect(githubRepoOfRemote("https://github.com/SpecDriven/specdriven_app.git")).toEqual(expected);
    expect(githubRepoOfRemote("https://github.com/SpecDriven/specdriven_app")).toEqual(expected);
    expect(githubRepoOfRemote("git@github.com:SpecDriven/specdriven_app.git")).toEqual(expected);
    expect(githubRepoOfRemote("ssh://git@github.com/SpecDriven/specdriven_app.git")).toEqual(expected);
    expect(githubRepoOfRemote("ssh://git@github.com:22/SpecDriven/specdriven_app.git")).toEqual(expected);
    expect(githubRepoOfRemote("https://gitlab.com/SpecDriven/specdriven_app.git")).toBeNull();
    expect(githubRepoOfRemote("/srv/git/specdriven_app.git")).toBeNull();
  });

  test("a plain repository's origin comes from .git/config", async () => {
    const dir = join(root, "code");
    await fakeRepo(dir, "git@github.com:acme/app.git");
    expect(await originUrl(dir)).toBe("git@github.com:acme/app.git");
    expect(await repoOfFolder(dir)).toEqual({ url: "https://github.com/acme/app", host: "github.com", owner: "acme", name: "app" });
  });

  test("a worktree follows its gitdir pointer and commondir to the shared config", async () => {
    const main = join(root, "main");
    await fakeRepo(main, "https://github.com/acme/app.git");
    const wtGitDir = join(main, ".git", "worktrees", "feature");
    await mkdir(wtGitDir, { recursive: true });
    await writeFile(join(wtGitDir, "commondir"), "../..\n");
    const worktree = join(root, "feature");
    await mkdir(worktree, { recursive: true });
    await writeFile(join(worktree, ".git"), `gitdir: ${wtGitDir}\n`);
    expect(await repoOfFolder(worktree)).toEqual({ url: "https://github.com/acme/app", host: "github.com", owner: "acme", name: "app" });
  });

  test("no repo, no origin or a non-GitHub origin means no issues repo", async () => {
    await mkdir(join(root, "plain"), { recursive: true });
    expect(await repoOfFolder(join(root, "plain"))).toBeNull();
    expect(await repoOfFolder(join(root, "missing"))).toBeNull();
    await fakeRepo(join(root, "local"), null);
    expect(await repoOfFolder(join(root, "local"))).toBeNull();
    await fakeRepo(join(root, "gitlab"), "https://gitlab.com/acme/app.git");
    expect(await repoOfFolder(join(root, "gitlab"))).toBeNull();
  });

  test("the data repo's code-repo says which repository's issues to track", async () => {
    const data = join(root, "specs");
    await mkdir(data, { recursive: true });
    await fakeRepo(join(root, "app"), "https://github.com/acme/app.git");
    await writeFile(join(data, "project-settings.yaml"), JSON.stringify({ members: [], "code-repo": "../app" }));
    expect(await readIssuesRepo(data)).toEqual({ url: "https://github.com/acme/app", host: "github.com", owner: "acme", name: "app" });
    // No code repo named: nothing to track.
    await writeFile(join(data, "project-settings.yaml"), JSON.stringify({ members: ["Ada"] }));
    expect(await readIssuesRepo(data)).toBeNull();
    // No settings file at all.
    await rm(join(data, "project-settings.yaml"));
    expect(await readIssuesRepo(data)).toBeNull();
  });
});

const REPO = { url: "https://github.com/acme/app", host: "github.com", owner: "acme", name: "app" };

describe("the features listing", () => {
  const savedRoot = process.env.SPECDRIVEN_ROOT;
  const savedHome = process.env.SPECDRIVEN_HOME;

  beforeEach(async () => {
    process.env.SPECDRIVEN_ROOT = join(root, "approot");
    process.env.SPECDRIVEN_HOME = join(root, "home");
    await mkdir(join(root, "approot"), { recursive: true });
    await mkdir(join(root, "home"), { recursive: true });
  });

  afterEach(() => {
    if (savedRoot === undefined) delete process.env.SPECDRIVEN_ROOT;
    else process.env.SPECDRIVEN_ROOT = savedRoot;
    if (savedHome === undefined) delete process.env.SPECDRIVEN_HOME;
    else process.env.SPECDRIVEN_HOME = savedHome;
  });

  /** The `issuesRepo` listed for a data folder whose settings name `codeRepo`. */
  async function listed(codeRepo: string | null): Promise<unknown> {
    const data = join(root, "specs");
    await mkdir(data, { recursive: true });
    await writeFile(join(data, "README.md"), "# Specs\n");
    await writeFile(join(data, "project-settings.yaml"), JSON.stringify(codeRepo ? { "code-repo": codeRepo } : {}));
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0 }, join(root, "approot"));
    const res = await handleApi(new Request("http://localhost/api/features"));
    expect(res!.status).toBe(200);
    return ((await res!.json()) as { issuesRepo: unknown }).issuesRepo;
  }

  test("the features listing names the repository the issues are in, or none", async () => {
    await fakeRepo(join(root, "app"), "git@github.com:acme/app.git");
    expect(await listed("../app")).toEqual(REPO);
    expect(await listed(null)).toBeNull();
  });
});

// --- The GitHub API ---------------------------------------------------------------------

describe("the GitHub API", () => {
  const savedApi = process.env.SPECDRIVEN_GITHUB_API_URL;
  const savedPath = process.env.PATH;
  let server: ReturnType<typeof Bun.serve>;
  /** What the stub answers next. */
  let answer: { status: number; body: unknown; headers?: Record<string, string> };

  beforeEach(() => {
    server = Bun.serve({
      port: 0,
      fetch: () => Response.json(answer.body, { status: answer.status, headers: answer.headers }),
    });
    setTokenBackend(createFileBackend(join(root, "token.json")));
    process.env.SPECDRIVEN_GITHUB_API_URL = `http://127.0.0.1:${server.port}`;
    // An empty PATH keeps the machine's gh (and its token) out of the test.
    process.env.PATH = "";
  });

  afterEach(async () => {
    await signOut();
    server.stop(true);
    setTokenBackend(createFileBackend());
    if (savedApi === undefined) delete process.env.SPECDRIVEN_GITHUB_API_URL;
    else process.env.SPECDRIVEN_GITHUB_API_URL = savedApi;
    process.env.PATH = savedPath ?? "";
  });

  /** The error one call to the stub fails with. */
  async function refusal(status: number, message: string, headers?: Record<string, string>): Promise<GitHubError> {
    answer = { status, body: { message }, headers };
    const error = await githubApi(REPO.host, "/repos/acme/app/issues").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    return error as GitHubError;
  }

  test("a refusal keeps its status and says what to do about it", async () => {
    const signedOut = await refusal(401, "Requires authentication");
    expect([signedOut.status, signedOut.message]).toEqual([401, "Sign in to GitHub in Settings to work with issues."]);
    const limited = await refusal(403, "API rate limit exceeded", { "x-ratelimit-remaining": "0" });
    expect(limited.message).toContain("anonymous rate limit");
    expect((await refusal(404, "Not Found")).message).toContain("a private one needs a sign-in");

    await saveToken({ token: "tok-123", login: "octo", name: null, email: null, id: 1 });
    expect((await refusal(401, "Bad credentials")).message).toContain("sign in again");
    expect((await refusal(404, "Not Found")).status).toBe(404);
    const broken = await refusal(500, "boom");
    expect([broken.status, broken.message]).toEqual([502, "GitHub answered HTTP 500: boom"]);
  });
});
