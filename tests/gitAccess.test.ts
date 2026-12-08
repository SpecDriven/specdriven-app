// Automates specs/app/user-info-settings.feature.md "Git access": Settings
// picks where git's GitHub credentials come from — git on this computer
// (the default wherever git is installed), the GitHub CLI (the gh engine),
// a personal access token, or the GitHub account sign-in (behind its
// switch), the last two on system git. A stub gh on PATH stands in for the
// CLI.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyStartupState, handleApi, reloader, settleGitAccess, syncedOnStart } from "../src/server/api";
import { getAuth } from "../src/server/auth";
import { currentEngine, currentGitAccess, setAppSignIn, setGitEngine } from "../src/server/git";
import { effectiveGitAccess, usesAppSignIn } from "../src/server/git/access";
import { appAuth, appContext, signInHint } from "../src/server/git/cli";
import { resetGhCache } from "../src/server/git/gh";
import { issuesToken } from "../src/server/issues";
import { settingsBackupPath, upgradeSettingsFile } from "../src/server/settingsUpgrade";
import { GIT_ACCESS_SETTINGS_VERSION, readState, SETTINGS_VERSION, writeState } from "../src/server/state";
import { createFileBackend, saveToken, setTokenBackend } from "../src/server/tokenStore";
import { getCurrentUser } from "../src/server/user";
import { installFakeGh, type FakeGh } from "./helpers/binPath";
import { stopServers } from "./helpers/fixtures";
import { readSettings, writeSettings } from "./helpers/settingsFile";

let root: string;
let home: string;
let fakeGh: FakeGh;
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;
const realPath = process.env.PATH;
const servers: ReturnType<typeof Bun.serve>[] = [];

/** A token the app holds, as a paste in Settings leaves it. */
const APP_TOKEN = { token: "tok", login: "app-user", name: null, email: "1+app-user@users.noreply.github.com", id: 1 };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-git-access-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-git-access-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  // The app's token lives in the test's own folder, never the developer's.
  setTokenBackend(createFileBackend(join(home, "token.json")));
  fakeGh = installFakeGh();
  setGitEngine(null);
  await writeState({ dataRepo: join(root, "data") }, root);
});

afterEach(async () => {
  await syncedOnStart();
  reloader.stop();
  stopServers();
  fakeGh.restore();
  process.env.PATH = realPath;
  for (const server of servers.splice(0)) await server.stop(true);
  setGitEngine(null);
  setAppSignIn("token");
  resetGhCache();
  setTokenBackend(createFileBackend());
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  for (const [name, value] of [
    ["SPECDRIVEN_ROOT", realRoot],
    ["SPECDRIVEN_HOME", realHome],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const put = async (body: unknown) => {
  const res = (await handleApi(
    new Request("http://localhost/api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  ))!;
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const getState = async () =>
  (await (await handleApi(new Request("http://localhost/api/state")))!.json()) as Record<string, any>;

test("with gh installed and nothing chosen, git on this computer is the Git access", async () => {
  const state = await getState();
  expect(state.gitAccess).toBe("git");
  // Settings still says what gh is signed in as; its account is not in use.
  expect(state.gh).toMatchObject({ available: true, signedIn: true, inUse: false });
  expect(currentEngine()).toBe("cli");
  // A start applies it, from the first git command on.
  await applyStartupState();
  expect(currentEngine()).toBe("cli");
  expect(currentGitAccess()).toBe("git");
});

test("picking a Git access sets the engine it runs on", async () => {
  const token = await put({ gitAccess: "token" });
  expect(token.status).toBe(200);
  expect(token.body.gitAccess).toBe("token");
  expect(currentEngine()).toBe("cli");
  // Written out: a file that names no access means git on this computer.
  expect(await readState(root)).toMatchObject({ gitEngine: "cli", gitAccess: "token" });

  const gh = await put({ gitAccess: "gh" });
  expect(gh.body.gitAccess).toBe("gh");
  expect(currentEngine()).toBe("gh");
  expect((await readState(root)).gitEngine).toBe("gh");

  const git = await put({ gitAccess: "git" });
  expect(git.status).toBe(200);
  expect(git.body.gitAccess).toBe("git");
  expect(currentEngine()).toBe("cli");
  expect(await readState(root)).toMatchObject({ gitEngine: "cli", gitAccess: "git" });

  expect((await put({ gitAccess: "auto" })).status).toBe(400);
});

test("git on this computer is refused where git is not installed", async () => {
  process.env.PATH = join(root, "no-binaries-here");
  const refused = await put({ gitAccess: "git" });
  expect(refused.status).toBe(400);
  expect(refused.body.error).toContain("needs git installed");
  // With no git the built-in engine stands in, and the token is its access.
  expect(effectiveGitAccess("js", undefined, false)).toBe("token");
  expect(effectiveGitAccess("js", "git", false)).toBe("token");
});

test("the app's own token is not used while git on this computer is the Git access", async () => {
  await saveToken(APP_TOKEN);
  await put({ gitAccess: "token" });
  expect(usesAppSignIn()).toBe(true);
  expect((await appAuth())?.login).toBe("app-user");
  expect((await getCurrentUser()).login).toBe("app-user");
  expect(await issuesToken()).toBe("tok");
  expect((await appContext()).env).toEqual({ SPECDRIVEN_GIT_TOKEN: "tok" });

  await put({ gitAccess: "git" });
  expect(usesAppSignIn()).toBe(false);
  expect(await appAuth()).toBeNull();
  // Git runs as it is set up on this computer: no credential, no author.
  expect(await appContext()).toEqual({ config: [], env: {} });
  expect((await getCurrentUser()).login).toBeNull();
  expect(await issuesToken()).toBeNull();
  // The token is kept, for the day the token is the access again.
  expect((await getAuth())?.login).toBe("app-user");
});

test("a token pasted while git on this computer is the Git access becomes the access", async () => {
  const github = Bun.serve({
    port: 0,
    fetch: (req) =>
      new URL(req.url).pathname === "/api/v3/user" && req.headers.get("authorization") === "Bearer github_pat_good"
        ? Response.json({ login: "ent-user", id: 7, name: "Ent User", email: null })
        : Response.json({ message: "Bad credentials" }, { status: 401 }),
  });
  servers.push(github);
  const paste = async (token: string) => {
    const res = (await handleApi(
      new Request("http://localhost/api/auth/github/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, host: `127.0.0.1:${github.port}` }),
      }),
    ))!;
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  expect((await getState()).gitAccess).toBe("git");

  // A token GitHub turns down changes nothing.
  expect((await paste("github_pat_bad")).status).toBe(400);
  expect((await getState()).gitAccess).toBe("git");

  const pasted = await paste("github_pat_good");
  expect(pasted.status).toBe(200);
  expect(pasted.body.gitAccess).toBe("token");
  expect((await readState(root)).gitAccess).toBe("token");
  expect((await getState()).gitAccess).toBe("token");
  expect((await getCurrentUser()).login).toBe("ent-user");

  // Under the GitHub CLI a pasted token stays out of it: that access is gh's.
  await put({ gitAccess: "gh" });
  expect((await paste("github_pat_good")).body.gitAccess).toBe("gh");
  expect((await readState(root)).gitEngine).toBe("gh");
});

/** A settings file from before a file that names no access meant git on this computer. */
const olderFile = async (settings: Record<string, unknown>) => {
  const file = join(root, ".specdriven", "settings.yaml");
  await writeSettings(file, {
    settingsVersion: GIT_ACCESS_SETTINGS_VERSION - 1,
    dataRepo: join(root, "data"),
    ...settings,
  });
  return file;
};

test("an older settings file that ran on the GitHub CLI keeps it", async () => {
  const file = await olderFile({});
  const result = await upgradeSettingsFile(root, settleGitAccess);
  const before = GIT_ACCESS_SETTINGS_VERSION - 1;
  expect(result).toMatchObject({ from: before, to: SETTINGS_VERSION, backup: settingsBackupPath(file, before) });
  expect(result!.steps).toContain("the GitHub CLI stays the Git access");
  expect(await readSettings(file)).toMatchObject({ settingsVersion: SETTINGS_VERSION, gitEngine: "gh" });
  // Once is enough: the next start finds the file settled.
  expect((await upgradeSettingsFile(root, settleGitAccess))?.backup).toBeNull();
});

test("an older settings file whose app holds a token keeps the token", async () => {
  fakeGh.restore();
  resetGhCache();
  await saveToken(APP_TOKEN);
  const file = await olderFile({ gitEngine: "cli" });
  await upgradeSettingsFile(root, settleGitAccess);
  expect(await readSettings(file)).toMatchObject({ gitEngine: "cli", gitAccess: "token" });
});

test("an older settings file with gh signed out and no token gets git on this computer", async () => {
  fakeGh.restore();
  fakeGh = installFakeGh({ signedIn: false });
  resetGhCache();
  // A token the app held was not used on the gh engine either.
  await saveToken(APP_TOKEN);
  const file = await olderFile({});
  await upgradeSettingsFile(root, settleGitAccess);
  const saved = await readSettings(file);
  expect(saved.settingsVersion).toBe(SETTINGS_VERSION);
  expect(Object.keys(saved)).not.toContain("gitEngine");
  expect(Object.keys(saved)).not.toContain("gitAccess");
  expect((await getState()).gitAccess).toBe("git");
});

test("a settings file this app wrote is not settled again", async () => {
  // gh is installed and signed in, and still nothing picks it unasked.
  await upgradeSettingsFile(root, settleGitAccess);
  expect((await readState(root)).gitEngine).toBeUndefined();
  expect((await getState()).gitAccess).toBe("git");
});

test("the GitHub account access needs its switch on, and falls back to the token when it goes off", async () => {
  const refused = await put({ gitAccess: "account" });
  expect(refused.status).toBe(400);
  expect(refused.body.error).toContain("GitHub account switch");

  const on = await put({ githubAccount: true, gitAccess: "account" });
  expect(on.status).toBe(200);
  expect(on.body.gitAccess).toBe("account");
  expect(await readState(root)).toMatchObject({ gitEngine: "cli", gitAccess: "account" });
  expect(signInHint()).toBe("authentication required — sign in with GitHub in Settings");

  const off = await put({ githubAccount: false });
  expect(off.body.gitAccess).toBe("token");
  expect(signInHint()).toBe("authentication required — add a GitHub personal access token in Settings");
  // The choice is kept for when the switch comes back on.
  expect((await readState(root)).gitAccess).toBe("account");
  expect(effectiveGitAccess("cli", "account", true)).toBe("account");
});

test("a failed sign-in names the way in the chosen Git access offers", async () => {
  setGitEngine("gh");
  expect(signInHint()).toContain("gh auth login");
  expect(signInHint()).not.toContain("sign in with GitHub");
  setGitEngine("cli");
  expect(signInHint()).toBe("authentication required — add a GitHub personal access token in Settings");
  // Git on this computer is set up outside the app; the hint also names the
  // way in the app offers, which is what makes the page offer the token.
  setAppSignIn("git");
  expect(signInHint()).toContain("git on this computer has no credentials");
  expect(signInHint()).toContain("personal access token");
});
