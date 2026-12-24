// Automates specs/app/data-format.feature.md "Every link moves into one
// list": a document from before data format 5 — the tickets under `link` or
// `links`, qTest's test case under `qtest`, its parent module under
// `qtestModule` — is converted as it is loaded (storeLayout.ts migrated). The
// files keep their bytes, published scenarios stay published, two peers
// converting at once end the same, and what a peer still on the old format
// writes afterwards is taken in.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as A from "@automerge/automerge";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { importDrift } from "../../src/server/automerge/driftSync";
import { docToFeature, isProjectionOf, projectFeature, projectionOptions, setProjectionOptions } from "../../src/server/automerge/project";
import { reconcile } from "../../src/server/automerge/reconcile";
import { SCHEMA_VERSION, snapshotOf, type FeatureDoc } from "../../src/server/automerge/schema";
import { createFeatureDoc, loadFeatureDoc, saveFeatureDoc } from "../../src/server/automerge/store";
import { migrated } from "../../src/server/automerge/storeLayout";
import { withLinkOfProgram } from "../../src/server/programLinks";
import type { ExternalLink } from "../../src/server/parser";

const JIRA = { program: "Jira", ticket: "ABC-1", url: "https://acme.atlassian.net/browse/ABC-1" };
const JIRA2 = { program: "Jira", ticket: "ABC-2", url: "https://acme.atlassian.net/browse/ABC-2" };
const LINEAR = { program: "Linear", ticket: "ENG-4", url: "https://linear.app/acme/issue/ENG-4" };
const qtest = (id: string) => ({ program: "qTest", ticket: id, url: `https://acme.qtestnet.com/p/12/portal/project#tab=testdesign&object=1&id=${id.slice(3)}` });
const MODULE = { ...qtest("MD-66"), ticket: "MD-66" };
const PARENT = "https://acme.qtestnet.com/p/12/portal/project#tab=testdesign&object=0&id=1";
const line = (l: ExternalLink) => `[${l.program}:${l.ticket}](${l.url})`;

type Old = Record<string, unknown>;
const entry = (over: Old): Old => ({
  id: "s1",
  type: "Scenario",
  name: "Basic",
  version: 1,
  status: "proposed",
  body: "- **Given** a customer",
  tests: [],
  ...over,
});
const old = (over: Old): A.Doc<FeatureDoc> =>
  A.from({ schemaVersion: 3, id: "doc", name: "Quotes", description: "About quotes.", ...("scenarios" in over ? {} : { specs: [] }), ...over }) as unknown as A.Doc<FeatureDoc>;
const raw = (doc: A.Doc<FeatureDoc>) => A.toJS(doc) as unknown as Old & { specs: Old[] };
const NO_OLD_KEYS = ["link", "links", "qtest", "qtestModule", "scenarios"];
const expectConverted = (doc: A.Doc<FeatureDoc>) => {
  const plain = raw(doc);
  expect(plain.schemaVersion).toBe(SCHEMA_VERSION);
  for (const holder of [plain, ...plain.specs]) {
    for (const key of NO_OLD_KEYS) expect(holder).not.toHaveProperty(key);
    expect(holder.externalLinks).toBeArray();
  }
  expect(plain.pluginRecords).toBeObject();
  // Converted once: there is nothing left to do.
  expect(migrated(doc)).toBe(doc);
};

describe("each shape a document may have", () => {
  test("the tickets, the test case and its module's parent, each under a key of its own as format 4 had them", () => {
    const doc = migrated(
      old({
        links: [JIRA, JIRA2],
        qtest: MODULE,
        qtestModule: { id: "66", parentUrl: PARENT },
        specs: [entry({ link: JIRA, qtest: qtest("TC-1") }), entry({ id: "s2", name: "Other", qtest: qtest("TC-2") }), entry({ id: "s3", name: "Bare" })],
      }),
    );
    expectConverted(doc);
    const feature = docToFeature(doc);
    expect(feature.links).toEqual([JIRA, JIRA2, MODULE]);
    expect(feature.pluginRecords).toEqual({ qtest: { id: "66", parentUrl: PARENT } });
    expect(Object.fromEntries(feature.scenarios.map((s) => [s.name, s.links]))).toEqual({
      Basic: [JIRA, qtest("TC-1")],
      Other: [qtest("TC-2")],
      Bare: undefined,
    });
  });

  test("the feature's one ticket, from before several", () => {
    const doc = migrated(old({ link: JIRA, specs: [entry({ link: LINEAR })] }));
    expectConverted(doc);
    expect(docToFeature(doc).links).toEqual([JIRA]);
    expect(docToFeature(doc).scenarios[0]!.links).toEqual([LINEAR]);
  });

  test("no link at all, and no scenario", () => {
    const doc = migrated(old({}));
    expectConverted(doc);
    expect(docToFeature(doc).links).toBeUndefined();
  });

  test("schema 2's `scenarios`, and schema 1's flags for the status", () => {
    const { type: _t, ...two } = entry({});
    const second = migrated(old({ schemaVersion: 2, link: JIRA, scenarios: [two] }));
    expectConverted(second);
    expect(docToFeature(second)).toMatchObject({ links: [JIRA], scenarios: [{ name: "Basic", status: "proposed" }] });

    const { status: _s, ...one } = two;
    const first = migrated(old({ schemaVersion: 1, scenarios: [{ ...one, published: true, proposed: false }] }));
    expectConverted(first);
    expect(docToFeature(first).scenarios[0]!.status).toBe("published");
  });
});

describe("a link line that stood in the text", () => {
  // Until format 5 a scenario took one ticket and one qTest link, and a
  // feature one qTest link; a further line stayed at the top of the text.
  test("under a published scenario becomes its link, and the scenario is still published as it reads", () => {
    const body = `${line(LINEAR)}\n\n- **Given** a customer`;
    const doc = migrated(
      old({ specs: [entry({ status: "published", version: 2, link: JIRA, body, publishedBody: new A.ImmutableString(body) })] }),
    );
    expectConverted(doc);
    expect(docToFeature(doc).scenarios[0]).toMatchObject({
      status: "published",
      version: 2,
      links: [JIRA, LINEAR],
      body: "- **Given** a customer",
    });
    expect(snapshotOf(doc.specs[0]!)).toBe("- **Given** a customer");
  });

  test("a second line of the same tool stays text", () => {
    const body = `${line(JIRA2)}\n\n- **Given** a customer`;
    const doc = migrated(old({ specs: [entry({ link: JIRA, body })] }));
    expect(docToFeature(doc).scenarios[0]).toMatchObject({ links: [JIRA], body });
  });

  test("a feature's second test case joins its links", () => {
    const doc = migrated(old({ qtest: MODULE, description: `${line(qtest("TC-9"))}\n\nAbout quotes.` }));
    expectConverted(doc);
    expect(docToFeature(doc)).toMatchObject({ links: [MODULE, qtest("TC-9")], description: "About quotes." });
  });
});

describe("in a folder", () => {
  let dir: string;
  const defaults = projectionOptions();
  const FILE = "specs/quotes.feature.md";
  const doc = () =>
    old({
      links: [JIRA],
      qtest: MODULE,
      specs: [
        entry({ link: JIRA, qtest: qtest("TC-1") }),
        entry({ id: "s2", name: "Sold", version: 3, status: "published", qtest: qtest("TC-2"), publishedBody: new A.ImmutableString("- **Given** a customer") }),
      ],
    });
  // The bytes the release before wrote for that document.
  const TEXT = `# Quotes

${line(JIRA)}

${line(MODULE)}

About quotes.

## S1: Basic @v1 [proposed]

${line(JIRA)}

${line(qtest("TC-1"))}

- **Given** a customer

## S2: Sold @v3 [published]

${line(qtest("TC-2"))}

- **Given** a customer
`;
  const BARE = TEXT.split("\n\n").filter((part) => !/^\[\w+:[A-Z]+-\d+\]\(/.test(part)).join("\n\n");

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "specdriven-conversion-"));
    await mkdir(dirname(join(dir, FILE)), { recursive: true });
    await createFeatureDoc(dir, FILE, doc());
  });

  afterEach(async () => {
    setProjectionOptions(defaults);
    await rm(dir, { recursive: true, force: true });
  });

  test("the file keeps its bytes, and the next save keeps the conversion", async () => {
    await Bun.write(join(dir, FILE), TEXT);
    expect(await importDrift(dir)).toBe("");
    expect(await readFile(join(dir, FILE), "utf8")).toBe(TEXT);
    const loaded = (await loadFeatureDoc(dir, FILE))!;
    expectConverted(loaded.doc);
    expect(projectFeature(loaded.doc)).toBe(TEXT);
    // The heads are those on disk, so the save writes the conversion too.
    await saveFeatureDoc(dir, FILE, loaded.doc, loaded.heads);
    const again = (await loadFeatureDoc(dir, FILE))!;
    expectConverted(again.doc);
    expect(again.heads).toEqual(A.getHeads(again.doc));
    expect(again.docId).toBe("doc");
  });

  test("with Publish external links off the file stays without links, and none is lost", async () => {
    setProjectionOptions({ publishExternalLinks: false });
    await Bun.write(join(dir, FILE), BARE);
    expect(await importDrift(dir)).toBe("");
    expect(await readFile(join(dir, FILE), "utf8")).toBe(BARE);
    const loaded = (await loadFeatureDoc(dir, FILE))!.doc;
    expect(isProjectionOf(BARE, loaded)).toBe(true);
    expect(docToFeature(loaded).links).toEqual([JIRA, MODULE]);
    expect(docToFeature(loaded).scenarios[1]!.links).toEqual([qtest("TC-2")]);
  });
});

describe("two peers", () => {
  const both = (a: A.Doc<FeatureDoc>, b: A.Doc<FeatureDoc>) => {
    const ab = migrated(A.merge(A.clone(a), b));
    const ba = migrated(A.merge(A.clone(b), a));
    expect(docToFeature(ab)).toEqual(docToFeature(ba));
    expectConverted(ab);
    return docToFeature(ab);
  };
  const start = () => old({ links: [JIRA], qtest: MODULE, specs: [entry({ link: JIRA, qtest: qtest("TC-1") })] });

  test("converting the same document make the very same change, and keep what each edits next", () => {
    const base = start();
    const [one, two] = [migrated(A.clone(base)), migrated(A.clone(base))];
    expect(A.getHeads(one)).toEqual(A.getHeads(two));
    expect(A.getActorId(one)).not.toBe(A.getActorId(two));
    const edit = (doc: A.Doc<FeatureDoc>, program: string, link: ExternalLink) => {
      const target = withLinkOfProgram(docToFeature(doc), program, link);
      target.scenarios = target.scenarios.map((s) => withLinkOfProgram(s, program, link));
      return reconcile(doc, target);
    };
    const merged = both(edit(one, "Jira", JIRA2), edit(two, "qTest", qtest("TC-5")));
    expect(merged.links).toEqual([JIRA2, qtest("TC-5")]);
    expect(merged.scenarios[0]!.links).toEqual([JIRA2, qtest("TC-5")]);
  });

  test("converting copies that had moved apart end the same, with every link once", () => {
    const base = start();
    const ahead = A.change(A.clone(base), (d) => A.updateText(d, ["specs", 0, "body"], "- **Given** a new customer"));
    const merged = both(migrated(A.clone(base)), migrated(ahead));
    expect(merged.links).toEqual([JIRA, MODULE]);
    expect(merged.scenarios).toHaveLength(1);
    expect(merged.scenarios[0]).toMatchObject({ body: "- **Given** a new customer", links: [JIRA, qtest("TC-1")] });
  });

  test("one still on the old format has the links it set afterwards taken in", () => {
    const base = start();
    const converted = migrated(A.clone(base));
    const late = A.change(A.clone(base), (d) => {
      const before = d as unknown as { qtest: ExternalLink; specs: { link: ExternalLink; qtest: ExternalLink }[] };
      before.qtest = { ...MODULE, ticket: "MD-77" };
      before.specs[0]!.link = { ...LINEAR };
      before.specs[0]!.qtest = qtest("TC-8");
    });
    const merged = both(converted, late);
    expect(merged.links).toEqual([JIRA, { ...MODULE, ticket: "MD-77" }]);
    // A ticket of another tool stands beside the one it was to replace: nothing is dropped.
    expect(merged.scenarios[0]!.links).toEqual([JIRA, qtest("TC-8"), LINEAR]);
  });
});
