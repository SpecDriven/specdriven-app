// Automates specs/editor/common-editor.feature.md "Tab indents a list item":
// the edits Tab and Shift+Tab make on a list item in the Markdown editor's
// source pane (src/frontend/listIndent.ts). The keys themselves, in a
// mounted editor, are in tests/commonEditor.test.tsx.
import { describe, expect, test } from "bun:test";
import { listIndentChanges } from "../src/frontend/listIndent";
import { listLine, listParents, listRun } from "../src/frontend/markdownSyntax";

/** The text after Tab (`dir` 1) or Shift+Tab (-1) with the selection given; null when the key is not taken. */
function shift(text: string, from: number, to: number, dir: 1 | -1): string | null {
  const changes = listIndentChanges(text, from, to, dir);
  if (!changes) return null;
  let out = text;
  for (const c of [...changes].reverse()) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}
/** The same with the caret anywhere on the line holding `word`. */
const tab = (text: string, word: string, dir: 1 | -1 = 1) => shift(text, text.indexOf(word), text.indexOf(word), dir);

describe("listLine", () => {
  test("reads a bulleted and a numbered item, with its indent and its marker", () => {
    expect(listLine("- one")).toEqual({ lead: 0, indent: 0, ordered: false, marker: "-", content: "one" });
    expect(listLine("   12) two")).toEqual({ lead: 3, indent: 3, ordered: true, marker: "12)", content: "two" });
    // A tab before the marker is four columns.
    expect(listLine("\t* three")).toMatchObject({ lead: 1, indent: 4, marker: "*" });
  });

  test("is nothing for a paragraph, a rule, or a marker with no space after it", () => {
    expect(listLine("plain text")).toBeNull();
    expect(listLine("---")).toBeNull();
    expect(listLine("-one")).toBeNull();
    expect(listLine("1.one")).toBeNull();
  });
});

describe("listRun", () => {
  const run = (text: string, from = 0) => listRun(text.split("\n"), from, (l) => l);
  /** The lists as nested arrays of their items' text, a numbered list marked. */
  const shape = (lists: ReturnType<typeof run>["lists"]): unknown[] =>
    lists.map((list) => [
      list.ordered ? "ol" : "ul",
      ...list.items.map((item) => (item.lists.length > 0 ? [item.line.content, ...shape(item.lists)] : item.line.content)),
    ]);

  test("nests each item under the item it is indented beneath, and ends at the first other line", () => {
    const { lists, end } = run("- a\n  - b\n    1. c\n- d\n\nafter");
    expect(shape(lists)).toEqual([["ul", ["a", ["ul", ["b", ["ol", "c"]]]], "d"]]);
    expect(end).toBe(4);
  });

  test("keeps bullets and numbers at one level as lists of their own, and starts where it is told", () => {
    const { lists, end } = run("intro\n- a\n1. b\n2. c");
    expect(lists).toEqual([]);
    expect(end).toBe(0);
    const from = run("intro\n- a\n1. b\n2. c", 1);
    expect(shape(from.lists)).toEqual([["ul", "a"], ["ol", "b", "c"]]);
    expect(from.lists[1]!.items.map((item) => item.index)).toEqual([2, 3]);
    expect(from.end).toBe(4);
  });
});

describe("listParents", () => {
  test("an item two columns or more to the right of the one above is under it", () => {
    expect(listParents([0, 2, 2, 0])).toEqual([-1, 0, 0, -1]);
    expect(listParents([0, 3, 6, 3, 0])).toEqual([-1, 0, 1, 0, -1]);
    // One column is the same level, as a slip of the space bar would be.
    expect(listParents([0, 1, 0])).toEqual([-1, -1, -1]);
  });

  test("a list may start indented, and an item further left is still at its top", () => {
    expect(listParents([2, 2])).toEqual([-1, -1]);
    expect(listParents([2, 0, 2])).toEqual([-1, -1, 1]);
  });
});

describe("Tab on a list item", () => {
  test("nests a bullet under the bullet above, at that item's text", () => {
    expect(tab("- a\n- b\n- c", "b")).toBe("- a\n  - b\n- c");
    expect(tab("* a\n* b", "b")).toBe("* a\n  * b");
  });

  test("nests under a numbered item at its text, three columns in", () => {
    expect(tab("1. a\n- b", "b")).toBe("1. a\n   - b");
    expect(tab("10. a\n- b", "b")).toBe("10. a\n    - b");
  });

  test("joins the items already nested under the item above, at their indent", () => {
    expect(tab("1. a\n  - x\n- b", "b")).toBe("1. a\n  - x\n  - b");
  });

  test("goes one level deeper each time, never deeper than under the item above", () => {
    const once = tab("- a\n  - b\n  - c", "c");
    expect(once).toBe("- a\n  - b\n    - c");
    // c is now the first item under b: nothing above it to go under.
    expect(tab(once!, "c")).toBe(once);
  });

  test("leaves the first item of a list where it is, and still takes the key", () => {
    expect(listIndentChanges("- a\n- b", 0, 0, 1)).toEqual([]);
    expect(listIndentChanges("text\n\n1. a\n2. b", 8, 8, 1)).toEqual([]);
  });

  test("is not taken on a line that is no list item", () => {
    expect(listIndentChanges("hello\n- a", 2, 2, 1)).toBeNull();
    expect(listIndentChanges("- a\n\nhello", 6, 6, -1)).toBeNull();
    expect(listIndentChanges("---", 0, 0, 1)).toBeNull();
  });

  test("takes the items nested under the item along", () => {
    expect(tab("- a\n- b\n  - c\n    - d\n- e", "b")).toBe("- a\n  - b\n    - c\n      - d\n- e");
  });

  test("moves every list item the selection reaches under the item above them", () => {
    const text = "- a\n- b\n- c\n- d";
    expect(shift(text, text.indexOf("b"), text.indexOf("c"), 1)).toBe("- a\n  - b\n  - c\n- d");
    // A selection that ends at the start of a line does not take that line.
    expect(shift(text, text.indexOf("- b"), text.indexOf("- c"), 1)).toBe("- a\n  - b\n- c\n- d");
  });

  test("moves the list items in a selection that also holds other lines", () => {
    const text = "- a\n- b\n\nplain\n\n1. x\n2. y";
    expect(shift(text, text.indexOf("b"), text.length, 1)).toBe("- a\n  - b\n\nplain\n\n1. x\n   1. y");
  });

  test("an item and one nested under it, both selected, move once together", () => {
    const text = "- a\n- b\n  - c";
    expect(shift(text, text.indexOf("b"), text.length, 1)).toBe("- a\n  - b\n    - c");
  });

  test("reads a tab as four columns, and writes spaces", () => {
    expect(tab("- a\n\t- b\n\t- c", "c")).toBe("- a\n\t- b\n      - c");
  });
});

describe("Shift+Tab on a list item", () => {
  test("brings a nested item back out to the level of the item it was under", () => {
    expect(tab("- a\n  - b\n- c", "b", -1)).toBe("- a\n- b\n- c");
    expect(tab("1. a\n   - b", "b", -1)).toBe("1. a\n- b");
  });

  test("leaves an item at the top level where it is, and still takes the key", () => {
    expect(listIndentChanges("- a\n- b", 5, 5, -1)).toEqual([]);
  });

  test("takes the items nested under the item back out with it", () => {
    expect(tab("- a\n  - b\n    - c\n- d", "b", -1)).toBe("- a\n- b\n  - c\n- d");
  });

  test("undoes a Tab", () => {
    const text = "1. a\n2. b\n   - x\n3. c";
    expect(tab(tab(text, "b")!, "b", -1)).toBe(text);
  });
});

describe("numbered lists", () => {
  test("a nested item starts its own list at one, and the list it left closes the gap", () => {
    expect(tab("1. a\n2. b\n3. c", "b")).toBe("1. a\n   1. b\n2. c");
    expect(tab("1) a\n2) b\n3) c", "b")).toBe("1) a\n   1) b\n2) c");
  });

  test("an item joining a nested list takes the next number in it", () => {
    expect(tab("1. a\n   1. x\n2. b\n3. c", "b")).toBe("1. a\n   1. x\n   2. b\n2. c");
  });

  test("an item brought back out takes the next number after the item it was under", () => {
    expect(tab("1. a\n   1. b\n   2. c\n2. d", "b", -1)).toBe("1. a\n2. b\n   1. c\n3. d");
  });

  test("a list that starts later keeps its start", () => {
    expect(tab("3. a\n4. b\n5. c", "b")).toBe("3. a\n   1. b\n4. c");
  });

  test("a list no item left or joined keeps the numbers it was written with", () => {
    expect(tab("- a\n- b\n  1. x\n  1. y", "b")).toBe("- a\n  - b\n    1. x\n    1. y");
  });
});
