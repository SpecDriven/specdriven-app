// Automates specs/domain/specification-states.feature.md: a specification is
// draft, proposed, published or implemented. An agent only proposes; a person
// publishes, and marks a published scenario implemented after testing it. An
// implemented scenario stays as immutable as a published one.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as A from "@automerge/automerge";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { proposeScenario, refuseStatus, validateSpec } from "../src/mcp/specsWrite";
import { handleApi, reloader } from "../src/server/api";
import { threeWayFeature } from "../src/server/automerge/merge";
import { importFeatureDoc, reconcile } from "../src/server/automerge/reconcile";
import { projectFeature } from "../src/server/automerge/project";
import { snapshotOf } from "../src/server/automerge/schema";
import { loadFeatureDoc } from "../src/server/automerge/store";
import {
  createFeature,
  deleteScenarios,
  PublishedLockedError,
  publishFeature,
  readFeature,
  resolveFeatureConflict,
  saveFeature,
  setScenarioImplemented,
  unpublishScenario,
} from "../src/server/features";
import { summarizeSavedChanges } from "../src/server/git/saveSummary";
import {
  markProposed,
  markPublished,
  markScenarioPublished,
  parseFeature,
  serializeFeature,
} from "../src/server/parser";
import { writeState } from "../src/server/state";
import { git, twoClones } from "./helpers/fixtures";

const PUBLISHED = "# Quote\n\n## S1: Basic @v1 [published]\n\nbody\n\n## S2: Extra @v1 [proposed]\n\nmore\n";
const IMPLEMENTED = PUBLISHED.replace("[published]", "[implemented]");

describe("the file", () => {
  test("an implemented heading is read and written back as it is", () => {
    const feature = parseFeature(IMPLEMENTED);
    expect(feature.scenarios.map((s) => [s.name, s.status, s.body])).toEqual([
      ["Basic", "implemented", "body"],
      ["Extra", "proposed", "more"],
    ]);
    expect(serializeFeature(feature)).toBe(IMPLEMENTED);
  });

  test("publishing a feature or the scenario again keeps it implemented", () => {
    expect(markPublished(IMPLEMENTED)).toBe(IMPLEMENTED.replace("[proposed]", "[published]"));
    expect(markScenarioPublished(IMPLEMENTED, "Basic", 1)).toBe(IMPLEMENTED);
    expect(markProposed(IMPLEMENTED)).toBe(IMPLEMENTED);
  });

  test("one scenario can be marked implemented without being published first", () => {
    expect(markScenarioPublished(IMPLEMENTED, "Extra", 1, "implemented")).toBe(
      IMPLEMENTED.replace("[proposed]", "[implemented]"),
    );
  });

  test("an auto-save that marked a scenario says so", () => {
    const { title } = summarizeSavedChanges([
      { path: "specs/quote.feature.md", before: PUBLISHED, after: IMPLEMENTED },
    ]);
    expect(title).toBe("Mark scenario implemented in Quote: Basic");
  });
});

describe("the document", () => {
  test("a published spec goes on to implemented with its recorded body", () => {
    const doc = reconcile(importFeatureDoc(parseFeature(PUBLISHED)), parseFeature(IMPLEMENTED));
    expect(doc.specs[0]!.status).toBe("implemented");
    expect(snapshotOf(doc.specs[0]!)).toBe("body");
    expect(projectFeature(doc)).toBe(IMPLEMENTED);
  });

  test("an implemented spec cannot be changed, dropped or moved back by a plain write", () => {
    const doc = importFeatureDoc(parseFeature(IMPLEMENTED));
    const writes = [
      IMPLEMENTED.replace("body", "other"),
      "# Quote\n\n## S1: Extra @v1 [proposed]\n\nmore\n",
      IMPLEMENTED.replace("[implemented]", "[published]"),
      IMPLEMENTED.replace("[implemented]", "[proposed]"),
    ];
    for (const text of writes) {
      expect(() => reconcile(doc, parseFeature(text))).toThrow("published and immutable");
    }
  });

  test("a text two peers' merge doubled is not what an implemented spec shows", () => {
    const doc = A.change(importFeatureDoc(parseFeature(IMPLEMENTED)), (d) => {
      A.updateText(d, ["specs", 0, "body"], "bodybody");
    });
    expect(projectFeature(doc)).toBe(IMPLEMENTED);
  });

  test("a merge keeps the mark, whichever side made it", () => {
    const base = parseFeature(PUBLISHED);
    const marked = parseFeature(IMPLEMENTED);
    const edited = parseFeature(PUBLISHED.replace("more", "more words"));
    for (const [ours, theirs] of [
      [marked, edited],
      [edited, marked],
    ] as const) {
      const merged = threeWayFeature(base, ours, theirs);
      expect(merged.ok && serializeFeature(merged.feature)).toBe(IMPLEMENTED.replace("more", "more words"));
    }
  });
});

describe("an agent's tools", () => {
  test("no tool writes the implemented status", () => {
    expect(() => refuseStatus("implemented")).toThrow("so is marking a scenario implemented");
    expect(() => proposeScenario(PUBLISHED, { name: "Basic [implemented]", body: "x" })).toThrow(
      "Leave the version and the status out",
    );
  });

  test("a changed implemented scenario is proposed as the next version", () => {
    const made = proposeScenario(IMPLEMENTED, { name: "Basic", body: "new" });
    expect(made).toMatchObject({ version: 2, outcome: "versioned" });
    expect(made.text).toContain("## S1: Basic @v1 [implemented]\n\nbody\n\n## S2: Basic @v2 [proposed]\n\nnew");
  });

  test("a file checked before it is saved may not gain or lose the mark, or change what it stands for", () => {
    const problems = (text: string, before: string | null) =>
      validateSpec(text, before).problems.map((p) => p.message).join("\n");
    expect(problems(IMPLEMENTED, IMPLEMENTED)).toBe("");
    expect(problems(IMPLEMENTED, PUBLISHED)).toContain("Write [published].");
    expect(problems(IMPLEMENTED, PUBLISHED.replace("[published]", "[proposed]"))).toContain("Write [proposed].");
    expect(problems(IMPLEMENTED, null)).toContain("no earlier copy of the file to vouch for");
    expect(problems(PUBLISHED, IMPLEMENTED)).toContain("Write [implemented].");
    expect(problems(IMPLEMENTED.replace("body", "other"), IMPLEMENTED)).toContain("a published body never changes");
  });
});

describe("the data folder", () => {
  const FILE = "specs/quote.feature.md";
  const BASIC = { name: "Basic", version: 1 };
  let root: string;
  let home: string;
  let data: string;
  const realRoot = process.env.SPECDRIVEN_ROOT;
  const realHome = process.env.SPECDRIVEN_HOME;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "specdriven-implemented-"));
    // An empty home keeps the developer's own settings file out of the test.
    home = await mkdtemp(join(tmpdir(), "specdriven-implemented-home-"));
    process.env.SPECDRIVEN_ROOT = root;
    process.env.SPECDRIVEN_HOME = home;
    data = join(root, "data");
  });

  afterEach(async () => {
    reloader.stop();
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

  /** A feature with a published scenario and a proposed one. */
  async function quote(dir = data): Promise<void> {
    await createFeature(dir, "Quote");
    await saveFeature(dir, FILE, PUBLISHED.replace("[published]", "[proposed]"));
    await publishFeature(dir, FILE, (await readFeature(dir, FILE))!, BASIC);
  }

  async function send(method: string, path: string, body: unknown): Promise<Response> {
    return (await handleApi(
      new Request(`http://localhost/api/features/${encodeURIComponent(FILE)}${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    ))!;
  }
  const post = (route: string, body: unknown) => send("POST", `/${route}`, body);
  const EXTRA = { name: "Extra", version: 1 };

  test("a published scenario is marked and unmarked through the route, with no Settings switch", async () => {
    await writeState({ dataRepo: data }, root);
    await quote();
    const marked = await post("implemented", { scenario: BASIC, implemented: true });
    expect(marked.status).toBe(200);
    expect(await readFeature(data, FILE)).toBe(IMPLEMENTED);
    const entry = (await loadFeatureDoc(data, FILE))!.doc.specs.find((s) => s.name === "Basic")!;
    expect([entry.status, snapshotOf(entry)]).toEqual(["implemented", "body"]);

    expect((await post("implemented", { scenario: BASIC, implemented: false })).status).toBe(200);
    expect(await readFeature(data, FILE)).toBe(PUBLISHED);
  });

  test("a proposed scenario goes straight to implemented, with the text it is sent with", async () => {
    await writeState({ dataRepo: data }, root);
    await quote();
    const content = PUBLISHED.replace("more", "more words");
    const sent = await send("PUT", "", { content, scenario: EXTRA, implemented: true });
    expect(sent.status).toBe(200);
    const after = content.replace("[proposed]", "[implemented]");
    expect(await readFeature(data, FILE)).toBe(after);
    const entry = (await loadFeatureDoc(data, FILE))!.doc.specs.find((s) => s.name === "Extra")!;
    expect([entry.status, snapshotOf(entry)]).toEqual(["implemented", "more words"]);
    // Locked from then on, as a published one is.
    await expect(saveFeature(data, FILE, after.replace("more words", "other"))).rejects.toThrow("immutable");
  });

  test("a draft goes straight to implemented", async () => {
    await quote();
    const content = `${PUBLISHED}\n## Idea @v1 [draft]\n\nthought\n`;
    await saveFeature(data, FILE, content);
    expect(await readFeature(data, FILE)).toBe(PUBLISHED);
    await publishFeature(data, FILE, content, { name: "Idea", version: 1 }, "implemented");
    expect(await readFeature(data, FILE)).toBe(`${PUBLISHED}\n## S3: Idea @v1 [implemented]\n\nthought\n`);
  });

  test("a request to publish as implemented names its one scenario", async () => {
    await writeState({ dataRepo: data }, root);
    await quote();
    for (const body of [
      { content: PUBLISHED, implemented: true },
      { content: PUBLISHED, scenario: EXTRA, save: true, implemented: true },
    ]) {
      const refused = await send("PUT", "", body);
      expect([refused.status, (await refused.json()).error]).toEqual([
        400,
        "implemented needs the one scenario being published",
      ]);
    }
    expect(await readFeature(data, FILE)).toBe(PUBLISHED);
  });

  test("the route for published scenarios takes no other, and marks one only once", async () => {
    await writeState({ dataRepo: data }, root);
    await quote();
    const proposed = await post("implemented", { scenario: EXTRA, implemented: true });
    expect(proposed.status).toBe(400);
    expect((await proposed.json()).error).toContain('Published scenario "Extra" @v1 not found');
    expect((await post("implemented", { scenario: BASIC })).status).toBe(400);
    await setScenarioImplemented(data, FILE, BASIC, true);
    await expect(setScenarioImplemented(data, FILE, BASIC, true)).rejects.toThrow("already implemented");
  });

  test("an implemented scenario is locked as a published one is", async () => {
    await writeState({ dataRepo: data }, root);
    await quote();
    await setScenarioImplemented(data, FILE, BASIC, true);
    await expect(saveFeature(data, FILE, IMPLEMENTED.replace("body", "other"))).rejects.toThrow("immutable");
    await expect(deleteScenarios(data, FILE, [BASIC], false)).rejects.toThrow(PublishedLockedError);
    expect((await post("unpublish", { scenario: BASIC })).status).toBe(403);
    expect((await post("delete-published", { scenario: BASIC })).status).toBe(403);
    await createFeature(data, "Other");
    expect((await post("move-scenario", { scenario: BASIC, to: "specs/other.feature.md" })).status).toBe(403);
    expect(await readFeature(data, FILE)).toBe(IMPLEMENTED);
  });

  test("publishing the rest of the feature leaves it implemented", async () => {
    await quote();
    await setScenarioImplemented(data, FILE, BASIC, true);
    await publishFeature(data, FILE, (await readFeature(data, FILE))!);
    expect(await readFeature(data, FILE)).toBe(IMPLEMENTED.replace("[proposed]", "[published]"));
  });

  test("an implemented scenario can be moved back to proposed", async () => {
    await quote();
    await setScenarioImplemented(data, FILE, BASIC, true);
    await unpublishScenario(data, FILE, BASIC);
    expect(await readFeature(data, FILE)).toBe(PUBLISHED.replace("[published]", "[proposed]"));
  });

  test("the mark is committed and pushed right away", async () => {
    const { a, originDir } = await twoClones(join(root, "clones"));
    await quote(a);
    await setScenarioImplemented(a, FILE, BASIC, true);
    expect((await git(originDir, "log", "-1", "--format=%s")).stdout.toString().trim()).toBe(
      `Mark scenario implemented: Basic v1 (${FILE})`,
    );
    expect((await git(originDir, "show", `main:${FILE}`)).stdout.toString()).toBe((await readFeature(a, FILE))!);
    expect((await git(a, "status", "--porcelain", "--", FILE)).stdout.toString()).toBe("");
  });

  test("a proposed scenario marked implemented is committed and pushed as that", async () => {
    const { a, originDir } = await twoClones(join(root, "clones"));
    await quote(a);
    await publishFeature(a, FILE, (await readFeature(a, FILE))!, EXTRA, "implemented");
    expect((await git(originDir, "log", "-1", "--format=%s")).stdout.toString().trim()).toBe(
      `Mark scenario implemented: Extra v1 (${FILE})`,
    );
    expect((await git(originDir, "show", `main:${FILE}`)).stdout.toString()).toContain("Extra @v1 [implemented]");
  });

  test("a merge conflict on the way there is resolved to implemented", async () => {
    const text = (body: string) => `# Quote\n\n## S1: Extra @v1 [proposed]\n\n${body}\n`;
    const { a, b } = await twoClones(join(root, "clones"), { [FILE]: text("start") });
    for (const [dir, body] of [[b, "theirs"], [a, "local"]] as const) {
      await Bun.write(join(dir, FILE), text(body));
      await git(dir, "commit", "-am", body);
    }
    await git(b, "push");
    const result = await publishFeature(a, FILE, text("ours"), EXTRA, "implemented");
    expect(result.status).toBe("conflict");
    await resolveFeatureConflict(a, FILE, result.ours!, EXTRA, "implemented");
    await git(b, "pull");
    expect(await readFeature(b, FILE)).toBe(text("ours").replace("[proposed]", "[implemented]"));
  });
});
