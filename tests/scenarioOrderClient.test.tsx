// specs/ui/ui.feature.md "Number scenarios and move them up or down": the
// editor's pure helpers behind the numbers and Move up / Move down.
import { expect, test } from "bun:test";
import {
  insertAfterScenario,
  newScenarioDraft,
  newVersionDraft,
  scenarioNumbers,
  withScenario,
  withScenarioMoved,
} from "../src/frontend/App";
import { editorVersion } from "../src/frontend/specs/scenarioEdit";
import type { Feature, Scenario } from "../src/server/parser";

const sc = (name: string, status: Scenario["status"] = "proposed"): Scenario => ({
  name,
  version: 1,
  status,
  body: "",
  tests: [],
});

const feature = (...scenarios: Scenario[]): Feature => ({ name: "F", description: "", scenarios });
const names = (f: Feature) => f.scenarios.map((s) => s.name);

test("withScenario keeps the order, replacing in place, inserting at insertAt, else appending", () => {
  const f = feature(sc("Zed"), sc("Alpha"));
  expect(names(withScenario(f, null, sc("Mid")))).toEqual(["Zed", "Alpha", "Mid"]);
  expect(names(withScenario(f, null, sc("Mid"), 1))).toEqual(["Zed", "Mid", "Alpha"]);
  expect(names(withScenario(f, null, sc("Mid"), 99))).toEqual(["Zed", "Alpha", "Mid"]);
  expect(names(withScenario(f, 0, sc("Zed renamed")))).toEqual(["Zed renamed", "Alpha"]);
});

test("withScenarioMoved moves one scenario and leaves the rest in order", () => {
  const f = feature(sc("A"), sc("B"), sc("C"));
  expect(names(withScenarioMoved(f, 2, 1))).toEqual(["A", "C", "B"]);
  expect(names(withScenarioMoved(f, 0, 1))).toEqual(["B", "A", "C"]);
  expect(withScenarioMoved(f, 0, -1)).toBe(f);
  expect(withScenarioMoved(f, 2, 3)).toBe(f);
  expect(withScenarioMoved(f, 1, 1)).toBe(f);
});

test("scenarioNumbers counts the scenarios the file holds and skips drafts", () => {
  expect(scenarioNumbers([sc("A"), sc("D", "draft"), sc("B", "published"), sc("E", "draft")])).toEqual([
    1,
    null,
    2,
    null,
  ]);
  expect(scenarioNumbers([])).toEqual([]);
});

// specs/ui/ui.feature.md "Add A Scenario Button": the draft a new scenario
// opens as, and where "New scenario below" / the pane's `+` put it.
test("newScenarioDraft is a new draft under the cleaned name, at insertAt when given", () => {
  const d = newScenarioDraft("  Pay   the  bill ", 2);
  expect(d.index).toBeNull();
  expect(d.isNew).toBe(true);
  expect(d.insertAt).toBe(2);
  expect(d.scenario).toEqual({ name: "Pay the bill", version: 1, status: "draft", body: "", tests: [] });
  expect("insertAt" in newScenarioDraft("Tail")).toBe(false);
});

test("insertAfterScenario lands right after the pane's scenario, wherever its save left it", () => {
  const f = feature(sc("A"), sc("B"), { ...sc("C"), id: "c-doc" });
  // Found by identity: after it.
  expect(insertAfterScenario(f.scenarios, { name: "B", version: 1 }, undefined, 9)).toBe(2);
  // A rename re-sorted the entry; the document id still finds it.
  expect(insertAfterScenario(f.scenarios, { name: "Old C", version: 1 }, "c-doc", 9)).toBe(3);
  // Gone from the feature: the caller's fallback.
  expect(insertAfterScenario(f.scenarios, { name: "Zed", version: 1 }, "no-such", 1)).toBe(1);
});

// specs/ui/ui.feature.md "New version below": a copy of the scenario as its
// next version, right after it, as a draft without the source's id or files.
test("newVersionDraft copies the scenario as its next version, right after it", () => {
  const src: Scenario = {
    ...sc("Pay", "published"),
    id: "pay-doc",
    body: "Given a bill",
    tests: ["t1"],
    files: [{ name: "a.png", path: "a.png" } as never],
  };
  const f = feature(sc("A"), src, sc("B"));
  const d = newVersionDraft(f, 1)!;
  expect(d.index).toBeNull();
  expect(d.isNew).toBe(true);
  expect(d.insertAt).toBe(2);
  expect(d.scenario).toMatchObject({ name: "Pay", version: 2, status: "draft", body: "Given a bill", tests: ["t1"] });
  expect(d.scenario.id).toBeUndefined();
  expect(d.scenario.files).toBeUndefined();
  // One past the highest version of the name, from any of its versions.
  const g = feature({ ...sc("Pay"), version: 1 }, { ...sc("Pay"), version: 3 });
  expect(newVersionDraft(g, 0)!.scenario.version).toBe(4);
  expect(newVersionDraft(g, 5)).toBeNull();
});

// specs/ui/ui.feature.md "New version below": while a new scenario's first
// save is away, the entry that save placed is the pane's own, so the version
// shown doesn't jump one past it.
test("editorVersion leaves the pane's own entry out while its first save is away", () => {
  const v1: Scenario = { ...sc("Pay", "published"), version: 1 };
  const draft = { index: null, isNew: true, scenario: { ...v1, version: 2, status: "draft" as const } };
  const placing: Scenario = { ...draft.scenario };
  // Before the save: one v1, so the new scenario is v2.
  expect(editorVersion(feature(v1), draft, null)).toBe(2);
  // The save placed its entry; the pane has no index yet.
  expect(editorVersion(feature(v1, placing), draft, placing)).toBe(2);
  // Another v2 that is not the pane's own still counts.
  expect(editorVersion(feature(v1, { ...placing }), draft, placing)).toBe(3);
  // The answer came back: the pane's index leaves its entry out.
  expect(editorVersion(feature(v1, placing), { ...draft, index: 1 }, null)).toBe(2);
  // An entry already in the feature keeps its version.
  expect(editorVersion(feature(v1), { index: 0, isNew: false, scenario: v1 }, null)).toBe(1);
  expect(editorVersion(null, null, null)).toBe(1);
});
