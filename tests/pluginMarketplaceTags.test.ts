// Tags on a marketplace's rows (src/plugins/marketplace.ts; specs/app/
// plugins.feature.md "Plugins are classified by tags, and the experimental
// ones are listed when asked for"): how the index's `tags` are read, which
// tags the list offers to filter by, which rows a choice of tags shows, and
// the hue a tag is drawn in. The list itself is driven in
// tests/pluginMarketplacePage.test.tsx.
import { expect, test } from "bun:test";
import {
  EXPERIMENTAL_TAG,
  TAG_MAX_LENGTH,
  isExperimental,
  listedTags,
  parseMarketplaceIndex,
  parseTags,
  shownByTags,
  tagHue,
  type MarketplaceIndex,
} from "../src/plugins/marketplace";

test("a row's tags are read lowercased, once each, in the index's order; a row without any has none", () => {
  const index = parseMarketplaceIndex({
    name: "m",
    plugins: [
      { name: "jira", source: "./plugins/jira", category: "integrations", tags: ["atlassian", " MCP ", "atlassian", "time-tracking"] },
      { name: "lab", source: "./plugins/lab", tags: ["Experimental"] },
      { name: "plain", source: "./plugins/plain" },
      { name: "empty", source: "./plugins/empty", tags: [] },
    ],
  });
  expect(index.plugins.map((p) => p.tags)).toEqual([["atlassian", "mcp", "time-tracking"], ["experimental"], undefined, undefined]);
  // Beside the category, not in place of it.
  expect(index.plugins[0]).toEqual({
    name: "jira",
    source: "./plugins/jira",
    description: "",
    category: "integrations",
    tags: ["atlassian", "mcp", "time-tracking"],
  });
  expect(index.plugins.map(isExperimental)).toEqual([false, true, false, false]);
});

test("a tag that is not lowercase words joined by dashes is dropped, and the index still reads", () => {
  expect(parseTags(["two words", "-lead", "trail-", "a--b", "ok-2", 7, null, "", "x".repeat(TAG_MAX_LENGTH + 1)])).toEqual(["ok-2"]);
  expect(parseTags("experimental")).toEqual([]);
  expect(parseTags(undefined)).toEqual([]);
  const index = parseMarketplaceIndex({ name: "m", plugins: [{ name: "a", source: "./a", tags: "experimental" }] });
  expect(index.plugins).toEqual([{ name: "a", source: "./a", description: "" }]);
});

const index = (...rows: [string, string[]?][]): MarketplaceIndex => ({
  name: "m",
  plugins: rows.map(([name, tags]) => ({ name, source: `./plugins/${name}`, description: "", ...(tags ? { tags } : {}) })),
});

test("the tags to filter by are every tag the marketplaces use, alphabetically, experimental last", () => {
  const first = index(["jira", ["mcp", "atlassian"]], ["lab", ["experimental", "ai"]], ["plain"]);
  const second = index(["wiki", ["atlassian", "publish"]]);
  expect(listedTags([first, undefined, second])).toEqual(["ai", "atlassian", "mcp", "publish", "experimental"]);
  expect(listedTags([index(["plain"])])).toEqual([]);
  expect(listedTags([])).toEqual([]);
});

test("picked tags show the rows that carry all of them, and an experimental row waits for its own tag", () => {
  const jira = { tags: ["atlassian", "mcp"] };
  const wiki = { tags: ["atlassian"] };
  const lab = { tags: ["atlassian", EXPERIMENTAL_TAG] };
  const plain = {};
  // Nothing picked: everything but the experimental.
  expect([jira, wiki, lab, plain].map((row) => shownByTags(row, []))).toEqual([true, true, false, true]);
  expect([jira, wiki, lab, plain].map((row) => shownByTags(row, ["atlassian"]))).toEqual([true, true, false, false]);
  expect([jira, wiki, lab, plain].map((row) => shownByTags(row, ["atlassian", "mcp"]))).toEqual([true, false, false, false]);
  // The experimental tag picked: the experimental rows, and only those.
  expect([jira, wiki, lab, plain].map((row) => shownByTags(row, [EXPERIMENTAL_TAG]))).toEqual([false, false, true, false]);
  expect(shownByTags(lab, ["atlassian", EXPERIMENTAL_TAG])).toBe(true);
  expect(shownByTags(lab, ["mcp", EXPERIMENTAL_TAG])).toBe(false);
});

test("an experimental row that is kept — installed, or asked for — is listed, but still narrowed by the other tags", () => {
  const lab = { tags: ["atlassian", EXPERIMENTAL_TAG] };
  expect(shownByTags(lab, [], true)).toBe(true);
  expect(shownByTags(lab, ["atlassian"], true)).toBe(true);
  expect(shownByTags(lab, ["mcp"], true)).toBe(false);
});

test("each listed tag has a hue of its own, well apart from its neighbours and from experimental's amber", () => {
  const hues = Array.from({ length: 24 }, (_, rank) => tagHue(rank));
  expect(new Set(hues).size).toBe(hues.length);
  const apart = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  for (let rank = 1; rank < hues.length; rank++) expect(apart(hues[rank]!, hues[rank - 1]!)).toBeGreaterThan(60);
  // 50 to 110 is the amber band the experimental chip is drawn in.
  for (const hue of hues) expect(hue >= 110 || hue <= 50).toBe(true);
  expect(tagHue(3)).toBe(tagHue(3));
  expect(tagHue(-1)).toBe(tagHue(0));
});
