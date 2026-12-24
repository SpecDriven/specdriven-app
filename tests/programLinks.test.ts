// A tool's link on a feature and a scenario, and a plugin's record on a
// feature, as the plugin SDK reads and writes them (specs/app/plugins
// .feature.md "A plugin takes a tool's links as its own",
// src/server/programLinks.ts); and the host half's claims, which the server
// refuses a ticket by.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkClaims } from "../src/plugins/host/loader";
import { asPlugin, createLinkClaims } from "../src/plugins/host/services";
import { handleApi, reloader } from "../src/server/api";
import { createFeature, readFeatureView, saveFeature, saveFeaturePluginRecord } from "../src/server/features";
import { parseFeature, serializeFeature, type Feature } from "../src/server/parser";
import { featurePluginRecord, linkOfProgram, withLinkOfProgram } from "../src/server/programLinks";
import { writeState } from "../src/server/state";

const MODULE_URL = "https://acme.qtestnet.com/p/12/portal/project#tab=testdesign&object=0&id=66";
const jira = { program: "Jira", ticket: "ABC-1", url: "https://acme.atlassian.net/browse/ABC-1" };
const linear = { program: "Linear", ticket: "ENG-4", url: "https://linear.app/acme/issue/ENG-4" };
const testCase = { program: "qTest", ticket: "TC-42", url: "https://acme.qtestnet.com/p/12/portal/project#tab=testdesign&object=1&id=901" };

const FEATURE = parseFeature(
  `# Quotes\n\n[Jira:ABC-1](${jira.url})\n\n[Linear:ENG-4](${linear.url})\n\n## Basic @v1 [proposed]\n\n[Jira:ABC-1](${jira.url})\n\n- **Given** a customer\n`,
);

describe("a tool's link", () => {
  test("is read by the tool's name, whatever its case, on a feature and on a scenario", () => {
    const feature: Feature = { ...FEATURE, links: [...FEATURE.links!, testCase] };
    expect(linkOfProgram(feature, "QTEST")).toEqual(testCase);
    expect(linkOfProgram(feature, "linear")).toEqual(linear);
    expect(linkOfProgram(feature, "GitHub")).toBeUndefined();
    expect(linkOfProgram(feature.scenarios[0]!, "jira")).toEqual(jira);
    expect(linkOfProgram(feature.scenarios[0]!, "qTest")).toBeUndefined();
  });

  test("is set, replaced and cleared with every other link left alone, and the file round-trips", () => {
    const linked = withLinkOfProgram(FEATURE, "qTest", testCase);
    expect(linked.links).toEqual([jira, linear, testCase]);
    expect(linkOfProgram(parseFeature(serializeFeature(linked)), "qTest")).toEqual(testCase);
    expect(withLinkOfProgram(linked, "qTest", null)).toEqual(FEATURE);

    const other = { ...jira, ticket: "ABC-2", url: "https://acme.atlassian.net/browse/ABC-2" };
    expect(withLinkOfProgram(FEATURE, "Jira", other).links).toEqual([other, linear]);
    expect(withLinkOfProgram(FEATURE, "Jira", null).links).toEqual([linear]);

    const scenario = withLinkOfProgram(FEATURE.scenarios[0]!, "qTest", testCase);
    expect(scenario.links).toEqual([jira, testCase]);
  });

  test("is refused when it is no link, or another tool's", () => {
    expect(() => withLinkOfProgram(FEATURE, "qTest", { ...testCase, url: "not a url" })).toThrow("Not a qTest link");
    expect(() => withLinkOfProgram(FEATURE, "qTest", jira)).toThrow("Not a qTest link");
    // Clearing what is not there changes nothing.
    expect(withLinkOfProgram(FEATURE.scenarios[0]!, "Linear", null)).toEqual(FEATURE.scenarios[0]!);
  });
});

describe("a host half's claim on a tool", () => {
  test("answers by name, for the folders the plugin is on in, until it is taken away", () => {
    const claims = createLinkClaims();
    const claim = { program: "qTest", refusal: "Not a ticket tool." };
    const drop = asPlugin("qtest", () => claims.add(claim));
    expect(claims.claimOn(" QTEST ")).toBe(claim);
    expect(claims.claimOn("Jira")).toBeNull();
    expect(claims.claimOn("qTest", (id) => id === "qtest")).toBe(claim);
    expect(claims.claimOn("qTest", () => false)).toBeNull();
    drop();
    expect(claims.claimOn("qTest")).toBeNull();
  });
});

describe("on the server", () => {
  let root: string;
  let home: string;
  let data: string;
  let drop: (() => void) | null = null;
  const before = { root: process.env.SPECDRIVEN_ROOT, home: process.env.SPECDRIVEN_HOME };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "specdriven-program-links-"));
    home = await mkdtemp(join(tmpdir(), "specdriven-program-links-home-"));
    process.env.SPECDRIVEN_ROOT = root;
    process.env.SPECDRIVEN_HOME = home;
    data = join(root, "data");
    await createFeature(data, "Quotes", serializeFeature(FEATURE));
    await writeState({ dataRepo: data, reloadFrequencySeconds: 0 }, root);
  });

  afterEach(async () => {
    drop?.();
    drop = null;
    reloader.stop();
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
    for (const [name, value] of [["SPECDRIVEN_ROOT", before.root], ["SPECDRIVEN_HOME", before.home]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const put = async (path: string, body: unknown) => {
    const res = (await handleApi(
      new Request(`http://localhost${path}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    ))!;
    return { status: res.status, body: (await res.json()) as { error?: string } };
  };
  const file = "specs/quotes.feature.md";
  const tickets = `/api/features/${encodeURIComponent(file)}/tickets`;

  test("a claimed tool is neither the project management tool nor a ticket's, with the plugin's sentence", async () => {
    drop = linkClaims.add({ program: "Zephyr", refusal: "Zephyr links are test cycles." });
    const refused = { status: 400, body: { error: "Zephyr links are test cycles." } };
    expect(await put("/api/state", { projectManagementTool: "zephyr" })).toEqual(refused);
    const link = { program: "Zephyr", ticket: "Z-1", url: "https://zephyr.acme.com/Z-1" };
    expect(await put(tickets, { links: [link] })).toEqual(refused);
    drop();
    drop = null;
    expect((await put(tickets, { links: [link] })).status).toBe(200);
    expect((await put("/api/state", { projectManagementTool: "Zephyr" })).status).toBe(200);
  });

  test("a plugin's record is kept with the feature, out of the file, each plugin its own", async () => {
    const view = (await readFeatureView(data, file))!;
    const linked = withLinkOfProgram(view.parsed, "qTest", { program: "qTest", ticket: "MD-66", url: MODULE_URL });
    await saveFeature(data, file, serializeFeature(linked));
    const record = { id: "66", parentUrl: "https://acme.qtestnet.com/p/12/portal/project#tab=testdesign&object=0&id=1" };
    const saved = await saveFeaturePluginRecord(data, file, "qtest", record);
    expect(featurePluginRecord(saved.parsed, "qtest")).toEqual(record);
    expect(saved.content).not.toContain("object=0&id=1)");
    expect(featurePluginRecord((await readFeatureView(data, file))!.parsed, "qtest")).toEqual(record);
    expect(featurePluginRecord(saved.parsed, "zephyr")).toBeUndefined();
    const other = await saveFeaturePluginRecord(data, file, "zephyr", { cycle: "7" });
    expect(featurePluginRecord(other.parsed, "zephyr")).toEqual({ cycle: "7" });
    expect(featurePluginRecord(other.parsed, "qtest")).toEqual(record);
    await expect(saveFeaturePluginRecord(data, file, "zephyr", { cycle: 7 } as never)).rejects.toThrow("holds text");
  });
});
