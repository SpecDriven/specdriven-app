// Spike B driver: the app's document store inside a Durable Object. Clones
// a real data repo into the object, loads every Automerge document with the
// app's own DocStore, edits one, pushes — then reads that edit back on this
// machine with the app's store on an ordinary clone, as the desktop app would.
//
//   bun drive/docs.ts            # the spec repo beside this one
//   bun drive/docs.ts demo       # the checked-in demo dataset

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadFeatureDoc } from "../../../../src/server/automerge/store";
import { serveRepos } from "../../../../tests/helpers/gitHttpServer";
import { call, measure } from "./lib";
import { copyTree, failed, git, publish, remotes, ROOT, SPECS_DIR, type Step, work } from "./remote";

const dataset = process.argv[2] === "demo" || !existsSync(SPECS_DIR) ? "demo" : "specs";
publish(dataset, (tree) => copyTree(dataset === "demo" ? join(ROOT, "demo-data") : SPECS_DIR, tree));
const server = serveRepos(remotes);
const name = `docs-${dataset}`;
const note = `Edited in a Durable Object at ${new Date().toISOString()}.`;
const results: Record<string, unknown> = { dataset };
let ok = true;
const check = (passed: boolean, what: string): void => {
  console.log(`  ${passed ? "✓" : "✗"} ${what}`);
  if (!passed) ok = false;
};

try {
  await call(`/reset?name=${name}`);
  const cloned = await call<{ steps: Step[] }>(`/git/clone?name=${name}&depth=1&remote=${encodeURIComponent(`${server.url}/${dataset}.git`)}`);
  if (failed(cloned.steps)) throw new Error(`clone failed: ${failed(cloned.steps)!.stderr}`);

  const loaded = await measure("load every document", () => call<Record<string, number>>(`/docs/load?name=${name}`));
  results.load = { ...loaded, value: undefined, ...loaded.value };
  console.log(`  ${JSON.stringify(loaded.value)}`);
  check(loaded.value.documents! > 0 && loaded.value.skipped === 0, `${loaded.value.documents} documents loaded, none skipped`);
  const again = await measure("load them again (already awake)", () => call(`/docs/load?name=${name}`));
  results.reload = { ...again, value: undefined };
  const dropped = await measure("let them go", () => call(`/docs/drop?name=${name}`));
  results.drop = { ...dropped, value: undefined };

  const edited = await measure("edit one feature and save", () =>
    call<{ fileName: string; saved: boolean; headsMoved: boolean; error?: string }>(`/docs/edit?name=${name}&note=${encodeURIComponent(note)}`),
  );
  results.edit = { ...edited, value: undefined, ...edited.value };
  check(edited.value.saved && edited.value.headsMoved, `saved a change to ${edited.value.fileName}`);

  const status = await call<Step>(`/git/run?name=${name}`, { method: "POST", body: JSON.stringify(["status", "--porcelain"]) });
  check(/changes-[0-9a-f]+\.bin/.test(status.stdout), `git sees the new chunk: ${status.stdout.trim()}`);
  const pushed = await call<{ steps: Step[] }>(`/git/commit-push?name=${name}&note=${name}`);
  check(!failed(pushed.steps), "committed and pushed from the object");

  // The other side: an ordinary clone, read with the app's own store under Bun.
  const local = join(work, "local-clone");
  git(work, "clone", "-q", join(remotes, `${dataset}.git`), local);
  const doc = await loadFeatureDoc(local, edited.value.fileName);
  const description = String((doc?.doc as { description?: unknown } | undefined)?.description ?? "");
  check(description.endsWith(note), "the app's store on a local clone reads the object's edit");
  results.ok = ok;
} finally {
  server.stop();
  rmSync(work, { recursive: true, force: true });
}

const out = resolve(import.meta.dir, "results");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, `docs-${dataset}.json`), `${JSON.stringify(results, null, 2)}\n`);
process.exit(ok ? 0 : 1);
