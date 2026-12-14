// Automates specs/ui/ui.feature.md "Edits not committed yet do not keep a
// teammate's changes out".
//
// An edit is written to its file when the editor saves it and committed by
// the next sync. In between it is an uncommitted change, and git refuses a
// merge that has to update a file holding one. The sync's pull was refused
// that way whenever a teammate had pushed an edit to the very file being
// edited here: nothing came in, the sync committed the edit on top of the
// old tip, and its push was turned down as behind the remote — shown as
// "Saved changes are not being pushed", and again on every sync for as long
// as the file was edited before the next one.
//
// Two clones of a bare origin on a local path (helpers/fixtures.ts): `b` is
// the teammate, driven with the git binary; `a` is this computer.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi } from "../src/server/api";
import { pull, setGitEngine } from "../src/server/git";
import { reloadData } from "../src/server/reload";
import { writeState } from "../src/server/state";
import { installFakeGh } from "./helpers/binPath";
import type { FakeGh } from "./helpers/binPath";
import { gitEngines } from "./helpers/engines";
import { git, twoClones } from "./helpers/fixtures";

let root: string;
let home: string;
let fakeGh: FakeGh | null = null;
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-pullsaved-"));
  // An empty home keeps the developer's own settings file out of the test.
  home = await mkdtemp(join(tmpdir(), "specdriven-pullsaved-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
});

afterEach(async () => {
  fakeGh?.restore();
  fakeGh = null;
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

// A file no drift pass reads, so what the tests see is git's doing alone.
// Its first and last lines are far enough apart to merge without a conflict.
const PLAN = "docs/plan.txt";
const LINES = ["first", "two", "three", "four", "five", "six", "last"];
const text = (lines: string[]) => `${lines.join("\n")}\n`;
const SEED = { "specs/seed.feature.md": "# Seed\n", [PLAN]: text(LINES) };
const TEAMMATES = text(["first, from the teammate", ...LINES.slice(1)]);
const MINE = text([...LINES.slice(0, -1), "last, from here"]);
const BOTH = text(["first, from the teammate", ...LINES.slice(1, -1), "last, from here"]);

/** The teammate commits and pushes the plan with its first line changed. */
async function teammatePushes(b: string, content = TEAMMATES): Promise<void> {
  await Bun.write(join(b, PLAN), content);
  await git(b, "commit", "-am", "teammate's edit");
  await git(b, "push");
}

async function out(dir: string, ...args: string[]): Promise<string> {
  return (await git(dir, ...args)).stdout.toString().trim();
}

/** What the page is told with the feature listing: why pushes fail, or null. */
async function reportedSyncProblem(): Promise<string | null> {
  const res = await handleApi(new Request("http://localhost/api/features"));
  expect(res!.status).toBe(200);
  return ((await res!.json()) as { syncProblem: string | null }).syncProblem;
}

for (const engine of gitEngines()) {
  describe(`git engine: ${engine}`, () => {
    beforeEach(() => {
      if (engine === "gh") fakeGh = installFakeGh();
      setGitEngine(engine);
    });

    test("a sync merges a teammate's push into a file with an edit not committed yet, and its own push goes through", async () => {
      const { a: data, b, originDir } = await twoClones(root, SEED);
      await writeState({ dataRepo: "a" }, root);
      // One tick first, so what follows is not the folder's first-tick
      // housekeeping; the teammate starts from what it pushed.
      await reloadData(root);
      await git(b, "pull");

      await teammatePushes(b);
      await Bun.write(join(data, PLAN), MINE);
      const message = await reloadData(root);

      expect(message).not.toContain("push failed");
      // The pull committed the edit, so the push finds it already saved.
      expect(message).toContain("earlier saved changes pushed");
      expect(await reportedSyncProblem()).toBeNull();
      expect(await Bun.file(join(data, PLAN)).text()).toBe(BOTH);
      expect(await out(data, "status", "--porcelain")).toBe("");
      // The remote holds the merge of both edits.
      expect(await out(originDir, "show", `main:${PLAN}`)).toBe(BOTH.trim());
      expect(await out(originDir, "rev-parse", "main")).toBe(await out(data, "rev-parse", "HEAD"));
    });

    test("a pull that may commit saved edits commits them only when the merge is refused for them", async () => {
      const { a, b } = await twoClones(root, SEED);

      // Nothing to merge: the edit stays as it is, for the sync to commit.
      await Bun.write(join(a, PLAN), MINE);
      const before = await out(a, "rev-parse", "HEAD");
      expect((await pull(a, { commitSaved: true })).ok).toBe(true);
      expect(await out(a, "rev-parse", "HEAD")).toBe(before);
      expect(await out(a, "status", "--porcelain")).toBe(`M ${PLAN}`);

      // A teammate's push to another file merges around it, too.
      await Bun.write(join(b, "docs/other.txt"), "other\n");
      await git(b, "add", ".");
      await git(b, "commit", "-m", "another file");
      await git(b, "push");
      expect((await pull(a, { commitSaved: true })).ok).toBe(true);
      expect(await out(a, "status", "--porcelain")).toBe(`M ${PLAN}`);

      // One to the edited file is what git refuses, and what gets it committed.
      await teammatePushes(b);
      const pulled = await pull(a, { commitSaved: true });
      expect(pulled.ok).toBe(true);
      expect(await Bun.file(join(a, PLAN)).text()).toBe(BOTH);
      expect(await out(a, "status", "--porcelain")).toBe("");
      // The edit went in as a save of its own, under the auto-save's wording.
      expect(await out(a, "log", "--format=%s", "-1", "HEAD^1")).toBe(`Edit file: ${PLAN}`);
    });

    test("a file not tracked yet that a teammate pushed too is committed and merged", async () => {
      const { a, b } = await twoClones(root, SEED);
      // Both sides made the same file — as two computers each starting a
      // module do, with a first document that is the same bytes on both.
      await Bun.write(join(b, "docs/new.txt"), "new\n");
      await git(b, "add", ".");
      await git(b, "commit", "-m", "teammate's new file");
      await git(b, "push");
      await Bun.write(join(a, "docs/new.txt"), "new\n");

      const pulled = await pull(a, { commitSaved: true });

      expect(pulled.ok).toBe(true);
      expect(await out(a, "status", "--porcelain")).toBe("");
      expect(await out(a, "log", "--format=%s", "-1", "HEAD^1")).toBe("Add file: docs/new.txt");
    });

    test("a remote out of reach is not asked twice, and the edit is left for the sync to commit", async () => {
      const { a, originDir } = await twoClones(root, SEED);
      await rename(originDir, `${originDir}.away`);
      await Bun.write(join(a, PLAN), MINE);
      const before = await out(a, "rev-parse", "HEAD");

      const pulled = await pull(a, { commitSaved: true });

      expect(pulled.ok).toBe(false);
      expect(await out(a, "rev-parse", "HEAD")).toBe(before);
      expect(await out(a, "status", "--porcelain")).toBe(`M ${PLAN}`);
    });

    test("a pull that may not commit is refused over an edit not committed yet, and changes nothing", async () => {
      const { a, b } = await twoClones(root, SEED);
      await teammatePushes(b);
      await Bun.write(join(a, PLAN), MINE);
      const before = await out(a, "rev-parse", "HEAD");

      const pulled = await pull(a);

      expect(pulled.ok).toBe(false);
      expect(pulled.conflictedFiles).toEqual([]);
      expect(await out(a, "rev-parse", "HEAD")).toBe(before);
      expect(await Bun.file(join(a, PLAN)).text()).toBe(MINE);
    });

    test("edits to the same line, one of them not committed yet, become a merge conflict to resolve", async () => {
      const { a, b } = await twoClones(root, SEED);
      await teammatePushes(b);
      await Bun.write(join(a, PLAN), text(["first, from here", ...LINES.slice(1)]));

      const pulled = await pull(a, { commitSaved: true });

      // A real conflict, which the sync resolves or hands to the dialog —
      // not a pull that brought nothing in.
      expect(pulled.ok).toBe(false);
      expect(pulled.conflictedFiles).toEqual([PLAN]);
      expect(await out(a, "log", "--format=%s", "-1")).toBe(`Edit file: ${PLAN}`);
    });
  });
}
