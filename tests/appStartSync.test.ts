// Automates specs/ui/app-start.feature.md "the data repo is pulled on start":
// the app opens on the latest data, and so does a data folder just picked in
// the UI — in both cases without the user pressing Sync.
//
// What is under test is the order — pull, then read — not git, so the data
// repo is a folder git is faked for (helpers/fakeGit.ts): its pull delivers
// a teammate's feature, which only a pull that ran in time can show. The pull
// ends when the test lets it, not after a time: how busy the computer is
// changes how long a test takes, never what it finds.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyStartupState, handleApi, reloader, syncedOnStart } from "../src/server/api";
import { setGitEngine } from "../src/server/git";
import { writeState } from "../src/server/state";
import { installFakeGh } from "./helpers/binPath";
import { installFakeGit, type FakeGit } from "./helpers/fakeGit";

let root: string;
let home: string;
let fakeGit: FakeGit | null = null;
/** Lets the pull of the last cloneWithIncoming end. */
let arrive: () => void = () => {};
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-start-"));
  // An empty home keeps the developer's own settings file out of the test.
  home = await mkdtemp(join(tmpdir(), "specdriven-start-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  setGitEngine("cli");
});

afterEach(async () => {
  // applyStartupState() fires the app-start sync without awaiting it. Let it
  // finish before teardown, or it runs on into the next test file — and into
  // whatever that file records (tests/telemetry.test.ts saw its git span).
  // A test that failed before its pull was let through ends it here.
  arrive();
  await syncedOnStart();
  reloader.stop();
  fakeGit?.restore();
  fakeGit = null;
  setGitEngine(null);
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

/**
 * A clone (as far as the app can tell: it has a .git) whose next pull brings
 * in `file`, as if a teammate had pushed it. Pulls are recorded in order.
 */
async function cloneWithIncoming(file: string, content: string): Promise<string> {
  const dir = join(root, "data");
  await Bun.write(join(dir, "specs/seed.feature.md"), "# Seed\n");
  await mkdir(join(dir, ".git"));
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  fakeGit = installFakeGit({
    async pull(repoDir) {
      // Held until the test lets it through (arriveWhile): whatever did not
      // wait for the pull is back first, without the file.
      await held;
      await Bun.write(join(repoDir, file), content);
      return { ok: true, conflictedFiles: [], message: `Fast-forward: ${file}` };
    },
  });
  return dir;
}

/**
 * Let the pull end while `waiting` still waits for it. The pause is for what
 * would not wait: it would be back within it, and that fails here. What does
 * wait is never back early, however long the pause really takes.
 */
async function arriveWhile<T>(waiting: Promise<T>): Promise<T> {
  let back = false;
  const mark = () => {
    back = true;
  };
  void waiting.then(mark, mark);
  await Bun.sleep(20);
  expect(back).toBe(false);
  arrive();
  return waiting;
}

async function listFeatureFiles(): Promise<string[]> {
  const res = await handleApi(new Request("http://localhost/api/features"));
  expect(res!.status).toBe(200);
  const data = (await res!.json()) as { features: { fileName: string }[] };
  return data.features.map((f) => f.fileName);
}

test("the data repo is pulled on app start, before the first read", async () => {
  const data = await cloneWithIncoming("specs/quote.feature.md", "# Quote Policy\n");
  // The cron reload is off, so only the app-start pull can bring this in.
  await writeState({ dataRepo: data, reloadFrequencySeconds: 0 }, root);

  await applyStartupState();

  expect(await arriveWhile(listFeatureFiles())).toContain("specs/quote.feature.md");
});

test("picking a data folder pulls it before the client reads it", async () => {
  await writeState({ reloadFrequencySeconds: 0 }, root);
  await applyStartupState();
  const data = await cloneWithIncoming("specs/claim.feature.md", "# Claim\n");

  const res = await arriveWhile(
    handleApi(
      new Request("http://localhost/api/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataRepo: data }),
      }),
    ),
  );
  expect(res!.status).toBe(200);

  // Pulled by the time the switch is confirmed — the client reads next.
  expect(await Bun.file(join(data, "specs/claim.feature.md")).exists()).toBe(true);
  expect(await listFeatureFiles()).toContain("specs/claim.feature.md");
});

test("a data folder that is not a git repo is still selectable", async () => {
  const data = join(root, "plain");
  await Bun.write(join(data, "specs/note.feature.md"), "# Note\n");
  await applyStartupState();

  const res = await handleApi(
    new Request("http://localhost/api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataRepo: data }),
    }),
  );
  expect(res!.status).toBe(200);
  expect(await listFeatureFiles()).toContain("specs/note.feature.md");
});

// specs/ui/app-start.feature.md "The first screen does not wait for the
// push": what was saved in the folder goes up behind the page, not before it.
test("the first read does not wait for the commit and push of what was saved", async () => {
  const dir = join(root, "data");
  await Bun.write(join(dir, "specs/seed.feature.md"), "# Seed\n");
  await mkdir(join(dir, ".git"));
  let pushed!: () => void;
  const pushing = new Promise<void>((resolve) => {
    pushed = resolve;
  });
  let pushEnded = false;
  fakeGit = installFakeGit({
    async syncSavedChanges() {
      await pushing;
      pushEnded = true;
      return { pushed: true, message: "saved scenarios committed and pushed" };
    },
  });
  await writeState({ dataRepo: dir, reloadFrequencySeconds: 0 }, root);
  try {
    await applyStartupState();

    expect(await listFeatureFiles()).toContain("specs/seed.feature.md");
    expect(pushEnded).toBe(false);
  } finally {
    pushed();
  }
  // The sync as a whole still ends with the push.
  await syncedOnStart();
  expect(pushEnded).toBe(true);
});

// specs/app/observability.feature.md "Opening a folder is logged with how
// long it took".
test("opening a folder is logged with its sync and how long the first read waited", async () => {
  const logs = await mkdtemp(join(tmpdir(), "specdriven-start-logs-"));
  const savedFile = process.env.SPECDRIVEN_LOG_FILE;
  const savedDir = process.env.SPECDRIVEN_LOG_DIR;
  delete process.env.SPECDRIVEN_LOG_FILE;
  process.env.SPECDRIVEN_LOG_DIR = logs;
  try {
    const data = await cloneWithIncoming("specs/quote.feature.md", "# Quote Policy\n");
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0 }, root);
    await applyStartupState();
    await handleApi(new Request("http://localhost/api/state?boot=1"));
    const asked = performance.now();
    await arriveWhile(listFeatureFiles());
    const took = performance.now() - asked;
    await listFeatureFiles();
    await syncedOnStart();

    const lines = (await Bun.file(join(logs, "specdriven.log")).text()).trim().split("\n");
    const open = lines.filter((line) => line.includes(" [open] "));
    const number = (line: string, key: string) => Number(new RegExp(` ${key}=(\\d+)`).exec(line)?.[1]);

    const state = open.find((line) => line.includes("[open] state read"))!;
    expect(number(state, "duration_ms")).toBeGreaterThanOrEqual(number(state, "open\\.plugins_ms"));

    // One line for the first read, none for the second.
    const reads = open.filter((line) => line.includes("[open] first read"));
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain('http.path="/api/features"');
    expect(reads[0]).toContain("open.sync_timed_out=false");
    // It waited for the pull: for no longer than the read took, which is all
    // a clock can say of it without the test depending on how fast it ran.
    const waited = number(reads[0]!, "open\\.waited_ms");
    expect(waited).toBeGreaterThanOrEqual(0);
    expect(waited).toBeLessThanOrEqual(Math.ceil(took) + 1);

    const synced = open.find((line) => line.includes("[open] folder synced"))!;
    expect(synced).toContain(`specdriven.folder=${JSON.stringify(data)}`);
    expect(synced).toContain('open.how="app start"');
    // Not readable before the pull was let through, a pause after the read began.
    expect(number(synced, "open\\.readable_ms")).toBeGreaterThanOrEqual(15);
    expect(number(synced, "duration_ms")).toBeGreaterThanOrEqual(number(synced, "open\\.readable_ms"));
  } finally {
    if (savedFile === undefined) delete process.env.SPECDRIVEN_LOG_FILE;
    else process.env.SPECDRIVEN_LOG_FILE = savedFile;
    if (savedDir === undefined) delete process.env.SPECDRIVEN_LOG_DIR;
    else process.env.SPECDRIVEN_LOG_DIR = savedDir;
    await rm(logs, { recursive: true, force: true });
  }
});

// The page's first settings read reports the GitHub CLI's account and hosts,
// and gh answers both over the network: asked one after the other by that
// read, they held the first screen for a second and more.
test("the GitHub CLI is asked for its account and hosts as the app starts, not by the page", async () => {
  const gh = installFakeGh({ enterpriseHosts: ["github.example.com"] });
  try {
    await writeState({ reloadFrequencySeconds: 0 }, root);
    await applyStartupState();
    const asked = (what: string) => gh.calls().some((call) => call.includes(what));
    for (let i = 0; i < 200 && !(asked("api user") && asked("auth status")); i++) await Bun.sleep(10);
    expect(asked("api user")).toBe(true);
    expect(asked("auth status")).toBe(true);
    const before = gh.calls().length;

    const res = await handleApi(new Request("http://localhost/api/state?boot=1"));
    const state = (await res!.json()) as { gh: { signedIn: boolean; login: string; hosts: string[] } };
    expect(state.gh.signedIn).toBe(true);
    expect(state.gh.login).toBe("octo");
    expect(state.gh.hosts).toContain("github.example.com");
    // The answers were there: the page's read asked gh nothing.
    expect(gh.calls().length).toBe(before);
  } finally {
    gh.restore();
  }
});
