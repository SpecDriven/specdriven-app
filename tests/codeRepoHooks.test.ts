// The Claude Code hooks Project settings adds to a code repo (specs/app/
// project-settings.feature.md "Claude Code hooks are added to a code repo"):
// src/server/codeRepoHooks.ts writing them into `.claude`, and the script
// itself (src/hooks/), run as Claude Code runs it against a throwaway code
// repo beside a throwaway data folder. Nothing is pushed anywhere.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildHooks, HOOKS_BUNDLE } from "../scripts/build-hooks";
import { exercises, isSourceFile, isTestFile, linksIn, parseDiff, sameTest, surface } from "../src/hooks/specdrivenHooks";
import { handleApi } from "../src/server/api";
import { codeRepoHooksStatus, setCodeRepoHook } from "../src/server/codeRepoHooks";
import { writeState } from "../src/server/state";
import { systemWhich } from "./helpers/binPath";

let root: string;
let data: string;
let code: string;

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

function git(cwd: string, ...args: string[]): string {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString().trim();
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "specdriven-hooks-")));
  data = join(root, "acme-specs");
  code = join(root, "acme-app");
  await mkdir(join(data, "specs"), { recursive: true });
  await mkdir(code);
  git(code, "init", "-q", "-b", "main");
  git(code, "remote", "add", "origin", "git@github.com:acme/acme-app.git");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const settingsFile = () => join(code, ".claude", "settings.json");
const scriptFile = () => join(code, ".claude", "hooks", "specdriven-hooks.mjs");
const settings = async () => JSON.parse(await readFile(settingsFile(), "utf8"));
const OFF = { "discover-specs": "off", "test-links": "off" } as const;

describe("the files in the code repo", () => {
  test("a hook switched on is a script and settings entries that run it, and both go when it is switched off", async () => {
    expect(await codeRepoHooksStatus(code, data)).toEqual({ hooks: OFF });
    expect(await setCodeRepoHook(code, data, "discover-specs", true)).toEqual({ hooks: { ...OFF, "discover-specs": "on" } });
    const command = (id: string) =>
      `"$(command -v node || command -v bun)" "$CLAUDE_PROJECT_DIR/.claude/hooks/specdriven-hooks.mjs" ${id} --specs '../acme-specs/specs'`;
    expect(await settings()).toEqual({
      hooks: { Stop: [{ hooks: [{ type: "command", command: command("discover-specs"), timeout: 60 }] }] },
    });
    expect(await readFile(scriptFile(), "utf8")).toBe(await readFile(HOOKS_BUNDLE, "utf8"));

    expect(await setCodeRepoHook(code, data, "test-links", true)).toEqual({ hooks: { "discover-specs": "on", "test-links": "on" } });
    expect((await settings()).hooks.PostToolUse).toEqual([
      { matcher: "Edit|MultiEdit|Write", hooks: [{ type: "command", command: command("test-links"), timeout: 30 }] },
    ]);
    // Switching on what is on changes nothing.
    const both = await readFile(settingsFile(), "utf8");
    await setCodeRepoHook(code, data, "test-links", true);
    expect(await readFile(settingsFile(), "utf8")).toBe(both);

    // The script stays while one of them needs it.
    expect(await setCodeRepoHook(code, data, "discover-specs", false)).toEqual({ hooks: { ...OFF, "test-links": "on" } });
    expect(existsSync(scriptFile())).toBe(true);
    expect(await setCodeRepoHook(code, data, "test-links", false)).toEqual({ hooks: OFF });
    expect(existsSync(join(code, ".claude"))).toBe(false);
  });

  test("the team's own settings, hooks and files are left as they are", async () => {
    const own = {
      permissions: { allow: ["Bash(npm test)"] },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "./notify.sh" }] }], SessionStart: [] },
    };
    const text = `${JSON.stringify(own, null, 4)}\n`;
    await put(settingsFile(), text);
    await put(join(code, ".claude", "hooks", "own.sh"), "echo mine");
    await setCodeRepoHook(code, data, "test-links", true);
    await setCodeRepoHook(code, data, "discover-specs", true);
    const now = await settings();
    expect(now.permissions).toEqual(own.permissions);
    expect(now.hooks.Stop[0]).toEqual(own.hooks.Stop[0]!);
    expect(now.hooks.Stop).toHaveLength(3);
    await setCodeRepoHook(code, data, "discover-specs", false);
    await setCodeRepoHook(code, data, "test-links", false);
    expect(await readFile(settingsFile(), "utf8")).toBe(text);
    expect(existsSync(scriptFile())).toBe(false);
    expect(existsSync(join(code, ".claude", "hooks", "own.sh"))).toBe(true);
  });

  test("a hook from another version or for another data folder says so, and switching it on again updates it", async () => {
    await setCodeRepoHook(code, data, "test-links", true);
    await writeFile(scriptFile(), "// an older one\n");
    expect((await codeRepoHooksStatus(code, data)).hooks["test-links"]).toBe("outdated");
    expect((await setCodeRepoHook(code, data, "test-links", true)).hooks["test-links"]).toBe("on");

    const edited = await settings();
    delete edited.hooks.PostToolUse;
    await writeFile(settingsFile(), JSON.stringify(edited));
    expect((await codeRepoHooksStatus(code, data)).hooks["test-links"]).toBe("outdated");

    const other = join(root, "other-specs");
    await mkdir(join(other, "specs"), { recursive: true });
    expect((await codeRepoHooksStatus(code, other)).hooks["test-links"]).toBe("elsewhere");
    expect((await setCodeRepoHook(code, other, "test-links", true)).hooks["test-links"]).toBe("on");
    expect(await readFile(settingsFile(), "utf8")).not.toContain("acme-specs");
  });

  test("a settings file that does not parse, and a repo that is not on GitHub, are refused untouched", async () => {
    for (const bad of ["{ // a comment\n}", "[]", '{"hooks": {"Stop": "x"}}']) {
      await put(settingsFile(), bad);
      expect((await codeRepoHooksStatus(code, data)).problem).toContain("fix it by hand");
      await expect(setCodeRepoHook(code, data, "test-links", true)).rejects.toMatchObject({ status: 409 });
      expect(await readFile(settingsFile(), "utf8")).toBe(bad);
    }
    await rm(join(code, ".claude"), { recursive: true });
    git(code, "remote", "set-url", "origin", "https://gitlab.com/acme/acme-app.git");
    await expect(setCodeRepoHook(code, data, "test-links", true)).rejects.toMatchObject({ status: 400 });
    expect(existsSync(join(code, ".claude"))).toBe(false);
  });

  test("the hooks route switches a hook in one of the project's code repos", async () => {
    const saved = process.env.SPECDRIVEN_ROOT;
    process.env.SPECDRIVEN_ROOT = root;
    try {
      await writeFile(join(data, "project-settings.yaml"), "members: []\ncode-repos:\n  - ../acme-app\n");
      await writeState({ dataRepo: data }, root);
      const post = async (body: unknown) => {
        const res = (await handleApi(
          new Request("http://localhost/api/project-settings/hooks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
        ))!;
        return { status: res.status, body: (await res.json()) as { codeRepos?: { claudeHooks: unknown }[] } };
      };
      const on = await post({ codeRepo: "../acme-app", hook: "test-links", on: true });
      expect(on.status).toBe(200);
      expect(on.body.codeRepos![0]!.claudeHooks).toEqual({ hooks: { ...OFF, "test-links": "on" } });
      expect((await post({ codeRepo: "../other", hook: "test-links", on: true })).status).toBe(404);
      expect((await post({ codeRepo: "../acme-app", hook: "format", on: true })).status).toBe(400);
    } finally {
      if (saved === undefined) delete process.env.SPECDRIVEN_ROOT;
      else process.env.SPECDRIVEN_ROOT = saved;
    }
  });
});

test("the checked-in script is built from the hooks as they are (bun scripts/build-hooks.ts)", async () => {
  const { hash } = await buildHooks();
  expect(await readFile(HOOKS_BUNDLE, "utf8")).toContain(`// sources ${hash}\n`);
});

describe("reading code and specs", () => {
  test("new behaviour is what each language offers the rest of the program, and the routes it serves", () => {
    expect(surface(["export async function makeWidget() {}", "export interface Shape {}", "function helper() {}"], "javascript").exports).toEqual(["makeWidget"]);
    expect(surface(["def make_widget(a):", "    def inner():", "def _hidden():", "class Widget:"], "python").exports).toEqual(["make_widget", "Widget"]);
    expect(surface(["func Make(a int) error {", "func (s *Store) Save() {", "func helper() {"], "go").exports).toEqual(["Make", "Save"]);
    expect(
      surface(["public class Quote {", "  public Money price(Policy p) {", "  public String getName() {", "  private void x() {"], "java").exports,
    ).toEqual(["Quote", "price"]);
    expect(surface(["data class Quote(val a: Int)", "fun Quote.price(): Money {", "private fun x() {"], "kotlin").exports).toEqual(["Quote", "price"]);
    expect(
      surface(['["POST", "/api/w", make],', 'app.get("/w/:id", show);', '@router.delete("/w/{id}")', '@PostMapping("/w")', 'cache.get("/w")'], "javascript").routes,
    ).toEqual(["POST /api/w", "GET /w/:id", "DELETE /w/{id}", "POST /w"]);
    expect(exercises('get("/w/7")', "route", "GET /w/:id")).toBe(true);
    expect(exercises("makeWidgets()", "export", "makeWidget")).toBe(false);
  });

  test("tests and sources are told apart by path, and built or hidden files are neither", () => {
    for (const path of ["tests/a.test.ts", "src/a.spec.tsx", "pkg/store_test.go", "src/test/kotlin/QuoteTest.kt", "test_a.py"]) {
      expect([path, isTestFile(path), isSourceFile(path)]).toEqual([path, true, false]);
    }
    for (const path of ["src/a.ts", "pkg/store.go", "app/models.py"]) expect([path, isSourceFile(path)]).toEqual([path, true]);
    for (const path of [".claude/hooks/specdriven-hooks.mjs", "dist/a.js", "vite.config.ts", "src/a.d.ts", "README.md"]) {
      expect([path, isSourceFile(path), isTestFile(path)]).toEqual([path, false, false]);
    }
  });

  test("a changed line that reads like a diff header is content", () => {
    const diff = ["diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1,2 @@", "--- b/x", "+++ b/src/evil.ts", "+const real = 1;"];
    expect(parseDiff(diff.join("\n"))).toEqual([
      { path: "src/a.ts", isNew: false, added: ["++ b/src/evil.ts", "const real = 1;"], removed: ["-- b/x"] },
    ]);
  });

  test("links into this repo are found on any ref, outside code, whatever the default branch is called", () => {
    const at = (url: string) => linksIn(`[test: adds : ${url} ]`, { repos: ["acme/acme-app"], branch: "release/2" })[0];
    expect(at("https://github.com/Acme/acme-app/blob/release/2/tests/a%20b.test.ts#L3")).toMatchObject({ path: "tests/a b.test.ts", line: 3, name: "adds" });
    expect(at("https://github.com/acme/acme-app/blob/abc123/tests/a.test.ts#L3-L9")).toMatchObject({ path: "tests/a.test.ts", line: 3 });
    expect(at("https://github.com/acme/other/blob/main/tests/a.test.ts#L3")).toBeUndefined();
    expect(linksIn("`[test: adds : https://github.com/acme/acme-app/blob/main/t.ts#L3 ]`", { repos: ["acme/acme-app"], branch: "main" })).toEqual([]);
    expect(sameTest("removed (js engine)", "removed (${engine} engine)")).toBe(true);
    expect(sameTest("removed", "removed twice")).toBe(false);
  });
});

describe("a session in the code repo", () => {
  const BLOB = "https://github.com/acme/acme-app/blob/main";
  const spec = () => join(data, "specs", "shop", "cart.feature.md");
  const CART_TEST = 'import { add } from "../src/cart";\n\ntest("an item is added", () => add(1));\n';

  /** Runs the installed script the way its settings entry does, on an event. */
  async function hook(id: string, event: Record<string, unknown>, opts: { cwd?: string; bin?: string; env?: Record<string, string> } = {}) {
    const p = Bun.spawn([opts.bin ?? process.execPath, scriptFile(), id, "--specs", "../acme-specs/specs"], {
      cwd: opts.cwd ?? code,
      stdin: new Blob([JSON.stringify({ cwd: opts.cwd ?? code, ...event })]),
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, TMPDIR: root, TEMP: root, SPECDRIVEN_SPECS_DIR: "", ...opts.env },
    });
    const [out, err, exit] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    expect({ err, exit }).toEqual({ err: "", exit: 0 });
    return out.trim() ? JSON.parse(out) : null;
  }
  const stop = (id: string, more: Record<string, unknown> = {}, opts = {}) => hook(id, { hook_event_name: "Stop", ...more }, opts);

  beforeEach(async () => {
    await put(join(code, "src", "cart.ts"), "export function add(n: number) {\n  return n;\n}\n");
    await put(join(code, "tests", "cart.test.ts"), CART_TEST);
    await put(spec(), `# Cart\n\n## S1: Add an item @v1 [proposed]\n\n- Then: it is there\n\n[test: an item is added : ${BLOB}/tests/cart.test.ts#L3 ]\n`);
    await setCodeRepoHook(code, data, "test-links", true);
    await setCodeRepoHook(code, data, "discover-specs", true);
    git(code, "add", ".");
    git(code, "commit", "-qm", "init");
    git(code, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(code, "checkout", "-qb", "work");
  });

  test("a session that adds nothing ends without a word", async () => {
    expect(await stop("test-links")).toBeNull();
    expect(await stop("discover-specs")).toBeNull();
    // A changed signature is not new behaviour.
    await put(join(code, "src", "cart.ts"), "export function add(n: number, m = 1) {\n  return n * m;\n}\n");
    expect(await stop("discover-specs")).toBeNull();
  });

  test("a new test must be linked from a scenario before the session ends", async () => {
    await put(join(code, "tests", "cart.test.ts"), `${CART_TEST}test("an item is taken out", () => {});\n`);
    const first = await stop("test-links", { session_id: "s1" });
    expect(first.decision).toBe("block");
    expect(first.reason).toContain('tests/cart.test.ts#L4 "an item is taken out"');
    expect(first.reason).not.toContain("an item is added");
    expect(first.reason).toContain(`${BLOB}/<path>#L<line>`);
    // Carrying on because of it, and a later turn, are not stopped for it again; another session is.
    expect(await stop("test-links", { session_id: "s1", stop_hook_active: true })).toBeNull();
    expect(await stop("test-links", { session_id: "s1" })).toBeNull();
    expect((await stop("test-links", { session_id: "s2" })).decision).toBe("block");

    await writeFile(spec(), `${await readFile(spec(), "utf8")}[test: an item is taken out : ${BLOB}/tests/cart.test.ts#L4 ]\n`);
    expect(await stop("test-links", { session_id: "s3" })).toBeNull();
  });

  test("links follow a test that moved, and one whose test is gone is reported", async () => {
    const file = join(code, "tests", "cart.test.ts");
    await put(file, `// a line\n// another\n${CART_TEST}`);
    const edit = await hook("test-links", { hook_event_name: "PostToolUse", tool_input: { file_path: file } });
    expect(edit.hookSpecificOutput.additionalContext).toContain("tests/cart.test.ts#L5 (moved from line 3)");
    expect(await readFile(spec(), "utf8")).toContain("[test: an item is added : https://github.com/acme/acme-app/blob/main/tests/cart.test.ts#L5 ]");

    // Renamed to another file: the same test, not a new one.
    await rm(file);
    await put(join(code, "tests", "basket.test.ts"), CART_TEST);
    expect((await stop("test-links")).systemMessage).toContain("Re-anchored 1");
    expect(await readFile(spec(), "utf8")).toContain("tests/basket.test.ts#L3 ]");

    await put(join(code, "tests", "basket.test.ts"), 'test("something else", () => {});\n');
    const broken = await stop("test-links");
    expect(broken.decision).toBe("block");
    expect(broken.reason).toContain("specs/shop/cart.feature.md:7");
  });

  test("behaviour no scenario describes is handed back as specs to write, once a session", async () => {
    await put(join(code, "src", "coupon.ts"), "export function redeem() {}\nrouter.post('/coupons', redeem);\n");
    await put(join(code, "tests", "coupon.test.ts"), 'test("a coupon is redeemed", () => redeem());\n');
    const first = await stop("discover-specs", { session_id: "s1" });
    expect(first.decision).toBe("block");
    expect(first.reason).toContain("src/coupon.ts (new file");
    expect(first.reason).toContain("redeem — exercised by tests/coupon.test.ts, which no scenario links");
    expect(first.reason).toContain("route POST /coupons — no test names it");
    expect(await stop("discover-specs", { session_id: "s1" })).toBeNull();
    // Only what is new since is asked about next.
    await put(join(code, "src", "gift.ts"), "export function wrap() {}\n");
    const next = await stop("discover-specs", { session_id: "s1" });
    expect(next.reason).toContain("wrap");
    expect(next.reason).not.toContain("redeem");

    await put(join(data, "specs", "shop", "coupons.feature.md"), `# Coupons\n\n## S1: Redeem @v1 [proposed]\n\n[test: a coupon is redeemed : ${BLOB}/tests/coupon.test.ts#L1 ]\n`);
    expect((await stop("discover-specs", { session_id: "s2" })).reason).not.toContain("redeem —");
  });

  test("a worktree finds the specs beside the main checkout, and another repository is not looked at", async () => {
    const tree = join(code, ".claude", "worktrees", "fix");
    git(code, "worktree", "add", "-q", "-b", "fix", tree);
    await put(join(tree, "src", "gift.ts"), "export function wrap() {}\n");
    expect((await stop("discover-specs", {}, { cwd: tree })).reason).toContain("wrap");
    // The main checkout itself has nothing new, the worktree inside it included.
    expect(await stop("discover-specs")).toBeNull();

    const other = join(root, "other");
    await put(join(other, "tests", "x.test.ts"), 'test("x", () => {});\n');
    git(other, "init", "-q");
    expect(await hook("test-links", { hook_event_name: "PostToolUse", tool_input: { file_path: join(other, "tests", "x.test.ts") } })).toBeNull();
  });

  test("the hooks are silent when switched off for a session, and where the specs are not checked out", async () => {
    await put(join(code, "src", "gift.ts"), "export function wrap() {}\n");
    expect(await stop("discover-specs", {}, { env: { SPECDRIVEN_HOOKS: "off" } })).toBeNull();
    await rm(data, { recursive: true });
    expect(await stop("discover-specs")).toBeNull();
    expect(await stop("test-links")).toBeNull();
  });

  test.skipIf(!systemWhich("node"))("the script runs on Node as it does on Bun", async () => {
    await put(join(code, "src", "gift.ts"), "export function wrap() {}\n");
    expect((await stop("discover-specs", {}, { bin: systemWhich("node")! })).reason).toContain("wrap — no test names it");
  });
});
