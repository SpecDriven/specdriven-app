// Automates specs/external-links/project-management-jira-linear-etc.feature.md
// "Any tool's link line is a link": `[Tool:ID](url)` at the top of a feature
// or a scenario is a link whatever the tool — a feature takes any number, a
// scenario one per tool — kept in one list in the document and in the file.
// A plugin's claim on a tool (tests/programLinks.test.ts) changes who shows
// a link, never how a file is read.

import { test, expect, beforeEach, afterEach, describe } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as A from "@automerge/automerge";
import { parseFeature, serializeFeature, type ExternalLink } from "../src/server/parser";
import {
  docToFeature,
  isProjectionOf,
  projectFeature,
  projectionOptions,
  setProjectionOptions,
} from "../src/server/automerge/project";
import { importFeatureDoc, reconcile } from "../src/server/automerge/reconcile";
import { threeWayFeature } from "../src/server/automerge/merge";
import { importDrift } from "../src/server/automerge/driftSync";
import { loadFeatureDoc } from "../src/server/automerge/store";
import { withLinkOfProgram } from "../src/server/programLinks";
import {
  createFeature,
  publishFeature,
  readFeature,
  readFeatureForEditor,
  readFeatureView,
  saveFeature,
  saveFeatureTickets,
} from "../src/server/features";
import { scenarioTicket, ticketLinks, withScenarioTicket } from "../src/frontend/externallinks";
import { scenarioSignature } from "../src/frontend/App";

const JIRA = { program: "Jira", ticket: "ABC-123", url: "https://acme.atlassian.net/browse/ABC-123" };
const JIRA_LINE = "[Jira:ABC-123](https://acme.atlassian.net/browse/ABC-123)";
const QURL = "https://acme.qtestnet.com/p/12/portal/project#tab=testdesign&object=1&id=901";
const QTEST = { program: "qTest", ticket: "TC-42", url: QURL };
const QTEST_LINE = `[qTest:TC-42](${QURL})`;
const SCENARIO_QURL = "https://acme.qtestnet.com/p/12/portal/project#tab=testdesign&object=1&id=902";
const SCENARIO_QTEST = { program: "qTest", ticket: "TC-43", url: SCENARIO_QURL };
const ZEPHYR = { program: "Zephyr", ticket: "Z-1", url: "https://zephyr.acme.com/Z-1" };
const ZEPHYR_LINE = "[Zephyr:Z-1](https://zephyr.acme.com/Z-1)";

const SAMPLE = `# Quote Policy

${JIRA_LINE}

${QTEST_LINE}

Quotes for potential customers.

## Basic Quote @v1 [proposed]

[qTest:TC-43](${SCENARIO_QURL})

- **Given** a potential customer has an account
- **Then** a quote is provided

## Declined Quote @v2 [published]

- **Given** the customer has no account
`;

// What the app writes: the same text with each scenario numbered by its
// position (parser.ts `S<n>:`); parsing either form gives the same feature.
const WRITTEN = SAMPLE.replace("## Basic Quote", "## S1: Basic Quote").replace(
  "## Declined Quote",
  "## S2: Declined Quote",
);

const defaults = projectionOptions();
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-tool-links-"));
});

afterEach(async () => {
  setProjectionOptions(defaults);
  await rm(root, { recursive: true, force: true });
});

const sample = () => parseFeature(SAMPLE);
const ids = (holder: { links?: ExternalLink[] }) => holder.links?.map((l) => l.ticket);

describe("the link lines", () => {
  test("are lifted whatever the tool, in the file's order, and round-trip", () => {
    const feature = sample();
    expect(feature.links).toEqual([JIRA, QTEST]);
    expect(feature.description).toBe("Quotes for potential customers.");
    const [basic, declined] = feature.scenarios;
    expect(basic!.links).toEqual([SCENARIO_QTEST]);
    expect(basic!.body).toBe("- **Given** a potential customer has an account\n- **Then** a quote is provided");
    expect(declined!.links).toBeUndefined();
    expect(serializeFeature(feature)).toBe(WRITTEN);
    expect(parseFeature(WRITTEN)).toEqual(feature);
  });

  test("of one tool stand together, a blank line where the tool changes", () => {
    const other = { ...JIRA, ticket: "ABC-124", url: "https://acme.atlassian.net/browse/ABC-124" };
    const feature = { ...sample(), links: [JIRA, other, QTEST, ZEPHYR] };
    const text = serializeFeature(feature);
    expect(text).toStartWith(
      `# Quote Policy\n\n${JIRA_LINE}\n[Jira:ABC-124](${other.url})\n\n${QTEST_LINE}\n\n${ZEPHYR_LINE}\n\nQuotes for`,
    );
    expect(parseFeature(text)).toEqual(feature);
  });

  test("under a scenario are one per tool; a second of the same tool is content", () => {
    const text = `# F\n\n## S @v1 [proposed]\n\n${JIRA_LINE}\n\n${ZEPHYR_LINE}\n\n${QTEST_LINE}\n\n[QTEST:TC-9](${QURL})\n\n- a step\n`;
    const scenario = parseFeature(text).scenarios[0]!;
    expect(scenario.links).toEqual([JIRA, ZEPHYR, QTEST]);
    expect(scenario.body).toBe(`[QTEST:TC-9](${QURL})\n\n- a step`);
  });

  test("are all left out when links are not written", () => {
    const text = serializeFeature(sample(), { links: false });
    expect(text).not.toMatch(/\[(Jira|qTest):/);
    expect(parseFeature(text).links).toBeUndefined();
  });
});

describe("the document", () => {
  test("holds every link and projects them back", () => {
    const doc = importFeatureDoc(sample());
    expect(docToFeature(doc)).toEqual(sample());
    expect(projectFeature(doc)).toBe(WRITTEN);
  });

  test("keeps them out of the projection while Publish external links is off", () => {
    const doc = importFeatureDoc(sample());
    const without = projectFeature(doc, { publishExternalLinks: false });
    expect(without).not.toContain("[qTest:");
    expect(docToFeature(doc).links).toEqual([JIRA, QTEST]);
    expect(isProjectionOf(without, doc)).toBe(true);
    expect(isProjectionOf(SAMPLE.replace("TC-42", "TC-44"), doc)).toBe(false);
  });

  test("changes one link and leaves the others where they are — a no-op stays one", () => {
    let doc = importFeatureDoc(sample());
    const heads = A.getHeads(doc);
    expect(A.getHeads(reconcile(doc, sample()))).toEqual(heads);
    const before = A.getObjectId(doc.externalLinks![0]!);
    doc = reconcile(doc, withLinkOfProgram(sample(), "qTest", { ...QTEST, ticket: "TC-99" }));
    expect(ids(docToFeature(doc))).toEqual(["ABC-123", "TC-99"]);
    expect(A.getObjectId(doc.externalLinks![0]!)).toBe(before);
    doc = reconcile(doc, withLinkOfProgram(sample(), "qTest", null));
    expect(docToFeature(doc).links).toEqual([JIRA]);
  });

  test("a ticket and a test case changed at the same time both stay, on a feature and on a scenario", () => {
    const start = sample();
    start.scenarios[0]!.links = [JIRA, SCENARIO_QTEST];
    const doc = importFeatureDoc(start);
    const ticket = { ...JIRA, ticket: "ABC-200", url: "https://acme.atlassian.net/browse/ABC-200" };
    const testCase = { ...QTEST, ticket: "TC-99" };
    const change = (program: string, link: ExternalLink | null) => {
      const target = withLinkOfProgram(docToFeature(doc), program, link);
      target.scenarios = target.scenarios.map((s, i) => (i === 0 ? withLinkOfProgram(s, program, link) : s));
      return target;
    };
    const both = (a: ReturnType<typeof change>, b: ReturnType<typeof change>) => {
      const [one, two] = [reconcile(A.clone(doc), a), reconcile(A.clone(doc), b)];
      const [ab, ba] = [A.merge(A.clone(one), two), A.merge(A.clone(two), one)];
      expect(docToFeature(ab)).toEqual(docToFeature(ba));
      const merged = docToFeature(ab);
      return [ids(merged), ids(merged.scenarios[0]!)];
    };
    expect(both(change("Jira", ticket), change("qTest", testCase))).toEqual([
      ["ABC-200", "TC-99"],
      ["ABC-200", "TC-99"],
    ]);
    expect(both(change("Jira", null), change("qTest", testCase))).toEqual([["TC-99"], ["TC-99"]]);
    expect(both(change("Zephyr", ZEPHYR), change("qTest", null))).toEqual([
      ["ABC-123", "Z-1"],
      ["ABC-123", "Z-1"],
    ]);
  });

  test("a scenario given two links of one tool by two peers shows one, the same on both", () => {
    const doc = importFeatureDoc(sample());
    const give = (ticket: string) => {
      const target = sample();
      target.scenarios[1]!.links = [{ ...QTEST, ticket }];
      return reconcile(A.clone(doc), target);
    };
    const [one, two] = [give("TC-1"), give("TC-2")];
    const [ab, ba] = [A.merge(A.clone(one), two), A.merge(A.clone(two), one)];
    const links = docToFeature(ab).scenarios[1]!.links!;
    expect(links).toHaveLength(1);
    expect(docToFeature(ba).scenarios[1]!.links).toEqual(links);
    // What the file says of it reads back the same.
    expect(parseFeature(projectFeature(ab)).scenarios[1]!.links).toEqual(links);
  });

  test("a published scenario's links stay editable", () => {
    const target = sample();
    target.scenarios[1]!.links = [QTEST]; // Declined Quote @v2 [published]
    const doc = reconcile(importFeatureDoc(sample()), target);
    expect(docToFeature(doc).scenarios[1]).toMatchObject({ status: "published", links: [QTEST] });
  });

  test("a file with links of several tools and no blank line between them is not rewritten until something is saved", () => {
    const tight = WRITTEN.replace(`${JIRA_LINE}\n\n${QTEST_LINE}`, `${JIRA_LINE}\n${QTEST_LINE}`);
    const doc = importFeatureDoc(parseFeature(tight));
    expect(isProjectionOf(tight, doc)).toBe(true);
    expect(projectFeature(doc)).toBe(WRITTEN);
  });
});

describe("a three-way merge of the files", () => {
  test("keeps a ticket changed on one side and a test case changed on the other", () => {
    const ours = withLinkOfProgram(sample(), "Jira", { ...JIRA, ticket: "ABC-200", url: "https://acme.atlassian.net/browse/ABC-200" });
    const theirs = withLinkOfProgram(sample(), "qTest", { ...QTEST, ticket: "TC-99" });
    const merged = threeWayFeature(sample(), ours, theirs);
    expect(merged.ok && ids(merged.feature)).toEqual(["ABC-200", "TC-99"]);
  });

  test("keeps a removal, and ours when both changed the same link", () => {
    const removed = withLinkOfProgram(sample(), "qTest", null);
    const one = threeWayFeature(sample(), sample(), removed);
    expect(one.ok && one.feature.links).toEqual([JIRA]);
    const ours = withLinkOfProgram(sample(), "qTest", { ...QTEST, ticket: "TC-1" });
    const theirs = withLinkOfProgram(sample(), "qTest", { ...QTEST, ticket: "TC-2" });
    const both = threeWayFeature(sample(), ours, theirs);
    expect(both.ok && ids(both.feature)).toEqual(["ABC-123", "TC-1"]);
  });

  test("gives a scenario one link per tool when each side added one", () => {
    const add = (ticket: string) => {
      const feature = sample();
      feature.scenarios[1]!.links = [{ ...QTEST, ticket }];
      return feature;
    };
    const merged = threeWayFeature(sample(), add("TC-1"), add("TC-2"));
    expect(merged.ok && ids(merged.feature.scenarios.find((s) => s.name === "Declined Quote")!)).toEqual(["TC-1"]);
  });
});

describe("saving a feature", () => {
  test("writes every link into the file while links are published", async () => {
    const file = await createFeature(root, "Quote Policy");
    await saveFeature(root, file, SAMPLE);
    expect(await readFeature(root, file)).toBe(WRITTEN);
    expect(docToFeature((await loadFeatureDoc(root, file))!.doc).links).toEqual([JIRA, QTEST]);
  });

  test("with links unpublished the file has none, but the editor sees and keeps them", async () => {
    setProjectionOptions({ publishExternalLinks: false });
    const file = await createFeature(root, "Quote Policy");
    expect((await saveFeature(root, file, SAMPLE)).content).toBe(WRITTEN);
    expect(await readFeature(root, file)).not.toContain("[qTest:");
    expect(await readFeatureForEditor(root, file)).toBe(WRITTEN);
    const view = (await readFeatureView(root, file))!;
    expect(view.parsed.links).toEqual([JIRA, QTEST]);
    expect(view.parsed.scenarios[0]!.links).toEqual([SCENARIO_QTEST]);
    const again = await saveFeature(root, file, SAMPLE.replace("is provided", "is emailed"));
    expect(parseFeature(again.content).links).toEqual([JIRA, QTEST]);
  });

  test("a file in the other form is not drift; an edited link is", async () => {
    const file = await createFeature(root, "Quote Policy");
    await saveFeature(root, file, SAMPLE);
    await Bun.write(join(root, file), serializeFeature(sample(), { links: false }));
    expect(await importDrift(root)).toBe("");
    expect(docToFeature((await loadFeatureDoc(root, file))!.doc).links).toEqual([JIRA, QTEST]);
    await Bun.write(join(root, file), SAMPLE.replace(QTEST_LINE, `[qTest:TC-77](${QURL})`));
    expect(await importDrift(root)).toContain("absorbed 1");
    expect(ids(docToFeature((await loadFeatureDoc(root, file))!.doc))).toEqual(["ABC-123", "TC-77"]);
  });

  test("publishing keeps the scenario's links", async () => {
    const file = await createFeature(root, "Quote Policy");
    await saveFeature(root, file, SAMPLE);
    expect((await publishFeature(root, file, SAMPLE)).status).toBe("published");
    const published = parseFeature((await readFeature(root, file))!);
    expect(published.links).toEqual([JIRA, QTEST]);
    expect(published.scenarios[0]!.links).toEqual([SCENARIO_QTEST]);
  });

  test("setting the tickets keeps a claimed tool's links, which are not counted", async () => {
    const file = await createFeature(root, "Quote Policy");
    await saveFeature(root, file, SAMPLE);
    const isQtest = (program: string) => program.toLowerCase() === "qtest";
    const five = [1, 2, 3, 4, 5].map((n) => ({ ...JIRA, ticket: `X-${n}`, url: `https://acme.atlassian.net/browse/X-${n}` }));
    const saved = await saveFeatureTickets(root, file, five, isQtest);
    expect(ids(saved.parsed)).toEqual(["X-1", "X-2", "X-3", "X-4", "X-5", "TC-42"]);
    expect(ids((await saveFeatureTickets(root, file, [], isQtest)).parsed)).toEqual(["TC-42"]);
    // Claimed by nobody, it is a ticket like the others, and goes with them.
    expect((await saveFeatureTickets(root, file, [])).parsed.links).toBeUndefined();
  });

  test("a feature with more links than the tickets' limit can still have one removed", async () => {
    const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ ...JIRA, ticket: `X-${n}`, url: `https://acme.atlassian.net/browse/X-${n}` }));
    const file = await createFeature(root, "Quote Policy");
    await saveFeature(root, file, serializeFeature({ ...sample(), links: seven }));
    expect((await saveFeatureTickets(root, file, seven.slice(1))).parsed.links).toHaveLength(6);
    await expect(saveFeatureTickets(root, file, seven)).rejects.toThrow("up to 5");
  });
});

describe("the ticket fields", () => {
  const claims = [{ program: "qTest" }] as never;

  test("show every link no plugin claims", () => {
    expect(ticketLinks([JIRA, QTEST, ZEPHYR], claims)).toEqual([JIRA, ZEPHYR]);
    expect(ticketLinks([JIRA, QTEST], [])).toEqual([JIRA, QTEST]);
    expect(ticketLinks(undefined, [])).toEqual([]);
  });

  test("a scenario's holds the link of the tool Settings names; the others are left alone", () => {
    const scenario = { ...sample().scenarios[0]!, links: [ZEPHYR, SCENARIO_QTEST] };
    expect(scenarioTicket(scenario.links, "Jira")).toBeUndefined();
    expect(scenarioTicket(scenario.links, "zephyr")).toEqual(ZEPHYR);
    const linked = withScenarioTicket(scenario, "Jira", JIRA);
    expect(linked.links).toEqual([JIRA, ZEPHYR, SCENARIO_QTEST]);
    expect(withScenarioTicket(linked, "Jira", null).links).toEqual([ZEPHYR, SCENARIO_QTEST]);
  });

  test("the autosave signature follows every link", () => {
    const s = sample().scenarios[1]!;
    const signature = scenarioSignature(s, 2);
    expect(scenarioSignature({ ...s, links: [QTEST] }, 2)).not.toBe(signature);
    expect(scenarioSignature({ ...s, links: [JIRA, QTEST] }, 2)).not.toBe(scenarioSignature({ ...s, links: [QTEST] }, 2));
  });
});
