// Automates specs/app/project-plugin.feature.md on the server: the Project
// plugin's routes serve the files of the specifications folder's code
// repository — the default one in Project settings — with the handlers a
// code repository opened directly is served by, only while the plugin is
// on, and nothing outside that repository. IntelliJ is never started for
// real: the seams in src/server/idea.ts stand in.

import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi, matchApi, reloader } from "../src/server/api";
import { setIgnoreCheck } from "../src/server/files";
import { setIdeaAvailability, setIdeaOpener } from "../src/server/idea";
import { writeState } from "../src/server/state";
import { syncPlugins } from "../src/plugins/host/loader";
import { builtinManifests } from "../src/plugins/builtin/manifests";
import { NO_CODE_REPO } from "../src/plugins/builtin/project/host";

let root: string;
let data: string;
let code: string;
let opened: { file: string; line?: number }[];
const saved = {
  SPECDRIVEN_ROOT: process.env.SPECDRIVEN_ROOT,
  SPECDRIVEN_HOME: process.env.SPECDRIVEN_HOME,
};

const ON = { plugins: { format: 2, enabled: ["specs", "project"] } };
const OFF = { plugins: { format: 2, enabled: ["specs"] } };

/** Write the settings and mount the plugins they list, as a settings save does. */
async function settings(profile: typeof ON | typeof OFF, extra: Record<string, unknown> = {}): Promise<void> {
  await writeState({ dataRepo: data, reloadFrequencySeconds: 0, ...profile, ...extra }, root);
  await syncPlugins(profile);
}

/** The data folder's Project settings: its code repos, and the default when it is not the first. */
async function projectSettings(codeRepos: string[], defaultRepo?: string): Promise<void> {
  await writeFile(
    join(data, "project-settings.yaml"),
    JSON.stringify({ members: [], "code-repos": codeRepos, ...(defaultRepo ? { "default-code-repo": defaultRepo } : {}) }),
  );
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "specdriven-project-")));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = join(root, "home");
  data = join(root, "specs-data");
  code = join(root, "code");
  await mkdir(join(data, "specs"), { recursive: true });
  await writeFile(join(data, "README.md"), "# Specs\n");
  await mkdir(join(code, "src"), { recursive: true });
  await mkdir(join(code, "node_modules", "dep"), { recursive: true });
  await mkdir(join(code, ".git"), { recursive: true });
  await writeFile(join(code, ".git", "HEAD"), "ref: refs/heads/main\n");
  await writeFile(join(code, "README.md"), "# Code\n");
  await writeFile(join(code, "src", "index.ts"), "export const answer = 42;\n");
  await writeFile(join(code, "node_modules", "dep", "i.js"), "");
  await projectSettings(["../code"]);
  // The tree's ignore rules without a git repository: node_modules alone.
  setIgnoreCheck(async (_root, paths) => new Set(paths.filter((p) => p === "node_modules")));
  opened = [];
  setIdeaAvailability(() => true);
  setIdeaOpener(async (file, line) => {
    opened.push(line === undefined ? { file } : { file, line });
  });
  await settings(ON);
});

afterEach(async () => {
  reloader.stop();
  setIgnoreCheck(null);
  setIdeaAvailability(null);
  setIdeaOpener(null);
  await syncPlugins(OFF);
  await rm(root, { recursive: true, force: true });
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function api(path: string, method = "GET", body?: unknown): Promise<Response | null> {
  return handleApi(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  ) as Promise<Response | null>;
}

const q = (path: string) => `?path=${encodeURIComponent(path)}`;

const ROUTES: [string, string][] = [
  ["GET", "/api/project/root"],
  ["GET", "/api/project/files/dir"],
  ["GET", "/api/project/files/file"],
  ["PUT", "/api/project/files/file"],
  ["GET", "/api/project/files/image"],
  ["POST", "/api/project/files/open-in-idea"],
  ["POST", "/api/project/files/pull"],
  ["GET", "/api/project/files/find"],
  ["GET", "/api/project/files/search"],
];

test("Project is a built-in plugin, off until it is turned on", () => {
  const manifest = builtinManifests.find((m) => m.id === "project")!;
  expect(manifest.displayName).toBe("Project");
  expect(manifest.defaultEnabled).toBe(false);
  expect(manifest.paths).toEqual(["/project"]);
});

test("the Project routes are there only while the plugin is on", async () => {
  for (const [method, path] of ROUTES) expect(matchApi(method, path)).not.toBeNull();
  await settings(OFF);
  for (const [method, path] of ROUTES) expect(matchApi(method, path)).toBeNull();
  expect(await api("/api/project/root")).toBeNull();
  expect(await api(`/api/project/files/file${q("README.md")}`)).toBeNull();
});

test("the Project tab is told which code repository the folder has", async () => {
  const res = (await api("/api/project/root"))!;
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ root: code, name: "code" });
});

test("the code repository's tree is listed without .git or what it ignores", async () => {
  const top = (await api(`/api/project/files/dir${q("")}`))!;
  expect(top.status).toBe(200);
  expect(((await top.json()) as { entries: unknown[] }).entries).toEqual([
    { name: "src", path: "src", kind: "dir" },
    { name: "README.md", path: "README.md", kind: "file" },
  ]);
  const src = (await api(`/api/project/files/dir${q("src")}`))!;
  expect(((await src.json()) as { entries: { path: string }[] }).entries.map((e) => e.path)).toEqual(["src/index.ts"]);
});

test("a file of the code repository opens and saves in place", async () => {
  const read = (await api(`/api/project/files/file${q("src/index.ts")}`))!;
  expect(read.status).toBe(200);
  const file = (await read.json()) as { content: string; mtimeMs: number; eol: string };
  expect(file.content).toBe("export const answer = 42;\n");
  expect(file.eol).toBe("lf");

  const save = (await api(`/api/project/files/file${q("src/index.ts")}`, "PUT", {
    content: "export const answer = 43;\n",
    ifMtimeMs: file.mtimeMs,
  }))!;
  expect(save.status).toBe(200);
  expect(await readFile(join(code, "src", "index.ts"), "utf8")).toBe("export const answer = 43;\n");

  // The editor's old time no longer matches: the file is not overwritten.
  const stale = (await api(`/api/project/files/file${q("src/index.ts")}`, "PUT", {
    content: "lost\n",
    ifMtimeMs: file.mtimeMs - 5000,
  }))!;
  expect(stale.status).toBe(409);
  expect(await readFile(join(code, "src", "index.ts"), "utf8")).toBe("export const answer = 43;\n");
});

test("the Project routes serve nothing outside the code repository", async () => {
  for (const path of ["../specs-data/README.md", "/etc/hosts", ".git/HEAD", "src/../../specs-data/README.md"]) {
    expect((await api(`/api/project/files/file${q(path)}`))!.status).toBe(400);
    expect((await api(`/api/project/files/file${q(path)}`, "PUT", { content: "x" }))!.status).toBe(400);
  }
  expect((await api(`/api/project/files/dir${q("..")}`))!.status).toBe(400);
  expect(await readFile(join(data, "README.md"), "utf8")).toBe("# Specs\n");
});

test("a markdown Preview's images are served from the code repository, and nothing else is", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
  await mkdir(join(code, "docs"), { recursive: true });
  await writeFile(join(code, "docs", "logo.png"), png);
  await writeFile(join(code, "docs", "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(join(data, "secret.png"), png);
  await symlink(join(data, "secret.png"), join(code, "docs", "linked.png"));

  const image = (await api(`/api/project/files/image${q("docs/logo.png")}`))!;
  expect(image.status).toBe(200);
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(png);
  const svg = (await api(`/api/project/files/image${q("docs/icon.svg")}`))!;
  expect(svg.headers.get("content-type")).toBe("image/svg+xml");
  expect(svg.headers.get("content-security-policy")).toContain("sandbox");

  // Not an image, not there, outside the repository, or a link out of it.
  expect((await api(`/api/project/files/image${q("src/index.ts")}`))!.status).toBe(415);
  expect((await api(`/api/project/files/image${q("docs/none.png")}`))!.status).toBe(404);
  expect((await api(`/api/project/files/image${q("../specs-data/secret.png")}`))!.status).toBe(400);
  expect((await api(`/api/project/files/image${q("docs/linked.png")}`))!.status).toBe(400);
});

test("the code repository's files are found by name and searched by text", async () => {
  const find = (await api("/api/project/files/find?q=index"))!;
  expect(find.status).toBe(200);
  expect(((await find.json()) as { results: { path: string }[] }).results.map((r) => r.path)).toEqual(["src/index.ts"]);

  const search = (await api("/api/project/files/search?q=answer"))!;
  expect(search.status).toBe(200);
  const lines = (await search.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { path?: string; done?: boolean; matches?: unknown });
  expect(lines[0]!.path).toBe("src/index.ts");
  expect(lines.at(-1)!.done).toBe(true);
});

test("Open in IntelliJ from the Project tab runs idea on the code repository's file", async () => {
  const res = (await api("/api/project/files/open-in-idea", "POST", { path: "src/index.ts", line: 1 }))!;
  expect(res.status).toBe(200);
  expect(opened).toEqual([{ file: join(code, "src", "index.ts"), line: 1 }]);
});

test("a folder with no code repository on disk has no project to show", async () => {
  // None named in Project settings.
  await projectSettings([]);
  expect(await (await api("/api/project/root"))!.json()).toEqual({ root: null, name: null });
  const none = (await api(`/api/project/files/dir${q("")}`))!;
  expect(none.status).toBe(404);
  expect(((await none.json()) as { error: string }).error).toBe(NO_CODE_REPO);
  // Named, but its folder is not on this machine.
  await projectSettings(["../not-cloned"]);
  expect(await (await api("/api/project/root"))!.json()).toEqual({ root: null, name: null });
  expect((await api(`/api/project/files/file${q("README.md")}`))!.status).toBe(404);
  expect((await api(`/api/project/files/file${q("README.md")}`, "PUT", { content: "x" }))!.status).toBe(404);
});

test("the Project tab shows the default code repo of Project settings", async () => {
  const other = join(root, "other");
  await mkdir(other, { recursive: true });
  await writeFile(join(other, "main.go"), "package main\n");
  await projectSettings(["../code", "../other"], "../other");
  expect(await (await api("/api/project/root"))!.json()).toEqual({ root: other, name: "other" });
  const top = (await api(`/api/project/files/dir${q("")}`))!;
  expect(((await top.json()) as { entries: { path: string }[] }).entries.map((e) => e.path)).toEqual(["main.go"]);
});

test("a code repository opened directly keeps its own routes, and the Project routes have no folder", async () => {
  await settings(ON, { openCodeRepo: code });
  expect((await api(`/api/files/file${q("README.md")}`))!.status).toBe(200);
  expect((await api("/api/project/root"))!.status).toBe(409);
  expect((await api(`/api/project/files/file${q("README.md")}`))!.status).toBe(409);
});

test("a hosted worker serves no code repository through the Project routes", async () => {
  const before = process.env.SPECDRIVEN_HOSTED;
  process.env.SPECDRIVEN_HOSTED = "1";
  try {
    expect(await (await api("/api/project/root"))!.json()).toEqual({ root: null, name: null });
    expect((await api(`/api/project/files/dir${q("")}`))!.status).toBe(403);
    expect((await api(`/api/project/files/file${q("README.md")}`, "PUT", { content: "x" }))!.status).toBe(403);
    expect(await readFile(join(code, "README.md"), "utf8")).toBe("# Code\n");
  } finally {
    if (before === undefined) delete process.env.SPECDRIVEN_HOSTED;
    else process.env.SPECDRIVEN_HOSTED = before;
  }
});
