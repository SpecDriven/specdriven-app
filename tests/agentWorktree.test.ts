// A coding agent session in a git worktree of its own (specs/agents/
// agent-pane.feature.md "A session can run in its own git worktree"): the
// engine (src/server/agentChat.ts, src/server/agentWorktree.ts) makes the
// worktree before the agent starts and hands it the path, so any provider —
// here the fake from tests/helpers/fakeAgent.ts — works in it unaware.
// Real git repos in a temp folder: worktrees are git's, not ours to fake.

import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi, reloader } from "../src/server/api";
import { endAllChatSessions, getChatEvents, getChatSession } from "../src/server/agentChat";
import type { ChatSessionMeta } from "../src/server/agentTypes";
import { folderGitInfo, restoreWorktree, sessionGitContext, setWorktreeGit, worktreeSlug } from "../src/server/agentWorktree";
import { run } from "../src/server/run";
import { forgetUnansweredRemotes } from "../src/server/defaultBranch";
import { agents } from "../src/plugins/host/agents";
import type { Disposer } from "../src/plugins/kernel";
import { writeState } from "../src/server/state";
import { fakeProvider } from "./helpers/fakeAgent";

let root: string;
let data: string;
let code: string;
const disposers: Disposer[] = [];
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;

function register(options: Parameters<typeof fakeProvider>[0] = {}) {
  const fake = fakeProvider(options);
  disposers.push(agents.register(fake.provider));
  return fake;
}

async function git(dir: string, ...args: string[]): Promise<string> {
  const res = await run("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args]);
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout.trim();
}

/** A repo with one commit on `main`. */
async function repo(dir: string): Promise<void> {
  await mkdir(join(dir, "src"), { recursive: true });
  await git(dir, "init", "-q", "-b", "main");
  await writeFile(join(dir, "README.md"), "hello\n");
  await writeFile(join(dir, "src", "app.ts"), "export {};\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-q", "-m", "first");
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

beforeEach(async () => {
  // realpath: macOS hands out /var/… for /private/var/…, and git answers with the latter.
  root = await realpath(await mkdtemp(join(tmpdir(), "specdriven-agent-worktree-")));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = join(root, "home");
  data = join(root, "data");
  code = join(root, "code");
  await writeState({ dataRepo: data }, root);
  await Bun.write(join(data, "specs", ".keep"), "");
  await repo(code);
});

afterEach(async () => {
  await endAllChatSessions();
  reloader.stop();
  setWorktreeGit();
  forgetUnansweredRemotes();
  for (const dispose of disposers.splice(0)) await dispose();
  await rm(root, { recursive: true, force: true });
  for (const [name, value] of [
    ["SPECDRIVEN_ROOT", realRoot],
    ["SPECDRIVEN_HOME", realHome],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function api(path: string, method = "GET", body?: unknown): Promise<Response> {
  return handleApi(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  ) as Promise<Response>;
}

async function start(body: Record<string, unknown>): Promise<ChatSessionMeta> {
  const res = await api("/api/agent/chat", "POST", { name: "Fix the login bug", agent: "fake", ...body });
  expect(res.status).toBe(200);
  return (await res.json()) as ChatSessionMeta;
}

const worktreesDir = () => join(root, ".specdriven", "worktrees");

test("a session started with a worktree works in one of its own, on a new branch off the folder's", async () => {
  const fake = register();
  const meta = await start({ cwd: code, worktree: true });
  const wt = meta.worktree!;
  expect(wt).toMatchObject({ folder: code, repo: code, base: "main" });
  expect(wt.branch).toMatch(/^specdriven\/fix-the-login-bug-[0-9a-f]{6}$/);
  expect(wt.path.startsWith(worktreesDir() + "/code-")).toBe(true);
  expect(wt.cwd).toBe(wt.path);
  expect(meta.cwd).toBe(wt.path);
  // The agent is handed the worktree where the code repo stood; the data repo rides along.
  expect(fake.sessions[0]!.opts).toMatchObject({ cwd: wt.path, codeRepo: wt.path, dataRepo: data });
  // A real checkout of the folder's HEAD, on the session's branch.
  expect(await readFile(join(wt.path, "README.md"), "utf8")).toBe("hello\n");
  expect(await git(wt.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(wt.branch);
  expect(await git(code, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  // The record keeps it.
  const record = JSON.parse(await readFile(join(root, ".specdriven", "sessions", meta.id, "session.json"), "utf8"));
  expect(record.worktree).toEqual(wt);
  // Without one, the session works in the folder itself.
  const plain = await start({ cwd: code });
  expect(plain.worktree).toBeUndefined();
  expect(plain.cwd).toBe(code);
});

test("a folder inside the repo keeps its place inside the worktree, and two sessions never share one", async () => {
  register();
  const one = await start({ cwd: join(code, "src"), worktree: true });
  const two = await start({ cwd: join(code, "src"), worktree: true });
  expect(one.worktree!.repo).toBe(code);
  expect(one.worktree!.folder).toBe(join(code, "src"));
  expect(one.cwd).toBe(join(one.worktree!.path, "src"));
  expect(await readFile(join(one.cwd, "app.ts"), "utf8")).toBe("export {};\n");
  expect(two.worktree!.path).not.toBe(one.worktree!.path);
  expect(two.worktree!.branch).not.toBe(one.worktree!.branch);
});

test("a worktree of the data repo has no second folder beside it", async () => {
  const fake = register();
  await repo(data);
  const meta = await start({ worktree: true });
  expect(meta.worktree!.folder).toBe(data);
  expect(meta.codeRepo).toBeUndefined();
  expect(fake.sessions[0]!.opts.codeRepo).toBeUndefined();
  expect(fake.sessions[0]!.opts.cwd).toBe(meta.worktree!.path);
});

test("a folder that cannot have a worktree is refused, and nothing is left behind", async () => {
  const fake = register();
  // No repo at all.
  let res = await api("/api/agent/chat", "POST", { agent: "fake", cwd: data, worktree: true });
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toContain("Not a git repository");
  // A repo with no commit yet.
  const empty = join(root, "empty");
  await mkdir(empty);
  await git(empty, "init", "-q");
  res = await api("/api/agent/chat", "POST", { agent: "fake", cwd: empty, worktree: true });
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toContain("no commit");
  // No git on PATH.
  setWorktreeGit(undefined, () => false);
  res = await api("/api/agent/chat", "POST", { agent: "fake", cwd: code, worktree: true });
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toContain("git on PATH");
  // Not a boolean.
  res = await api("/api/agent/chat", "POST", { agent: "fake", cwd: code, worktree: "yes" });
  expect(res.status).toBe(400);
  expect(fake.sessions).toHaveLength(0);
  expect(await exists(worktreesDir())).toBe(false);
});

test("a worktree whose agent cannot start goes again, branch and all", async () => {
  register({ startError: new Error("no CLI") });
  const res = await api("/api/agent/chat", "POST", { name: "Doomed", agent: "fake", cwd: code, worktree: true });
  expect(res.status).toBe(502);
  expect(await git(code, "worktree", "list", "--porcelain")).not.toContain("doomed");
  expect(await git(code, "branch", "--list", "specdriven/*")).toBe("");
});

test("closing a session removes its worktree when nothing is uncommitted, keeps it otherwise, and keeps the branch", async () => {
  register();
  // Committed work: the folder goes, the branch and its commit stay.
  const clean = await start({ cwd: code, worktree: true });
  const wt = clean.worktree!;
  await writeFile(join(wt.path, "fix.ts"), "export const fixed = true;\n");
  await git(wt.path, "add", ".");
  await git(wt.path, "commit", "-q", "-m", "fix");
  let res = await api(`/api/agent/chat/${clean.id}`, "DELETE");
  expect(await res.json()).toEqual({ ok: true, worktree: "removed" });
  expect(await exists(wt.path)).toBe(false);
  expect(await git(code, "log", "--format=%s", wt.branch)).toBe("fix\nfirst");
  expect(getChatSession(clean.id)).toBeNull();

  // Uncommitted work: the worktree stays for the user to look at.
  const dirty = await start({ cwd: code, worktree: true });
  await writeFile(join(dirty.worktree!.path, "wip.ts"), "// half done\n");
  res = await api(`/api/agent/chat/${dirty.id}`, "DELETE");
  expect(await res.json()).toEqual({ ok: true, worktree: "kept" });
  expect(await exists(join(dirty.worktree!.path, "wip.ts"))).toBe(true);

  // Removed by hand already: nothing to do, and git forgets it.
  const gone = await start({ cwd: code, worktree: true });
  await rm(gone.worktree!.path, { recursive: true, force: true });
  res = await api(`/api/agent/chat/${gone.id}`, "DELETE");
  expect(await res.json()).toEqual({ ok: true, worktree: "gone" });
  expect(await git(code, "worktree", "list")).not.toContain(gone.worktree!.path);

  // A session with no worktree says nothing of one.
  const plain = await start({ cwd: code });
  res = await api(`/api/agent/chat/${plain.id}`, "DELETE");
  expect(await res.json()).toEqual({ ok: true });
});

test("the pane asks whether a folder can have a worktree, and on which branch", async () => {
  const ask = async (path: string) => {
    const res = await api(`/api/agent/folder?path=${encodeURIComponent(path)}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  expect(await ask(code)).toEqual({ status: 200, body: { canWorktree: true, repo: code, branch: "main" } });
  expect(await ask(join(code, "src"))).toEqual({ status: 200, body: { canWorktree: true, repo: code, branch: "main" } });
  expect(await ask(data)).toEqual({ status: 200, body: { canWorktree: false, reason: "Not a git repository" } });
  expect((await ask("relative/path")).status).toBe(400);
  expect((await ask(join(root, "nowhere"))).status).toBe(404);
});

test("a session name becomes a branch-safe slug", () => {
  expect(worktreeSlug("Fix the login bug!")).toBe("fix-the-login-bug");
  expect(worktreeSlug("Café — résumé")).toBe("cafe-resume");
  expect(worktreeSlug("   ")).toBe("session");
  expect(worktreeSlug("../../etc/passwd")).toBe("etc-passwd");
  expect(worktreeSlug("a".repeat(100))).toHaveLength(40);
});

// --- Starting from main, level with origin ---------------------------------
// The tests above use a repo with no remote, which has nothing to be level
// with. These give the repo a bare `origin` and a second clone to move it.

/** Give `dir` a bare origin of its main branch; returns a second clone that can push to it. */
async function withOrigin(dir: string, name: string): Promise<string> {
  const origin = join(root, `${name}-origin.git`);
  await git(root, "clone", "-q", "--bare", dir, origin);
  await git(dir, "remote", "add", "origin", origin);
  await git(dir, "fetch", "-q", "origin");
  const other = join(root, `${name}-other`);
  await git(root, "clone", "-q", origin, other);
  return other;
}

/** Commit a file in the second clone and push it, so the first falls behind origin. */
async function advanceOrigin(other: string, file: string, body: string): Promise<void> {
  await writeFile(join(other, file), body);
  await git(other, "add", ".");
  await git(other, "commit", "-q", "-m", `change ${file}`);
  await git(other, "push", "-q", "origin", "main");
}

async function refused(body: Record<string, unknown>): Promise<{ status: number; error: string }> {
  const res = await api("/api/agent/chat", "POST", { name: "Fix the login bug", agent: "fake", ...body });
  return { status: res.status, error: ((await res.json()) as { error: string }).error };
}

test("a worktree session starts from main level with origin, and a main that fell behind is fast-forwarded first", async () => {
  register();
  const other = await withOrigin(code, "code");
  // Level already: nothing moves, and nothing is said.
  const level = await start({ cwd: code, worktree: true });
  expect(level.worktree).toMatchObject({ base: "main" });
  expect(level.worktree!.unchecked).toBeUndefined();

  // Origin moves on; an uncommitted change out of its way stays as it is.
  await advanceOrigin(other, "NEW.md", "new\n");
  await writeFile(join(code, "src", "app.ts"), "export const wip = true;\n");
  expect(await git(code, "rev-list", "--count", "main..origin/main")).toBe("0");
  const meta = await start({ cwd: code, worktree: true });
  const tip = await git(other, "rev-parse", "main");
  expect(await git(code, "rev-parse", "main")).toBe(tip);
  expect(await git(code, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  expect(await readFile(join(code, "src", "app.ts"), "utf8")).toBe("export const wip = true;\n");
  // The worktree branched off the fast-forwarded main.
  expect(await git(meta.worktree!.path, "merge-base", "HEAD", "origin/main")).toBe(tip);
  expect(await readFile(join(meta.worktree!.path, "NEW.md"), "utf8")).toBe("new\n");
  expect(meta.worktree!.unchecked).toBeUndefined();
});

test("a folder on another branch is switched to main and brought level with origin before the worktree branches off", async () => {
  register();
  const other = await withOrigin(code, "code");
  await git(code, "checkout", "-q", "-b", "feature");
  await writeFile(join(code, "feature.ts"), "export {};\n");
  await git(code, "add", ".");
  await git(code, "commit", "-q", "-m", "feature work");
  await advanceOrigin(other, "NEW.md", "new\n");
  // An untracked file rides along: git leaves it where it is.
  await writeFile(join(code, "scratch.txt"), "notes\n");
  const meta = await start({ cwd: code, worktree: true });
  const tip = await git(other, "rev-parse", "main");
  expect(await git(code, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  expect(await git(code, "rev-parse", "main")).toBe(tip);
  expect(await git(code, "log", "-1", "--format=%s", "feature")).toBe("feature work");
  expect(await readFile(join(code, "scratch.txt"), "utf8")).toBe("notes\n");
  expect(meta.worktree).toMatchObject({ base: "main", switchedFrom: "feature" });
  expect(await git(meta.worktree!.path, "rev-parse", "HEAD")).toBe(tip);
  expect(await exists(join(meta.worktree!.path, "feature.ts"))).toBe(false);
  // Already on main: nothing is switched, and nothing is said.
  const again = await start({ cwd: code, worktree: true });
  expect(again.worktree!.switchedFrom).toBeUndefined();
});

test("a detached HEAD whose commit is on a branch is switched to main; a main with no local copy yet is made from origin's", async () => {
  register();
  const origin = await withOrigin(code, "code");
  const clone = join(root, "code-clone");
  await git(root, "clone", "-q", origin, clone);
  await git(clone, "checkout", "-q", "-b", "feature");
  await git(clone, "branch", "-q", "-D", "main");
  await git(clone, "checkout", "-q", "--detach");
  const meta = await start({ cwd: clone, worktree: true });
  expect(await git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  expect(await git(clone, "rev-parse", "--abbrev-ref", "main@{upstream}")).toBe("origin/main");
  expect(meta.worktree).toMatchObject({ base: "main", switchedFrom: "HEAD" });
});

test("what switching would lose or carry, and a main with commits origin lacks, is refused with nothing left behind", async () => {
  const fake = register();
  const other = await withOrigin(code, "code");
  // Another branch with uncommitted changes to a tracked file: they would ride along onto main.
  await git(code, "checkout", "-q", "-b", "feature");
  await writeFile(join(code, "README.md"), "mine, not committed\n");
  let res = await refused({ cwd: code, worktree: true });
  expect(res.status).toBe(409);
  expect(res.error).toBe(
    `Worktree sessions start from main, but ${code} is on feature with uncommitted changes — commit or stash them so it can be switched to main`,
  );
  expect(await git(code, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature");
  expect(await readFile(join(code, "README.md"), "utf8")).toBe("mine, not committed\n");
  await git(code, "checkout", "-q", "--", "README.md");
  // A detached HEAD with a commit on no branch.
  await git(code, "checkout", "-q", "--detach");
  await writeFile(join(code, "lost.ts"), "export {};\n");
  await git(code, "add", ".");
  await git(code, "commit", "-q", "-m", "on no branch");
  const orphan = await git(code, "rev-parse", "HEAD");
  res = await refused({ cwd: code, worktree: true });
  expect(res.status).toBe(409);
  expect(res.error).toContain("has a detached HEAD with commits on no branch");
  expect(await git(code, "rev-parse", "HEAD")).toBe(orphan);
  // A main with a commit origin does not have is refused before the folder is switched.
  await git(code, "checkout", "-q", "main");
  await writeFile(join(code, "local.ts"), "export {};\n");
  await git(code, "add", ".");
  await git(code, "commit", "-q", "-m", "local");
  await git(code, "checkout", "-q", "feature");
  res = await refused({ cwd: code, worktree: true });
  expect(res.status).toBe(409);
  expect(res.error).toBe(
    "main has 1 commit that origin/main does not — push or remove it, or start anyway",
  );
  expect(await git(code, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature");
  // Diverged: both sides have moved.
  await git(code, "checkout", "-q", "main");
  await advanceOrigin(other, "NEW.md", "new\n");
  res = await refused({ cwd: code, worktree: true });
  expect(res.status).toBe(409);
  expect(res.error).toContain("main has 1 commit that origin/main does not and is 1 commit behind it");
  // Nothing was made, moved or started; without a worktree the folder still takes a session.
  expect(fake.sessions).toHaveLength(0);
  expect(await exists(worktreesDir())).toBe(false);
  expect(await git(code, "branch", "--list", "specdriven/*")).toBe("");
  expect(await git(code, "log", "-1", "--format=%s", "main")).toBe("local");
  expect((await start({ cwd: code })).cwd).toBe(code);
});

test("a main ahead of origin is refused with what the pane warns about, naming the pull request's branch that holds its commits", async () => {
  const fake = register();
  await withOrigin(code, "code");
  await writeFile(join(code, "login.ts"), "export {};\n");
  await git(code, "add", ".");
  await git(code, "commit", "-q", "-m", "fix login");
  // Pushed for review as a branch of its own, not merged into origin's main.
  await git(code, "push", "-q", "origin", "main:fix-login");
  const res = await api("/api/agent/chat", "POST", { name: "Fix the login bug", agent: "fake", cwd: code, worktree: true });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({
    error: "main has 1 commit that origin/main does not — push or remove it, or start anyway",
    ahead: { branch: "main", upstream: "origin/main", ahead: 1, behind: 0, heldBy: ["origin/fix-login"] },
  });
  // Committed but pushed nowhere: no branch is named.
  await writeFile(join(code, "more.ts"), "export {};\n");
  await git(code, "add", ".");
  await git(code, "commit", "-q", "-m", "more");
  const unpushed = (await (await api("/api/agent/chat", "POST", { name: "x", agent: "fake", cwd: code, worktree: true })).json()) as {
    ahead: { heldBy: string[]; ahead: number };
  };
  expect(unpushed.ahead).toMatchObject({ ahead: 2, heldBy: [] });
  expect(fake.sessions).toHaveLength(0);
  expect(await exists(worktreesDir())).toBe(false);
});

test("started anyway, a worktree session branches off a main ahead of origin with its commits, and a diverged main is not moved", async () => {
  register();
  const other = await withOrigin(code, "code");
  await git(code, "checkout", "-q", "-b", "feature");
  await git(code, "checkout", "-q", "main");
  await writeFile(join(code, "login.ts"), "export {};\n");
  await git(code, "add", ".");
  await git(code, "commit", "-q", "-m", "fix login");
  const local = await git(code, "rev-parse", "main");
  // From another branch: switched to main, and told it is not level.
  await git(code, "checkout", "-q", "feature");
  const meta = await start({ cwd: code, worktree: true, startAhead: true });
  expect(meta.worktree).toMatchObject({ base: "main", switchedFrom: "feature", ahead: 1 });
  expect(await git(code, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  expect(await git(meta.worktree!.path, "rev-parse", "HEAD")).toBe(local);
  expect(await exists(join(meta.worktree!.path, "login.ts"))).toBe(true);
  // Diverged: origin moved on too. Main stays where it was, and the worktree has the local commit.
  await advanceOrigin(other, "NEW.md", "new\n");
  const diverged = await start({ cwd: code, worktree: true, startAhead: true });
  expect(diverged.worktree).toMatchObject({ base: "main", ahead: 1 });
  expect(await git(code, "rev-parse", "main")).toBe(local);
  expect(await git(diverged.worktree!.path, "rev-parse", "HEAD")).toBe(local);
  expect(await exists(join(diverged.worktree!.path, "NEW.md"))).toBe(false);
  // A main level with origin is not marked, startAhead or not.
  await git(code, "reset", "-q", "--hard", "origin/main");
  const level = await start({ cwd: code, worktree: true, startAhead: true });
  expect(level.worktree!.ahead).toBeUndefined();
  // Only true or false is taken.
  expect((await refused({ cwd: code, worktree: true, startAhead: "yes" })).status).toBe(400);
});

test("a main that cannot be fast-forwarded over uncommitted changes is refused, and the changes stay", async () => {
  const fake = register();
  const other = await withOrigin(code, "code");
  const before = await git(code, "rev-parse", "main");
  await advanceOrigin(other, "README.md", "theirs\n");
  await writeFile(join(code, "README.md"), "mine, not committed\n");
  const res = await refused({ cwd: code, worktree: true });
  expect(res.status).toBe(409);
  expect(res.error).toContain("main is 1 commit behind origin/main and could not be fast-forwarded");
  expect(await readFile(join(code, "README.md"), "utf8")).toBe("mine, not committed\n");
  expect(await git(code, "rev-parse", "main")).toBe(before);
  expect(fake.sessions).toHaveLength(0);
  expect(await exists(worktreesDir())).toBe(false);
});

test("with origin out of reach the worktree starts from main as last fetched, and says so", async () => {
  register();
  await withOrigin(code, "code");
  await git(code, "remote", "set-url", "origin", join(root, "gone.git"));
  const meta = await start({ cwd: code, worktree: true });
  expect(meta.worktree).toMatchObject({ base: "main" });
  expect(meta.worktree!.unchecked).toBeTruthy();
  expect(await git(meta.worktree!.path, "rev-parse", "HEAD")).toBe(await git(code, "rev-parse", "main"));
  // The last fetch still decides: a branch that is not main is switched to it offline too.
  await git(code, "checkout", "-q", "-b", "feature");
  const offline = await start({ cwd: code, worktree: true });
  expect(offline.worktree).toMatchObject({ base: "main", switchedFrom: "feature" });
  expect(await git(code, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
});

test("the specifications folder, which the app keeps level itself, is neither fetched nor moved", async () => {
  register();
  await repo(data);
  const other = await withOrigin(data, "data");
  await advanceOrigin(other, "NEW.md", "new\n");
  const before = await git(data, "rev-parse", "main");
  const seen = await git(data, "rev-parse", "origin/main");
  const meta = await start({ worktree: true });
  expect(meta.worktree!.folder).toBe(data);
  expect(meta.worktree!.unchecked).toBeUndefined();
  expect(await git(data, "rev-parse", "main")).toBe(before);
  expect(await git(data, "rev-parse", "origin/main")).toBe(seen);
  expect(await git(meta.worktree!.path, "rev-parse", "HEAD")).toBe(before);
});

test("the pane learns which branch a worktree session has to start from", async () => {
  const ask = async (path: string) =>
    (await (await api(`/api/agent/folder?path=${encodeURIComponent(path)}`)).json()) as Record<string, unknown>;
  // No remote: nothing to be level with.
  expect(await ask(code)).toEqual({ canWorktree: true, repo: code, branch: "main" });
  // An origin with a main branch.
  await withOrigin(code, "code");
  expect(await ask(code)).toEqual({ canWorktree: true, repo: code, branch: "main", base: "main" });
  await git(code, "checkout", "-q", "-b", "feature");
  expect(await ask(code)).toEqual({ canWorktree: true, repo: code, branch: "feature", base: "main" });
  // A clone knows its origin's default branch by whatever name it has.
  const trunk = join(root, "trunk");
  await mkdir(trunk);
  await git(trunk, "init", "-q", "-b", "trunk");
  await writeFile(join(trunk, "README.md"), "hello\n");
  await git(trunk, "add", ".");
  await git(trunk, "commit", "-q", "-m", "first");
  const clone = join(root, "trunk-clone");
  await git(root, "clone", "-q", trunk, clone);
  expect(await ask(clone)).toEqual({ canWorktree: true, repo: clone, branch: "trunk", base: "trunk" });
  // The specifications folder is the app's to sync: no branch is asked of it.
  await repo(data);
  await withOrigin(data, "data");
  expect(await ask(data)).toEqual({ canWorktree: true, repo: data, branch: "main" });
  // The same answers straight from folderGitInfo: only a folder named as synced is spared.
  expect(await folderGitInfo(data)).toEqual({ canWorktree: true, repo: data, branch: "main", base: "main" });
  expect(await folderGitInfo(data, { synced: data })).toEqual({ canWorktree: true, repo: data, branch: "main" });
  expect(await folderGitInfo(code, { synced: data })).toEqual({
    canWorktree: true,
    repo: code,
    branch: "feature",
    base: "main",
  });
});

// --- Telling the agent the default branch ----------------------------------
// specs/agents/agent-pane.feature.md "A coding session is told the
// repository's default branch": not every repo's is `main`.

/** A bare origin whose HEAD is `develop` (it has a `main` too), added to
    `dir` by hand — so no `origin/HEAD`, as a clone would have recorded. */
async function developOrigin(dir: string): Promise<string> {
  const origin = join(root, "develop-origin.git");
  await git(root, "clone", "-q", "--bare", dir, origin);
  await git(origin, "branch", "develop", "main");
  await git(origin, "symbolic-ref", "HEAD", "refs/heads/develop");
  await git(dir, "remote", "add", "origin", origin);
  await git(dir, "fetch", "-q", "origin");
  // git ≥ 2.48 records the remote's HEAD on fetch; take it away to stand for an older git.
  await run("git", ["-C", dir, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
  return origin;
}

async function until<T>(read: () => T, ok: (v: T) => boolean, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out waiting; last: ${JSON.stringify(v).slice(0, 300)}`);
    await Bun.sleep(5);
  }
}

test("a coding session's agent is told the repository's default branch with its first turn", async () => {
  const fake = register();
  await developOrigin(code);
  const meta = await start({ cwd: code, prompt: "Fix it" });
  const told = fake.sessions[0]!.opts.prompt!;
  expect(told).toBe(
    "Fix it\n\n[Context — git: this repository's default branch is `develop` (origin/develop), not `main`. " +
      "Branch from it and compare with it, and open pull requests against it. The checked-out branch is `main`.]",
  );
  // The transcript shows the user's words alone.
  const user = getChatEvents(meta.id).find((e) => e.kind === "user") as { text: string } | undefined;
  expect(user?.text).toBe("Fix it");
  // Origin was asked, and its answer recorded where git's own tools look.
  expect(await git(code, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")).toBe("origin/develop");
});

test("a worktree session starts from the default branch origin names, and its agent is told the branch it is on", async () => {
  const fake = register();
  const origin = await developOrigin(code);
  // On main, which is not origin's default: switched to develop, made from origin's.
  const switched = await start({ cwd: code, worktree: true });
  expect(switched.worktree).toMatchObject({ base: "develop", switchedFrom: "main" });
  expect(await git(code, "rev-parse", "--abbrev-ref", "HEAD")).toBe("develop");
  // A clone on develop starts.
  const clone = join(root, "develop-clone");
  await git(root, "clone", "-q", origin, clone);
  const meta = await start({ cwd: clone, worktree: true, prompt: "Fix it" });
  expect(meta.worktree).toMatchObject({ base: "develop" });
  expect(fake.sessions.at(-1)!.opts.prompt).toContain("default branch is `develop` (origin/develop)");
  expect(fake.sessions.at(-1)!.opts.prompt).toContain(
    `You are on \`${meta.worktree!.branch}\`, a branch of your own in a git worktree, made from \`develop\`.]`,
  );
});

test("a first turn that is a /command leaves the git line for the next turn, which is told it once", async () => {
  const fake = register();
  const res = await api("/api/agent/chat", "POST", { name: "chat", agent: "fake", cwd: code });
  const { id } = (await res.json()) as ChatSessionMeta;
  await until(() => getChatSession(id), (m) => m?.status === "idle");
  const session = fake.sessions[0]!;
  const endTurn = () => {
    session.host.emit({
      kind: "result",
      turn: session.host.turn(),
      subtype: "success",
      isError: false,
      costUsd: null,
      durationMs: 5,
      numTurns: 1,
      denials: 0,
    });
    session.host.turnEnded();
  };
  const say = async (text: string) => {
    expect((await api(`/api/agent/chat/${id}/message`, "POST", { text })).status).toBe(200);
    endTurn();
    await until(() => getChatSession(id), (m) => m?.status === "idle");
  };
  await say("/compact");
  await say("hello");
  await say("again");
  expect(session.sent[0]).toBe("/compact");
  // No remote: the local main is the default.
  expect(session.sent[1]).toStartWith(
    "hello\n\n[Context — git: this repository's default branch is `main` (local; the repository has no remote)",
  );
  expect(session.sent[2]).toBe("again");
});

test("a session in a folder that is no git repository is told nothing of git", async () => {
  const fake = register();
  await start({ prompt: "Fix it" });
  expect(fake.sessions[0]!.opts.prompt).toBe("Fix it");
});

test("a session on a detached HEAD is told so, beside the default branch", async () => {
  await git(code, "checkout", "-q", "--detach");
  expect(await sessionGitContext(join(code, "src"))).toBe(
    "[Context — git: this repository's default branch is `main` (local; the repository has no remote). " +
      "Branch from it and compare with it, and open pull requests against it. HEAD is detached.]",
  );
  expect(await sessionGitContext(data)).toBeNull();
});

// --- Carrying an ended worktree session on -----------------------------------
//
// specs/agents/agent-pane.feature.md "An ended session continues with the
// next message": closing a session removed its clean worktree and kept the
// branch, and the agent finds its conversation from the folder it ran in —
// so the branch is checked out again at the same path.

/** A worktree session with one commit and one turn, closed. */
async function closedWorktreeSession(fake: ReturnType<typeof register>): Promise<ChatSessionMeta> {
  const meta = await start({ cwd: code, worktree: true, prompt: "Fix the login bug" });
  const session = fake.sessions.at(-1)!;
  session.host.update({ agentSessionId: "conv-1" });
  await writeFile(join(meta.worktree!.path, "fix.ts"), "export const fixed = true;\n");
  await git(meta.worktree!.path, "add", ".");
  await git(meta.worktree!.path, "commit", "-q", "-m", "fix");
  session.host.turnEnded();
  const res = await api(`/api/agent/chat/${meta.id}`, "DELETE");
  expect(await res.json()).toEqual({ ok: true, worktree: "removed" });
  return meta;
}

test("a message to an ended worktree session brings its worktree back on its branch, and the agent runs there again", async () => {
  const fake = register({ capabilities: { resume: true } });
  const meta = await closedWorktreeSession(fake);
  const wt = meta.worktree!;
  expect(await exists(wt.path)).toBe(false);

  const listed = (await (await api("/api/agent/history")).json()) as { sessions: { id: string; folder: string; branch?: string }[] };
  expect(listed.sessions).toMatchObject([{ id: meta.id, folder: code, branch: wt.branch }]);

  // Opened to be read, nothing is made; closed again, nothing is said of a worktree.
  expect((await api(`/api/agent/history/${meta.id}/open`, "POST")).status).toBe(200);
  expect(await exists(wt.path)).toBe(false);
  expect(await (await api(`/api/agent/chat/${meta.id}`, "DELETE")).json()).toEqual({ ok: true });

  await api(`/api/agent/history/${meta.id}/open`, "POST");
  expect((await api(`/api/agent/chat/${meta.id}/message`, "POST", { text: "And the logout?" })).status).toBe(200);
  expect(await git(wt.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(wt.branch);
  expect(await readFile(join(wt.path, "fix.ts"), "utf8")).toBe("export const fixed = true;\n");
  expect(fake.sessions.at(-1)!.opts).toMatchObject({ cwd: wt.path, codeRepo: wt.path, resume: "conv-1", prompt: "And the logout?" });

  // Carried on, it is a worktree session again: closing it tidies up as before.
  fake.sessions.at(-1)!.host.turnEnded();
  expect(await (await api(`/api/agent/chat/${meta.id}`, "DELETE")).json()).toEqual({ ok: true, worktree: "removed" });
  expect(await exists(wt.path)).toBe(false);
});

test("an ended worktree session whose branch is gone is not carried on", async () => {
  const fake = register({ capabilities: { resume: true } });
  const meta = await closedWorktreeSession(fake);
  await git(code, "branch", "-D", meta.worktree!.branch);
  await api(`/api/agent/history/${meta.id}/open`, "POST");

  const refused = await api(`/api/agent/chat/${meta.id}/message`, "POST", { text: "Go on" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toContain(`Could not bring back the worktree on ${meta.worktree!.branch}`);
  expect(getChatSession(meta.id)!.status).toBe("ended");
  expect(fake.sessions).toHaveLength(1);
});

test("a removed worktree is checked out again at its path, and one that still stands is refused", async () => {
  const fake = register();
  const meta = await closedWorktreeSession(fake);
  const wt = meta.worktree!;
  expect(await exists(wt.path)).toBe(false);

  await restoreWorktree(wt);
  expect(await git(wt.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(wt.branch);
  expect(await git(wt.path, "log", "--format=%s")).toBe("fix\nfirst");
  expect(await git(code, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  // Its branch is checked out there now: a second one is not made beside it.
  expect(restoreWorktree(wt)).rejects.toThrow(`Could not bring back the worktree on ${wt.branch}`);
});
