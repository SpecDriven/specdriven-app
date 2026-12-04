// Spike A driver: stands up a git remote on this machine, then has the spike
// Worker clone it into a Durable Object, commit, push and pull — and checks
// each result against real git. Run `bun run dev` in another shell first.
//
//   bun drive/git.ts            # every dataset
//   bun drive/git.ts demo       # one of: demo, specs, history

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serveRepos } from "../../../../tests/helpers/gitHttpServer";
import { call, measure, type Measured } from "./lib";
import { copyTree, failed, git, publish, remotes, ROOT, SPECS_DIR, type Step, work } from "./remote";

const HISTORY_COMMITS = Number(process.env.SPIKE_HISTORY_COMMITS ?? 400);

/** A repository that has lived a while: many small commits, each a few edits and a new binary chunk. */
function addHistory(name: string, commits: number): void {
  const tree = join(work, `${name}-seed`);
  const bare = join(remotes, `${name}.git`);
  const pages = readdirSync(join(tree, "specs"), { recursive: true })
    .map(String)
    .filter((path) => path.endsWith(".md"));
  // Three files past the store's 1 MB row, as an image or an attached file would be.
  mkdirSync(join(tree, ".images"), { recursive: true });
  for (let n = 0; n < 3; n++) writeFileSync(join(tree, ".images", `large-${n}.bin`), randomBytes(3 * 1024 * 1024 + n));
  for (let i = 0; i < commits; i++) {
    for (let edit = 0; edit < 3; edit++) {
      const page = join(tree, "specs", pages[(i * 7 + edit * 13) % pages.length]!);
      writeFileSync(page, `${readFileSync(page, "utf8")}\nEdit ${i}.${edit}: ${randomBytes(24).toString("hex")}\n`);
    }
    const chunk = randomBytes(2000 + ((i * 37) % 4000));
    const dir = join(tree, ".specdriven/automerge/spike", `doc-${i % 40}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `changes-${createHash("sha256").update(chunk).digest("hex").slice(0, 16)}.bin`), chunk);
    git(tree, "add", "-A");
    git(tree, "commit", "-q", "-m", `Edit ${i}`);
  }
  git(tree, "push", "-q", bare, "main");
}

/** path → sha256 of every file in a checkout, `.git` left out, keyed as the Worker keys them. */
function manifest(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(dir, rel))) {
      if (entry === ".git") continue;
      const path = rel ? `${rel}/${entry}` : entry;
      if (statSync(join(dir, path)).isDirectory()) walk(path);
      else out[`/repo/${path}`] = createHash("sha256").update(readFileSync(join(dir, path))).digest("hex");
    }
  };
  walk("");
  return out;
}

function sameTree(mine: Record<string, string>, theirs: Record<string, string>): { same: boolean; note: string } {
  const paths = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
  const differing = [...paths].filter((path) => mine[path] !== theirs[path]);
  return {
    same: differing.length === 0,
    note: differing.length === 0 ? `${paths.size} files identical` : `${differing.length} differ, e.g. ${differing.slice(0, 3).join(", ")}`,
  };
}

interface Run {
  dataset: string;
  mode: string;
  ok: boolean;
  problems: string[];
  measured: Record<string, Omit<Measured<unknown>, "value" | "label">>;
  tree?: unknown;
}

async function exercise(dataset: string, depth: number | null, remoteUrl: string): Promise<Run> {
  const mode = depth ? `depth ${depth}` : "full history";
  const name = `${dataset}-${depth ?? "full"}`;
  const remote = `${remoteUrl}/${dataset}.git`;
  const bare = join(remotes, `${dataset}.git`);
  const run: Run = { dataset, mode, ok: true, problems: [], measured: {} };
  const note = (problem: string): void => {
    run.ok = false;
    run.problems.push(problem);
    console.log(`  ✗ ${problem}`);
  };
  const keep = (key: string, measured: Measured<unknown>): void => {
    const { value: _value, label: _label, ...rest } = measured;
    run.measured[key] = rest;
  };

  console.log(`\n== ${dataset}, ${mode}`);
  await call(`/reset?name=${name}`);

  // What real git checks out, to hold the object's tree against.
  const reference = join(work, `${name}-reference`);
  git(work, "clone", "-q", bare, reference);

  const cloned = await measure("clone", () =>
    call<{ steps: Step[]; tree: unknown; databaseBytes: number }>(
      `/git/clone?name=${name}&remote=${encodeURIComponent(remote)}${depth ? `&depth=${depth}` : ""}`,
    ),
  );
  keep("clone", cloned);
  run.tree = { ...(cloned.value.tree as object), databaseBytes: cloned.value.databaseBytes };
  const cloneFailure = failed(cloned.value.steps);
  if (cloneFailure) {
    note(`${cloneFailure.step}: ${cloneFailure.stderr}`);
    return run;
  }
  let compared = sameTree(await call(`/fs/manifest?name=${name}`), manifest(reference));
  if (!compared.same) note(`checkout differs from real git: ${compared.note}`);
  else console.log(`  ✓ checkout matches real git (${compared.note})`);

  const pushed = await measure("commit + push", () => call<{ steps: Step[] }>(`/git/commit-push?name=${name}&note=${name}`));
  keep("commitPush", pushed);
  const pushFailure = failed(pushed.value.steps);
  if (pushFailure) note(`${pushFailure.step}: ${pushFailure.stderr}`);
  const dirty = pushed.value.steps.at(-1)?.stdout.trim();
  if (dirty) note(`tree not clean after the push: ${dirty}`);
  const subject = git(bare, "log", "-1", "--format=%s|%an|%ae", "main");
  if (!subject.startsWith(`Spike edit ${name}|Spike|`)) note(`the remote's last commit is "${subject}"`);
  else console.log(`  ✓ the remote has the commit (${subject})`);
  try {
    git(bare, "fsck", "--strict");
    console.log("  ✓ the remote passes git fsck");
  } catch (error) {
    note(`git fsck on the remote: ${(error as Error).message}`);
  }

  // Someone else pushes; the object pulls.
  git(reference, "pull", "-q");
  writeFileSync(join(reference, "README.md"), `${readFileSync(join(reference, "README.md"), "utf8")}\nAn outside edit for ${name}.\n`);
  git(reference, "commit", "-q", "-am", "Outside edit");
  git(reference, "push", "-q", "origin", "HEAD:main");
  const pulled = await measure("pull", () => call<{ steps: Step[] }>(`/git/pull?name=${name}`));
  keep("pull", pulled);
  const pullFailure = failed(pulled.value.steps);
  if (pullFailure) note(`${pullFailure.step}: ${pullFailure.stderr}`);
  compared = sameTree(await call(`/fs/manifest?name=${name}`), manifest(reference));
  if (!compared.same) note(`tree differs from real git after the pull: ${compared.note}`);
  else console.log(`  ✓ tree matches real git after the pull (${compared.note})`);
  return run;
}

const wanted = process.argv.slice(2);
const datasets: string[] = [];
const want = (name: string): boolean => wanted.length === 0 || wanted.includes(name);

if (want("demo")) {
  publish("demo", (tree) => copyTree(join(ROOT, "demo-data"), tree));
  datasets.push("demo");
}
if (want("specs")) {
  if (existsSync(SPECS_DIR)) {
    publish("specs", (tree) => copyTree(SPECS_DIR, tree));
    datasets.push("specs");
  } else {
    console.log(`No spec repo at ${SPECS_DIR}; skipping that dataset (set SPIKE_SPECS_DIR).`);
  }
}
if (want("history")) {
  publish("history", (tree) => copyTree(join(ROOT, "demo-data"), tree));
  addHistory("history", HISTORY_COMMITS);
  datasets.push("history");
}

const server = serveRepos(remotes);
const runs: Run[] = [];
try {
  for (const dataset of datasets) {
    const bare = join(remotes, `${dataset}.git`);
    console.log(`\n# ${dataset}: ${git(bare, "rev-list", "--count", "main")} commit(s), pack ${git(bare, "count-objects", "-vH").split("\n").find((l) => l.startsWith("size-pack"))}`);
    for (const depth of [null, 1]) runs.push(await exercise(dataset, depth, server.url));
  }
} finally {
  server.stop();
  rmSync(work, { recursive: true, force: true });
}

const out = resolve(import.meta.dir, "results");
mkdirSync(out, { recursive: true });
// A run with a history of another length is kept beside the standard one, not over it.
const file = HISTORY_COMMITS === 400 ? "git.json" : `git-history-${HISTORY_COMMITS}.json`;
writeFileSync(join(out, file), `${JSON.stringify(runs, null, 2)}\n`);
console.log(`\n${runs.filter((run) => run.ok).length} of ${runs.length} runs passed; details in drive/results/${file}`);
process.exit(runs.every((run) => run.ok) ? 0 : 1);
