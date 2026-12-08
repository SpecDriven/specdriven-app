// The drift passes skip what has not changed (src/server/automerge/driftCache.ts,
// specs/datastore/automerge-store.feature.md "A sync tick loads only the
// documents that changed"): a markdown file and a document that are both what
// they were when a pass last found them in agreement are not looked at again,
// and the document is not loaded. Anything that changes either side — an
// edit to the file, a chunk a teammate's push brought, another app version —
// sends the next pass back to look in full.

import { test, expect, beforeEach, afterEach, spyOn, type Mock } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as A from "@automerge/automerge";
import { driftCacheFile, forgetDriftCaches, takeDriftCounts } from "../../src/server/automerge/driftCache";
import { importDrift } from "../../src/server/automerge/driftSync";
import * as store from "../../src/server/automerge/store";
import { readFeature } from "../../src/server/features";
import { ROADMAP } from "../../src/server/pageFolders";
import { importPageDrift } from "../../src/server/pages";

let root: string;
let dir: string;
let featureLoads: Mock<typeof store.loadFeatureDoc>;
let pageLoads: Mock<typeof store.loadPageDoc>;

const QUOTE = "specs/quote.feature.md";
const CLAIM = "specs/claim.feature.md";
const feature = (title: string) => `# ${title}\n\n## Story @v1 [proposed]\n\n- line one\n- line two\n`;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-driftcache-"));
  dir = join(root, "data");
  await Bun.write(join(dir, QUOTE), feature("Quote"));
  await Bun.write(join(dir, CLAIM), feature("Claim"));
  forgetDriftCaches();
  featureLoads = spyOn(store, "loadFeatureDoc");
  pageLoads = spyOn(store, "loadPageDoc");
});

afterEach(async () => {
  featureLoads.mockRestore();
  pageLoads.mockRestore();
  delete process.env.SPECDRIVEN_DRIFT_CACHE;
  forgetDriftCaches();
  await rm(driftCacheFile(dir), { force: true });
  await rm(root, { recursive: true, force: true });
});

/** The feature files whose documents the next pass loads. */
async function loadedBy(pass: () => Promise<unknown>): Promise<string[]> {
  featureLoads.mockClear();
  pageLoads.mockClear();
  await pass();
  return [...featureLoads.mock.calls, ...pageLoads.mock.calls].map((call) => call[1]).sort();
}

/** Two passes: the first imports the files, the second finds them settled and records it. */
async function settledFolder() {
  expect(await importDrift(dir)).toBe("imported 2 feature(s) into documents");
  expect(await importDrift(dir)).toBe("");
}

test("a pass over a folder where nothing changed loads no document", async () => {
  await settledFolder();
  takeDriftCounts(dir);

  expect(await loadedBy(() => importDrift(dir))).toEqual([]);
  expect(takeDriftCounts(dir)).toEqual({ loaded: 0, skipped: 2 });
});

test("an edit to one file is absorbed, and only its document is loaded", async () => {
  await settledFolder();
  const edited = (await readFeature(dir, QUOTE))!.replace("- line one", "- line one, edited by hand");
  await writeFile(join(dir, QUOTE), edited);

  let message = "";
  expect(
    await loadedBy(async () => {
      message = await importDrift(dir);
    }),
  ).toEqual([QUOTE]);
  expect(message).toBe("absorbed 1 externally edited file(s)");
  expect((await store.loadFeatureDoc(dir, QUOTE))!.doc.specs[0]!.body).toContain("edited by hand");

  // An absorbed file is not recorded: the next pass looks once more, finds
  // it settled, and the one after skips it.
  expect(await loadedBy(() => importDrift(dir))).toEqual([QUOTE]);
  expect(await loadedBy(() => importDrift(dir))).toEqual([]);
});

test("a document that gained a chunk is loaded again", async () => {
  await settledFolder();
  // What a teammate's push brings: a new chunk file beside the others.
  const loaded = (await store.loadFeatureDoc(dir, CLAIM))!;
  const changed = A.change(loaded.doc, (d) => {
    d.name = "Claim, renamed elsewhere";
  });
  await store.saveFeatureDoc(dir, CLAIM, changed, loaded.heads);

  expect(await loadedBy(() => importDrift(dir))).toEqual([CLAIM]);
});

test("after a restart of the app nothing is loaded either", async () => {
  await settledFolder();
  forgetDriftCaches();

  expect(await loadedBy(() => importDrift(dir))).toEqual([]);
});

test("answers recorded by another app version are not trusted", async () => {
  await settledFolder();
  forgetDriftCaches();
  const file = driftCacheFile(dir);
  const saved = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...saved, version: "0.0.0-other" }));

  expect(await loadedBy(() => importDrift(dir))).toEqual([CLAIM, QUOTE]);
});

test("a cache file that is not one is read as empty", async () => {
  await settledFolder();
  forgetDriftCaches();
  await writeFile(driftCacheFile(dir), "not json");

  expect(await loadedBy(() => importDrift(dir))).toEqual([CLAIM, QUOTE]);
  expect(await loadedBy(() => importDrift(dir))).toEqual([]);
});

test("SPECDRIVEN_DRIFT_CACHE=0 has every pass look at every file", async () => {
  await settledFolder();
  process.env.SPECDRIVEN_DRIFT_CACHE = "0";

  expect(await loadedBy(() => importDrift(dir))).toEqual([CLAIM, QUOTE]);
});

test("a published spec tampered with after it settled is still repaired", async () => {
  const file = "specs/billing.feature.md";
  await Bun.write(join(dir, file), "# Billing\n\n## Refund @v1 [published]\n\n- the unearned premium is refunded\n");
  await importDrift(dir);
  await importDrift(dir);
  expect(await loadedBy(() => importDrift(dir))).toEqual([]);

  const published = (await readFeature(dir, file))!;
  await writeFile(join(dir, file), published.replace("the unearned premium is refunded", "nothing is refunded"));
  expect(await importDrift(dir)).toBe("repaired 1 file(s) from their documents");
  expect(await readFeature(dir, file)).toContain("the unearned premium is refunded");
});

test("a page pass skips the pages that did not change", async () => {
  await Bun.write(join(dir, "roadmap/q1.md"), "# Q1\n\nShip the thing.\n");
  await Bun.write(join(dir, "roadmap/q2.md"), "# Q2\n\nShip the next thing.\n");
  await importPageDrift(dir, ROADMAP);
  await importPageDrift(dir, ROADMAP);
  expect(await loadedBy(() => importPageDrift(dir, ROADMAP))).toEqual([]);

  await writeFile(join(dir, "roadmap/q2.md"), "# Q2\n\nShip the next thing, sooner.\n");
  let message = "";
  expect(
    await loadedBy(async () => {
      message = await importPageDrift(dir, ROADMAP);
    }),
  ).toEqual(["roadmap/q2.md"]);
  expect(message).toContain("absorbed 1 externally edited");
});
