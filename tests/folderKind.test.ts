// Automates specs/ui/app-start.feature.md "one field opens a specification
// folder or a code repository" on the server: what kind of folder a path
// names (src/server/folderKind.ts), the route the first-run screen asks
// (POST /api/folder-kind), a folder made on request (PUT /api/state
// initSpecFolder), and specs/app/code-repo-mode.feature.md "Initialize a
// code folder as a specs folder" (POST /api/folder/init-specs).

import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { handleApi, reloader } from "../src/server/api";
import { BUILD_FILES, buildToolAmong, expandHome, folderKind, initSpecFolder, specsSetUpRefusal } from "../src/server/folderKind";
import { readState, writeState } from "../src/server/state";

let root: string;
const saved = {
  SPECDRIVEN_ROOT: process.env.SPECDRIVEN_ROOT,
  SPECDRIVEN_HOME: process.env.SPECDRIVEN_HOME,
  DEMO_MODE: process.env.DEMO_MODE,
  SPECDRIVEN_HOSTED: process.env.SPECDRIVEN_HOSTED,
};

beforeEach(async () => {
  // realpath: macOS hands out /var/… for /private/var/….
  root = await realpath(await mkdtemp(join(tmpdir(), "specdriven-folderkind-")));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = join(root, "home");
  delete process.env.DEMO_MODE;
  delete process.env.SPECDRIVEN_HOSTED;
  await writeState({ reloadFrequencySeconds: 0 }, root);
});

afterEach(async () => {
  reloader.stop();
  await rm(root, { recursive: true, force: true });
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** A folder under the test root holding `entries` — a trailing "/" makes a folder. */
async function folder(name: string, entries: string[] = []): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  for (const entry of entries) {
    if (entry.endsWith("/")) await mkdir(join(dir, entry), { recursive: true });
    else {
      await mkdir(dirname(join(dir, entry)), { recursive: true });
      await writeFile(join(dir, entry), "");
    }
  }
  return dir;
}

function api(path: string, method = "GET", body?: unknown): Promise<Response> {
  return handleApi(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  ) as Promise<Response>;
}

// --- Telling the kinds apart ----------------------------------------------------

test("a folder whose .specdriven holds the Automerge store is a specification folder", async () => {
  const dir = await folder("acme", [".specdriven/automerge/", "specs/", "README.md"]);
  expect(await folderKind(dir, root)).toEqual({ kind: "spec", open: dir, path: dir, name: "acme" });
});

test("the data format marker alone makes a specification folder, as a fresh set-up is pushed", async () => {
  expect((await folderKind(await folder("fresh-yaml", [".specdriven/data-format.yaml"]), root)).kind).toBe("spec");
  expect((await folderKind(await folder("fresh-json", [".specdriven/data-format.json"]), root)).kind).toBe("spec");
});

test("a specification folder that also holds a build file is still a specification folder", async () => {
  const dir = await folder("acme", [".specdriven/automerge/", "specs/", "package.json"]);
  expect((await folderKind(dir, root)).kind).toBe("spec");
});

test(".specdriven and specs folders with no specdriven.app data in them open as code", async () => {
  expect((await folderKind(await folder("both-empty", [".specdriven/", "specs/"]), root)).kind).toBe("code");
  expect((await folderKind(await folder("only-specs", ["specs/", "notes.md"]), root)).kind).toBe("code");
  expect((await folderKind(await folder("only-data", [".specdriven/issue-images/", "notes.md"]), root)).kind).toBe("code");
});

test("a folder with a well-known build tool's file is a code repository, named by the tool", async () => {
  const cases: Array<[file: string, tool: string]> = [
    ["pom.xml", "Maven"],
    ["package.json", "npm"],
    ["build.gradle.kts", "Gradle"],
    ["Cargo.toml", "Cargo"],
    ["go.mod", "Go"],
    ["pyproject.toml", "Python"],
    ["Makefile", "Make"],
    ["App.sln", ".NET"],
  ];
  for (const [file, tool] of cases) {
    const dir = await folder(`code-${file}`, [file, "src/"]);
    expect(await folderKind(dir, root)).toEqual({
      kind: "code",
      open: dir,
      path: dir,
      name: `code-${file}`,
      buildTool: tool,
    });
  }
});

test("a code repository's specs link does not make it a specification folder", async () => {
  const specs = await folder("acme-specs", [".specdriven/automerge/", "specs/"]);
  // The app's own checkout: a settings folder, a build file, and the link.
  const dir = await folder("acme-app", [".specdriven/", "package.json"]);
  await symlink(join(specs, "specs"), join(dir, "specs"));
  expect((await folderKind(dir, root)).kind).toBe("code");
  // With no build file either, it is code all the same.
  const bare = await folder("acme-docs", [".specdriven/"]);
  await symlink(join(specs, "specs"), join(bare, "specs"));
  expect(await folderKind(bare, root)).toEqual({ kind: "code", open: bare, path: bare, name: "acme-docs" });
});

test("any other folder opens as code, nothing asked — empty, named specs-…, or holding notes", async () => {
  for (const [name, entries] of [
    ["billing", []],
    ["specs-billing", []],
    ["specs-cloned", [".git/", ".DS_Store"]],
    ["notes", ["notes.md"]],
  ] as const) {
    const dir = await folder(name, [...entries]);
    expect(await folderKind(dir, root)).toEqual({ kind: "code", open: dir, path: dir, name });
  }
});

test("a missing path and a file are reported as such", async () => {
  const missing = join(root, "nope");
  expect(await folderKind(missing, root)).toEqual({ kind: "missing", open: missing, path: missing, name: "nope" });
  const file = join(root, "notes.txt");
  await writeFile(file, "hello\n");
  expect((await folderKind(file, root)).kind).toBe("not-a-folder");
});

test("a repository url is a url, whatever is on disk", async () => {
  const url = "https://github.com/acme/specs-billing";
  expect(await folderKind(` ${url} `, root)).toEqual({ kind: "url", open: url, path: url, name: url });
  expect((await folderKind("https://gitlab.example.com/acme/specs.git", root)).kind).toBe("url");
});

test("a relative path is read against the app's folder, and ~ is the home folder", async () => {
  await folder("rel", ["pom.xml"]);
  expect(await folderKind("rel", root)).toMatchObject({ kind: "code", open: "rel", path: join(root, "rel") });
  expect(expandHome("~")).toBe(homedir());
  expect(expandHome("~/work/specs-a")).toBe(join(homedir(), "work/specs-a"));
  expect(expandHome("/tmp/~/x")).toBe("/tmp/~/x");
  expect(await folderKind("~/no-such-folder-specdriven-test", root)).toMatchObject({
    kind: "missing",
    open: join(homedir(), "no-such-folder-specdriven-test"),
  });
});

test("the build files name each tool, exact names before project-named ones", () => {
  expect(buildToolAmong(["README.md", "src"])).toBeNull();
  expect(buildToolAmong(["Acme.csproj", "pom.xml"])).toBe("Maven");
  expect(buildToolAmong(["Acme.xcodeproj"])).toBe("Xcode");
  expect(new Set(BUILD_FILES.map(([file]) => file)).size).toBe(BUILD_FILES.length);
});

// --- Setting one up -------------------------------------------------------------

test("initSpecFolder adds .specdriven, specs and the data format marker, leaving what is there", async () => {
  const dir = await folder("specs-billing", ["specs/", "specs/a.feature.md"]);
  expect(await initSpecFolder(dir)).toEqual([".specdriven/data-format.yaml", ".specdriven/data-format.json"]);
  expect(await initSpecFolder(dir)).toEqual([]);
  expect((await readdir(dir)).sort()).toEqual([".specdriven", "specs"]);
  expect(await readdir(join(dir, "specs"))).toEqual(["a.feature.md"]);
  expect((await folderKind(dir, root)).kind).toBe("spec");
});

test("a plugin marketplace, a code project and a specs folder are not set up; any other folder is", async () => {
  expect(await specsSetUpRefusal(await folder("market", ["marketplace.json", "plugins/"]))).toBe(
    "market is a plugin marketplace (it has marketplace.json), not a specs folder",
  );
  expect(await specsSetUpRefusal(await folder("claude-market", [".claude-plugin/marketplace.json"]))).toBe(
    "claude-market is a plugin marketplace (it has .claude-plugin/marketplace.json), not a specs folder",
  );
  expect(await specsSetUpRefusal(await folder("app", ["src/", "README.md"]))).toBe(
    "app holds source code (it has a src folder), not specs",
  );
  expect(await specsSetUpRefusal(await folder("service", ["pom.xml", "README.md"]))).toBe(
    "service is a code project (it has pom.xml, Maven's), not a specs folder",
  );
  expect(await specsSetUpRefusal(await folder("web", ["package.json"]))).toBe("web is a code project (it has package.json, npm's), not a specs folder");
  expect(await specsSetUpRefusal(await folder("dotnet", ["Shop.sln"]))).toBe("dotnet is a code project (it has Shop.sln, .NET's), not a specs folder");
  expect(await specsSetUpRefusal(await folder("specs-done", [".specdriven/automerge/"]))).toBe("specs-done is a specs folder already");
  expect(await specsSetUpRefusal(join(root, "nowhere"))).toBe(`There is no folder at ${join(root, "nowhere")}`);
  // A file named src, or a marketplace.json folder, is not what is refused.
  expect(await specsSetUpRefusal(await folder("docs", ["README.md", "notes.md", "src", "marketplace.json/"]))).toBeNull();
  expect(await specsSetUpRefusal(await folder("empty"))).toBeNull();
});

// --- The routes -----------------------------------------------------------------

test("POST /api/folder-kind answers the kind of the folder at a path", async () => {
  const dir = await folder("shop", ["pom.xml"]);
  const res = await api("/api/folder-kind", "POST", { path: dir });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ kind: "code", open: dir, path: dir, name: "shop", buildTool: "Maven" });
  expect((await api("/api/folder-kind", "POST", { path: "  " })).status).toBe(400);
  expect((await api("/api/folder-kind", "POST", {})).status).toBe(400);
});

test("the demo and the hosted app tell no folder's kind", async () => {
  const dir = await folder("shop", ["pom.xml"]);
  process.env.DEMO_MODE = "1";
  expect((await api("/api/folder-kind", "POST", { path: dir })).status).toBe(403);
  delete process.env.DEMO_MODE;
  process.env.SPECDRIVEN_HOSTED = "1";
  expect((await api("/api/folder-kind", "POST", { path: dir })).status).toBe(403);
});

test("PUT /api/state initSpecFolder sets up the picked folder and opens it as specifications", async () => {
  const dir = await folder("specs-billing");
  const res = await api("/api/state", "PUT", { dataRepo: dir, initSpecFolder: true });
  expect(res.status).toBe(200);
  expect((await stat(join(dir, ".specdriven"))).isDirectory()).toBe(true);
  expect((await stat(join(dir, "specs"))).isDirectory()).toBe(true);
  expect((await readState(root)).dataRepo).toBe(dir);
  expect((await folderKind(dir, root)).kind).toBe("spec");
});

test("a folder made on request starts as a specification folder", async () => {
  const fresh = join(root, "new", "specs-claims");
  const made = await api("/api/state", "PUT", { dataRepo: fresh, createDataRepo: true, initSpecFolder: true });
  expect(made.status).toBe(200);
  expect((await folderKind(fresh, root)).kind).toBe("spec");
});

test("initSpecFolder makes nothing at a path that names no folder", async () => {
  const missing = join(root, "typo");
  const res = await api("/api/state", "PUT", { dataRepo: missing, initSpecFolder: true });
  expect(res.status).toBe(404);
  expect(await stat(missing).catch(() => null)).toBeNull();
});

// --- Initialize a code folder as a specs folder ------------------------------

/** Runs git in `dir`, its output as text. */
async function git(dir: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawnSync(["git", ...args], { cwd: dir, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
  return proc.stdout.toString();
}

/** A git repository holding `entries`, all committed. */
async function repo(name: string, entries: string[]): Promise<string> {
  const dir = await folder(name, entries);
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "config", "user.name", "Ada");
  await git(dir, "config", "user.email", "ada@example.com");
  await git(dir, "config", "commit.gpgsign", "false");
  await writeFile(join(dir, "keep.txt"), "kept\n");
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", "start");
  return dir;
}

test("POST /api/folder/init-specs sets up the open code folder and commits only what it wrote", async () => {
  const dir = await repo("handbook", ["README.md", "notes/"]);
  expect((await api("/api/state", "PUT", { openCodeRepo: dir })).status).toBe(200);
  const res = await api("/api/folder/init-specs", "POST");
  expect(res.status).toBe(200);
  const body = (await res.json()) as { dir: string; written: string[]; committed: boolean };
  expect(body).toEqual({
    dir,
    written: [".specdriven/data-format.yaml", ".specdriven/data-format.json", "project-settings.yaml"],
    committed: true,
  });
  expect((await folderKind(dir, root)).kind).toBe("spec");
  // Its own README stays; the commit holds the set-up files alone.
  expect(await Bun.file(join(dir, "README.md")).text()).toBe("");
  expect((await git(dir, "log", "-1", "--format=%s", "--name-only")).trim().split("\n").filter(Boolean)).toEqual([
    "Set up specifications",
    ".specdriven/data-format.json",
    ".specdriven/data-format.yaml",
    "project-settings.yaml",
  ]);
  expect(await git(dir, "status", "--porcelain")).toBe("");
  expect(await Bun.file(join(dir, "keep.txt")).text()).toBe("kept\n");
  // Set up, it is refused a second time.
  expect((await api("/api/folder/init-specs", "POST")).status).toBe(400);
});

test("a folder with no README gets one, and a folder that is no git repository is set up all the same", async () => {
  const dir = await folder("plain", ["notes.md"]);
  expect((await api("/api/state", "PUT", { openCodeRepo: dir })).status).toBe(200);
  const res = await api("/api/folder/init-specs", "POST");
  expect(res.status).toBe(200);
  expect(((await res.json()) as { written: string[]; committed: boolean })).toMatchObject({
    written: expect.arrayContaining(["README.md"]),
    committed: false,
  });
  expect(await Bun.file(join(dir, "README.md")).text()).toStartWith("# plain\n");
});

test("a plugin marketplace and a code project are refused, and nothing is written", async () => {
  for (const [name, entries, reason] of [
    ["market", ["marketplace.json", "plugins/"], "plugin marketplace"],
    ["shop", ["package.json", "src/"], "src folder"],
    ["service", ["pom.xml", "docs/"], "code project (it has pom.xml"],
  ] as const) {
    const dir = await repo(name, [...entries]);
    expect((await api("/api/state", "PUT", { openCodeRepo: dir })).status).toBe(200);
    const res = await api("/api/folder/init-specs", "POST");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain(reason);
    expect(await stat(join(dir, ".specdriven")).catch(() => null)).toBeNull();
    expect(await git(dir, "status", "--porcelain")).toBe("");
  }
});

test("a repository with uncommitted changes is refused, since a specs folder's sync would commit them", async () => {
  const dir = await repo("handbook", ["README.md"]);
  await writeFile(join(dir, "draft.md"), "not mine to commit\n");
  expect((await api("/api/state", "PUT", { openCodeRepo: dir })).status).toBe(200);
  const res = await api("/api/folder/init-specs", "POST");
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toBe(
    "handbook has uncommitted changes: commit or stash them first — a specs folder's sync commits and pushes everything in it",
  );
  expect(await stat(join(dir, ".specdriven")).catch(() => null)).toBeNull();
  expect(await git(dir, "status", "--porcelain")).toBe("?? draft.md\n");
  // Committed, it is set up.
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", "draft");
  expect((await api("/api/folder/init-specs", "POST")).status).toBe(200);
});

test("only a folder opened as code is initialized, and never in the demo or the hosted app", async () => {
  const specs = await folder("specs-open", [".specdriven/automerge/", "specs/"]);
  expect((await api("/api/state", "PUT", { dataRepo: specs })).status).toBe(200);
  expect((await api("/api/folder/init-specs", "POST")).status).toBe(409);
  process.env.DEMO_MODE = "1";
  expect((await api("/api/folder/init-specs", "POST")).status).toBe(403);
  delete process.env.DEMO_MODE;
  process.env.SPECDRIVEN_HOSTED = "1";
  expect((await api("/api/folder/init-specs", "POST")).status).toBe(403);
});

test("GET /api/folder/init-specs says beforehand whether the open folder can be initialized, writing nothing", async () => {
  const market = await repo("plugins", ["marketplace.json", "plugins/"]);
  expect((await api("/api/state", "PUT", { openCodeRepo: market })).status).toBe(200);
  const refused = await api("/api/folder/init-specs");
  expect([refused.status, await refused.json()]).toEqual([
    200,
    { ok: false, error: "plugins is a plugin marketplace (it has marketplace.json), not a specs folder" },
  ]);
  expect(await stat(join(market, ".specdriven")).catch(() => null)).toBeNull();
  const notes = await repo("handbook", ["README.md"]);
  expect((await api("/api/state", "PUT", { openCodeRepo: notes })).status).toBe(200);
  const ok = await api("/api/folder/init-specs");
  expect(await ok.json()).toEqual({ ok: true, dir: notes });
  expect(await stat(join(notes, ".specdriven")).catch(() => null)).toBeNull();
  process.env.DEMO_MODE = "1";
  expect((await api("/api/folder/init-specs")).status).toBe(403);
});
