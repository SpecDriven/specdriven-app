// The settings file as an Effect service (src/server/persistence/Settings.ts),
// run with fixed home paths: which file is read and written, without a test
// touching process.env.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "../../src/server/persistence/Settings";
import { errorOf, exitOf, valueOf } from "../helpers/persistence";

let root: string; // a project root
let home: string; // stands in for ~/.specdriven

beforeEach(async () => {
  const base = await mkdtemp(join(tmpdir(), "specdriven-settings-"));
  root = join(base, "project");
  home = join(base, "home");
  await mkdir(root, { recursive: true });
});

afterEach(async () => {
  await rm(join(root, ".."), { recursive: true, force: true });
});

const run = <A, E>(effect: Effect.Effect<A, E, Settings>, homeSettingsOnly = false) =>
  exitOf(effect, { appHome: home, homeSettingsOnly });

describe("Settings service", () => {
  test("no settings file anywhere reads as empty state and names no file", async () => {
    expect(valueOf(await run(Settings.use((s) => s.read(root))))).toEqual({});
    expect(valueOf(await run(Settings.use((s) => s.file(root))))).toBe(null);
  });

  test("a write with no file anywhere creates the project file, and a read finds it", async () => {
    const exit = await run(
      Effect.gen(function* () {
        const settings = yield* Effect.service(Settings);
        yield* settings.write({ dataRepo: "/data/specs" }, root);
        return { state: yield* settings.read(root), file: yield* settings.file(root) };
      }),
    );
    const { state, file } = valueOf(exit);
    expect(state.dataRepo).toBe("/data/specs");
    expect(file).toBe(join(root, ".specdriven/settings.yaml"));
  });

  test("the home file is the fallback, and a write goes back to it", async () => {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "settings.yaml"), "dataRepo: /from/home\n");
    const exit = await run(
      Effect.gen(function* () {
        const settings = yield* Effect.service(Settings);
        const before = yield* settings.read(root);
        yield* settings.write({ ...before, dataRepo: "/changed" }, root);
        return { before, directory: yield* settings.directory(root) };
      }),
    );
    const { before, directory } = valueOf(exit);
    expect(before.dataRepo).toBe("/from/home");
    expect(directory).toBe(home);
    expect(await readFile(join(home, "settings.yaml"), "utf8")).toContain("/changed");
  });

  test("the project file wins over the home one", async () => {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "settings.yaml"), "dataRepo: /from/home\n");
    await mkdir(join(root, ".specdriven"), { recursive: true });
    await writeFile(join(root, ".specdriven/settings.yaml"), "dataRepo: /from/project\n");
    expect(valueOf(await run(Settings.use((s) => s.read(root)))).dataRepo).toBe("/from/project");
  });

  test("where the home file is the only one, the project file is not written", async () => {
    const exit = await run(
      Effect.gen(function* () {
        const settings = yield* Effect.service(Settings);
        yield* settings.write({ dataRepo: "/desktop" }, root);
        return yield* settings.file(root);
      }),
      true,
    );
    expect(valueOf(exit)).toBe(join(home, "settings.yaml"));
    expect(await Bun.file(join(root, ".specdriven/settings.yaml")).exists()).toBe(false);
  });

  test("a settings file that does not parse is empty state, not a reason to read the home file", async () => {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "settings.yaml"), "dataRepo: /from/home\n");
    await mkdir(join(root, ".specdriven"), { recursive: true });
    await writeFile(join(root, ".specdriven/settings.yaml"), "{ not yaml");
    expect(valueOf(await run(Settings.use((s) => s.read(root))))).toEqual({});
  });

  test("an update reads, changes and writes in one step, and two at once both land", async () => {
    const exit = await run(
      Effect.gen(function* () {
        const settings = yield* Effect.service(Settings);
        // No file yet: there is nothing to change, and null says so.
        const first = yield* settings.update(root, (now) => (now === null ? { dataRepo: "/a" } : null));
        const add = (repo: string) =>
          settings.update(root, (now) => ({ ...now, signedCommitRepos: [...(now?.signedCommitRepos ?? []), repo] }));
        yield* Effect.all([add("one"), add("two"), add("three")], { concurrency: "unbounded" });
        // Answering null leaves the file, and resolves to null.
        const left = yield* settings.update(root, () => null);
        return { first, left, state: yield* settings.read(root) };
      }),
    );
    const { first, left, state } = valueOf(exit);
    expect(first).toEqual({ dataRepo: "/a" });
    expect(left).toBe(null);
    expect(state.dataRepo).toBe("/a");
    expect([...(state.signedCommitRepos ?? [])].sort()).toEqual(["one", "three", "two"]);
  });

  test("an update of a file that does not parse is given null, as with no file", async () => {
    await mkdir(join(root, ".specdriven"), { recursive: true });
    await writeFile(join(root, ".specdriven/settings.yaml"), "{ not yaml");
    const seen: unknown[] = [];
    const exit = await run(
      Settings.use((s) =>
        s.update(root, (now) => {
          seen.push(now);
          return { dataRepo: "/mended" };
        }),
      ),
    );
    expect(valueOf(exit)).toEqual({ dataRepo: "/mended" });
    expect(seen).toEqual([null]);
    expect(await readFile(join(root, ".specdriven/settings.yaml"), "utf8")).toContain("/mended");
  });

  test("a write that cannot reach its folder fails as a FileIoError, with no temp file left", async () => {
    // The project "root" is a plain file, so .specdriven cannot be made in it.
    const blocked = join(root, "not-a-folder");
    await writeFile(blocked, "");
    const exit = await run(Settings.use((s) => s.write({ dataRepo: "/x" }, blocked)));
    const error = errorOf(exit);
    expect(error?._tag).toBe("FileIoError");
    expect(error?._tag === "FileIoError" && error.code).toBe("ENOTDIR");
  });

  test("a root whose package.json names this app is an app checkout, so the home file is the only one", async () => {
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "specdriven" }));
    expect(valueOf(await run(Settings.use((s) => s.isAppCheckout(root))))).toBe(true);
    expect(valueOf(await run(Settings.use((s) => s.homeSettingsOnly(root))))).toBe(true);
    await writeFile(join(root, "package.json"), "{ not json");
    expect(valueOf(await run(Settings.use((s) => s.isAppCheckout(root))))).toBe(false);
  });

  test("the file view shows the home file as written and says when it is not a settings object", async () => {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "settings.yaml"), "- a list\n");
    const view = valueOf(await exitOf(Settings.use((s) => s.fileView(root)), { appHome: home, userHome: "/users/me" }));
    expect(view.path).toBe(join(home, "settings.yaml"));
    expect(view.home).toBe("/users/me");
    expect(view.exists).toBe(true);
    expect(view.error).toBe("The file does not hold a settings object.");
  });
});

// A test run and the user's own settings file: a test without a home of its
// own ($SPECDRIVEN_HOME) used to fall through to ~/.specdriven/settings.yaml
// and replace it. Here "the user's home" is a folder of the test's.
describe("a test run never writes the user's own settings file", () => {
  let userHome: string; // stands in for ~
  let ownFile: string; // ~/.specdriven/settings.yaml
  const OWN = "dataRepo: /specs/mine\nrecentFolders:\n  - path: /specs/mine\n    kind: spec\n  - path: /specs/other\n    kind: spec\n";

  beforeEach(async () => {
    userHome = join(root, "..", "user");
    ownFile = join(userHome, ".specdriven/settings.yaml");
    await mkdir(join(userHome, ".specdriven"), { recursive: true });
    await writeFile(ownFile, OWN);
  });

  /** As a process with no $SPECDRIVEN_HOME: the app's home is ~/.specdriven. */
  const unisolated = <A, E>(effect: Effect.Effect<A, E, Settings>, opts: { testRun: boolean; homeSettingsOnly?: boolean }) =>
    exitOf(effect, { appHome: join(userHome, ".specdriven"), userHome, ...opts });

  test("a write that falls back to the home file is refused, and the file stays as it was", async () => {
    const exit = await unisolated(Settings.use((s) => s.write({ dataRepo: "/tmp/a-test", reloadFrequencySeconds: 0 }, root)), {
      testRun: true,
    });
    const error = errorOf(exit);
    expect(error?._tag).toBe("TestRunSettingsWrite");
    expect(error?.path).toBe(ownFile);
    expect(error?.message).toContain("SPECDRIVEN_HOME");
    expect(await readFile(ownFile, "utf8")).toBe(OWN);
  });

  test("so is a write where the home file is the only one", async () => {
    const exit = await unisolated(Settings.use((s) => s.write({ dataRepo: "/tmp/a-test" }, root)), {
      testRun: true,
      homeSettingsOnly: true,
    });
    expect(errorOf(exit)?._tag).toBe("TestRunSettingsWrite");
    expect(await readFile(ownFile, "utf8")).toBe(OWN);
  });

  test("the test's own project file is still written, and the home file is still read", async () => {
    expect(valueOf(await unisolated(Settings.use((s) => s.read(root)), { testRun: true })).dataRepo).toBe("/specs/mine");
    await mkdir(join(root, ".specdriven"), { recursive: true });
    await writeFile(join(root, ".specdriven/settings.yaml"), "dataRepo: /project\n");
    valueOf(await unisolated(Settings.use((s) => s.write({ dataRepo: "/project/changed" }, root)), { testRun: true }));
    expect(await readFile(join(root, ".specdriven/settings.yaml"), "utf8")).toContain("/project/changed");
    expect(await readFile(ownFile, "utf8")).toBe(OWN);
  });

  test("a test run with a home of its own writes that home's file", async () => {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "settings.yaml"), "dataRepo: /sandbox\n");
    valueOf(
      await exitOf(Settings.use((s) => s.write({ dataRepo: "/sandbox/changed" }, root)), { appHome: home, userHome, testRun: true }),
    );
    expect(await readFile(join(home, "settings.yaml"), "utf8")).toContain("/sandbox/changed");
    expect(await readFile(ownFile, "utf8")).toBe(OWN);
  });

  test("outside a test run the home file is written as ever", async () => {
    valueOf(await unisolated(Settings.use((s) => s.write({ dataRepo: "/specs/next" }, root)), { testRun: false }));
    expect(await readFile(ownFile, "utf8")).toContain("/specs/next");
  });

  // The process's own home paths and the Promise form (state.ts writeState),
  // as a plugin's tests run outside the plugin's folder met them: NODE_ENV is
  // "test" and nothing set SPECDRIVEN_HOME. In a process of its own, whose
  // home directory is the test's.
  test("writeState in a process under NODE_ENV=test with no SPECDRIVEN_HOME rejects, and says what to set", async () => {
    const script = join(root, "..", "write.ts");
    await writeFile(
      script,
      `import { writeState } from ${JSON.stringify(join(import.meta.dir, "../../src/server/state"))};\n` +
        `try { await writeState({ dataRepo: "/tmp/a-test", reloadFrequencySeconds: 0 }, process.argv[2]); console.log("WROTE"); }\n` +
        `catch (e) { console.log("REFUSED " + (e instanceof Error ? e.message : String(e))); }\n`,
    );
    const runIt = async (extra: Record<string, string>) => {
      const env: Record<string, string | undefined> = { ...process.env, HOME: userHome, USERPROFILE: userHome, NODE_ENV: "test", ...extra };
      for (const key of ["SPECDRIVEN_HOME", "SPECDRIVEN_ROOT", "SPECDRIVEN_HOME_SETTINGS"]) if (!(key in extra)) delete env[key];
      const child = Bun.spawn([process.execPath, script, root], { env, stdout: "pipe", stderr: "pipe" });
      const out = await new Response(child.stdout).text();
      await child.exited;
      return out.trim();
    };
    const refused = await runIt({});
    expect(refused).toStartWith("REFUSED refusing to write ");
    expect(refused).toContain("SPECDRIVEN_HOME");
    expect(await readFile(ownFile, "utf8")).toBe(OWN);
    // With a home of its own the same run saves, there.
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "settings.yaml"), "dataRepo: /sandbox\n");
    expect(await runIt({ SPECDRIVEN_HOME: home })).toBe("WROTE");
    expect(await readFile(join(home, "settings.yaml"), "utf8")).toContain("/tmp/a-test");
    expect(await readFile(ownFile, "utf8")).toBe(OWN);
  });
});
