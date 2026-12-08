import { test, expect, beforeEach, afterEach, describe } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import {
  DEFAULT_RELOAD_SECONDS,
  normalizeReloadSeconds,
  reloadData,
  createReloadScheduler,
  pullProblem,
  syncDataDir,
} from "../src/server/reload";
import { setGitEngine } from "../src/server/git";
import { writeState } from "../src/server/state";
import { installFakeGh } from "./helpers/binPath";
import type { FakeGh } from "./helpers/binPath";
import { gitEngines } from "./helpers/engines";
import { installFakeGit } from "./helpers/fakeGit";
import { git, stopServers, twoClones } from "./helpers/fixtures";

let dir: string;
let home: string;
let fakeGh: FakeGh | null = null;
const realHome = process.env.SPECDRIVEN_HOME;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specdriven-reload-"));
  // Point the ~/.specdriven fallback (specs/ui/app-start.feature.md) at an
  // empty temp dir, so a developer's own settings file can't configure these
  // tests.
  home = await mkdtemp(join(tmpdir(), "specdriven-reload-home-"));
  process.env.SPECDRIVEN_HOME = home;
});

afterEach(async () => {
  stopServers();
  fakeGh?.restore();
  fakeGh = null;
  setGitEngine(null);
  await rm(dir, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  if (realHome === undefined) delete process.env.SPECDRIVEN_HOME;
  else process.env.SPECDRIVEN_HOME = realHome;
});

// crud-feature.md: reload frequency is "every n seconds", set in
// the Settings screen; unset or invalid values fall back to the default.
test("unset or invalid frequency falls back to the default", () => {
  expect(normalizeReloadSeconds(undefined)).toBe(DEFAULT_RELOAD_SECONDS);
  expect(normalizeReloadSeconds("30")).toBe(DEFAULT_RELOAD_SECONDS);
  expect(normalizeReloadSeconds(-5)).toBe(DEFAULT_RELOAD_SECONDS);
  expect(normalizeReloadSeconds(Number.NaN)).toBe(DEFAULT_RELOAD_SECONDS);
});

test("valid frequencies are floored; 0 (disabled) is preserved", () => {
  expect(normalizeReloadSeconds(30)).toBe(30);
  expect(normalizeReloadSeconds(2.9)).toBe(2);
  expect(normalizeReloadSeconds(0)).toBe(0);
});

test("reload without a configured data repo is skipped", async () => {
  expect(await reloadData(dir)).toContain("skipped");
});

test("reload of a non-git data dir skips the pull instead of failing", async () => {
  await writeState({ dataRepo: "data" }, dir);
  expect(await reloadData(dir)).toContain("skipped pull");
});

test("scheduler runs the task repeatedly at the given frequency", async () => {
  let runs = 0;
  const scheduler = createReloadScheduler(() => {
    runs++;
  });
  scheduler.set(0.01); // 10ms — fractional seconds keep the test fast
  expect(scheduler.seconds).toBe(0.01);
  await Bun.sleep(35);
  scheduler.stop();
  expect(runs).toBeGreaterThanOrEqual(2);
});

test("setting the scheduler to 0 stops it", async () => {
  let runs = 0;
  const scheduler = createReloadScheduler(() => {
    runs++;
  });
  scheduler.set(0.01);
  scheduler.set(0);
  expect(scheduler.seconds).toBe(0);
  await Bun.sleep(30);
  expect(runs).toBe(0);
});

/** A task that counts how many of it run at once. */
function slowTask(ms: number) {
  const seen = { runs: 0, running: 0, most: 0 };
  const task = async () => {
    seen.runs++;
    seen.running++;
    seen.most = Math.max(seen.most, seen.running);
    await Bun.sleep(ms);
    seen.running--;
  };
  return { seen, task };
}

// git-operations.md "sync ticks never overlap".
test("a task slower than the interval is never entered twice", async () => {
  const { seen, task } = slowTask(40);
  const scheduler = createReloadScheduler(task);
  scheduler.set(0.01);
  await Bun.sleep(200);
  scheduler.stop();
  await Bun.sleep(60);
  expect(seen.runs).toBeGreaterThanOrEqual(2);
  expect(seen.most).toBe(1);
});

test("a new frequency set while the task runs does not start a second one beside it", async () => {
  const { seen, task } = slowTask(80);
  const scheduler = createReloadScheduler(task);
  scheduler.set(0.01);
  for (let i = 0; i < 50 && seen.running === 0; i++) await Bun.sleep(5);
  expect(seen.running).toBe(1);
  scheduler.set(0.005);
  expect(scheduler.seconds).toBe(0.005);
  await Bun.sleep(200);
  scheduler.stop();
  await Bun.sleep(100);
  expect(seen.runs).toBeGreaterThanOrEqual(2);
  expect(seen.most).toBe(1);
});

test("a task that throws does not end the schedule", async () => {
  let runs = 0;
  const scheduler = createReloadScheduler(() => {
    runs++;
    throw new Error("tick failed");
  });
  scheduler.set(0.01);
  await Bun.sleep(60);
  scheduler.stop();
  expect(runs).toBeGreaterThanOrEqual(2);
});

// The reload tick (pull + commit/push) runs against a local-path origin on
// the system-git engine, and on all three under SPECDRIVEN_ALL_ENGINES=1
// (helpers/engines.ts).
for (const engine of gitEngines()) {
  describe(`git engine: ${engine}`, () => {
    beforeEach(() => {
      if (engine === "gh") fakeGh = installFakeGh();
      setGitEngine(engine);
    });

    // crud-feature.spec.md "Scenario is automatically saved locally and pushed to
    // GitHub": on the reload tick, after the git pull, saved scenarios are
    // committed and pushed.
    test("reload commits and pushes locally saved scenarios after the pull", async () => {
      const { a: data, originDir } = await twoClones(dir);
      await writeState({ dataRepo: "a" }, dir);

      // an auto-saved (uncommitted) scenario is waiting in the working tree
      await Bun.write(
        join(data, "specs/seed.feature.md"),
        "# Seed\n\n## One @v1 [proposed]\n\nbody\n",
      );

      const message = await reloadData(dir);
      expect(message).toContain("saved scenarios committed and pushed");
      const status = await $`git -C ${data} status --porcelain`.quiet();
      expect(status.stdout.toString().trim()).toBe("");
      const originLog = await $`git -C ${originDir} log --oneline -1`.quiet();
      expect(originLog.stdout.toString()).toContain("Add scenario to Seed: One");
    });

    // specs/ui/ui.feature.md "Auto-save commits say what changed": the title
    // names the feature and the scenario; the body says what happened and
    // ends with the auto-save trailer.
    test("the auto-save commit names the feature and the scenarios that changed", async () => {
      const { a: data, originDir } = await twoClones(dir);
      await writeState({ dataRepo: "a" }, dir);
      const file = join(data, "specs/seed.feature.md");
      await Bun.write(file, "# Seed\n\n## One @v1 [proposed]\n\nbody\n\n## Two @v1 [proposed]\n\nbody\n");
      await git(data, "add", "-A");
      await git(data, "commit", "-m", "seed");

      await Bun.write(file, "# Seed\n\n## One @v1 [proposed]\n\nchanged\n\n## Three @v1 [proposed]\n\nnew\n");
      await reloadData(dir);
      const log = await $`git -C ${originDir} log --format=%s%n%b -1`.quiet();
      const lines = log.stdout.toString().trim().split("\n");
      expect(lines[0]).toBe("Edit Seed: One, Three, Two");
      expect(lines).toContain('- Edit feature: Seed (edit "One"; add "Three"; remove "Two")');
      expect(lines.at(-1)).toBe("Auto-saved by SpecDriven");
    });

    test("reload with a clean tree has nothing to sync", async () => {
      const data = join(dir, "data");
      await $`git init -b main ${data}`.quiet();
      await git(data, "config", "user.email", "test@example.com");
      await git(data, "config", "user.name", "Test");
      await writeState({ dataRepo: "data" }, dir);
      // The first tick stamps the folder's data format marker
      // (specs/app/data-format.feature.md) and commits it; after that a
      // clean tree has nothing to sync.
      const first = await reloadData(dir);
      expect(first).toContain("wrote the data format marker");
      expect(first).toContain("saved scenarios committed");
      expect(await reloadData(dir)).toContain("no saved changes");
    });
  });
}

// specs/ui/app-start.feature.md "The first screen does not wait for the
// push": whoever opens the folder is told it can be read once the pull and
// the drift passes are through, while the commit and the push still run.
test("a tick says the folder can be read before it commits and pushes", async () => {
  const data = join(dir, "data");
  await Bun.write(join(data, "specs/seed.feature.md"), "# Seed\n\n## Story @v1 [proposed]\n\n- line\n");
  const order: string[] = [];
  let pushed!: () => void;
  const pushing = new Promise<void>((resolve) => {
    pushed = resolve;
  });
  const fakeGit = installFakeGit({
    async pull() {
      order.push("pull");
      return { ok: true, conflictedFiles: [], message: "Already up to date." };
    },
    async syncSavedChanges() {
      order.push("push begins");
      await pushing;
      order.push("push ends");
      return { pushed: true, message: "saved scenarios committed and pushed" };
    },
  });
  try {
    let readable!: () => void;
    const canRead = new Promise<void>((resolve) => {
      readable = resolve;
    });
    const tick = syncDataDir(data, () => {
      order.push("readable");
      readable();
    });
    await canRead;
    // The document the drift pass made is there to read; the push is not over.
    expect(await Bun.file(join(data, ".specdriven/automerge/specs/seed.feature.md/docid")).exists()).toBe(true);
    expect(order).toEqual(["pull", "readable", "push begins"]);
    pushed();
    expect(await tick).toContain("saved scenarios committed and pushed");
    expect(order).toEqual(["pull", "readable", "push begins", "push ends"]);
  } finally {
    pushed();
    fakeGit.restore();
  }
});

test("a reader who asks while a tick waits its turn is told by that tick, once", async () => {
  const data = join(dir, "data");
  await Bun.write(join(data, "specs/seed.feature.md"), "# Seed\n");
  const fakeGit = installFakeGit();
  try {
    let first = 0;
    let second = 0;
    // One tick runs; the next two asked for are one tick, waiting its turn.
    const running = syncDataDir(data);
    const waiting = syncDataDir(data, () => first++);
    const same = syncDataDir(data, () => second++);
    expect(same).toBe(waiting);
    await running;
    expect([first, second]).toEqual([0, 0]);
    await waiting;
    expect([first, second]).toEqual([1, 1]);
  } finally {
    fakeGit.restore();
  }
});

test("a tick that fails still lets its reader go", async () => {
  const data = join(dir, "data");
  await Bun.write(join(data, "specs/seed.feature.md"), "# Seed\n");
  const fakeGit = installFakeGit({
    async pull() {
      throw new Error("git fell over");
    },
  });
  try {
    let told = 0;
    await expect(syncDataDir(data, () => told++)).rejects.toThrow("git fell over");
    await Bun.sleep(0);
    expect(told).toBe(1);
  } finally {
    fakeGit.restore();
  }
});

// specs/ui/navigation.feature.md "a link opens on synced data": a link
// followed behind a failed pull words its miss by the pull, so the tick
// keeps why the last one failed — and forgets it once a pull goes through.
test("a pull that cannot reach the remote is kept as the folder's pull problem", async () => {
  setGitEngine("cli");
  const { a, originDir } = await twoClones(dir);
  expect(pullProblem(a)).toBeNull();
  await syncDataDir(a);
  expect(pullProblem(a)).toBeNull();

  const gone = `${originDir}.gone`;
  await $`mv ${originDir} ${gone}`.quiet();
  await syncDataDir(a);
  expect(pullProblem(a)).toBeTruthy();

  await $`mv ${gone} ${originDir}`.quiet();
  await syncDataDir(a);
  expect(pullProblem(a)).toBeNull();
});
