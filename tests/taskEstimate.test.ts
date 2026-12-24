// A task's estimate as text (specs/app/tasks.feature.md "Add task to Google
// Calendar", src/server/estimate.ts): its grammar, its canonical form and the
// line it is on its page. What proposes one, and the calendar event made of
// it, are tested with the tasks plugin (SpecDriven/plugins, plugins/tasks).

import { describe, expect, test } from "bun:test";
import { formatEstimate, formatEstimateLine, parseEstimate, parseEstimateLine } from "../src/server/estimate";

describe("estimates", () => {
  test("an estimate parses minutes, hours and both, and formats back canonically", () => {
    expect(parseEstimate("30m")).toBe(30);
    expect(parseEstimate("2h")).toBe(120);
    expect(parseEstimate("1h30m")).toBe(90);
    expect(parseEstimate("1h 30m")).toBe(90);
    expect(parseEstimate("1 hour 30 minutes")).toBe(90);
    expect(parseEstimate("1.5h")).toBe(90);
    expect(parseEstimate("45 min")).toBe(45);
    expect(parseEstimate(" 90 ")).toBe(90);
    expect(formatEstimate(30)).toBe("30m");
    expect(formatEstimate(120)).toBe("2h");
    expect(formatEstimate(90)).toBe("1h 30m");
    for (const minutes of [1, 15, 59, 60, 61, 90, 480, 10080]) {
      expect(parseEstimate(formatEstimate(minutes))).toBe(minutes);
    }
  });

  test("an estimate outside one minute to a week, or in words, is not one", () => {
    expect(parseEstimate("0m")).toBeNull();
    expect(parseEstimate("0")).toBeNull();
    expect(parseEstimate("8 days")).toBeNull();
    expect(parseEstimate("169h")).toBeNull();
    expect(parseEstimate("half day")).toBeNull();
    expect(parseEstimate("soon")).toBeNull();
    expect(parseEstimate("")).toBeNull();
    expect(parseEstimate("1h 30")).toBeNull();
  });

  test("the Estimate line is read and written like the assignment's", () => {
    expect(formatEstimateLine(90)).toBe("**Estimate:** 1h 30m");
    expect(parseEstimateLine("**Estimate:** 1h 30m")).toBe(90);
    expect(parseEstimateLine("  **estimate:**  2 hours ")).toBe(120);
    expect(parseEstimateLine("**Estimate:** two days")).toBeNull();
    expect(parseEstimateLine("**Assigned:** Ada")).toBeNull();
    expect(parseEstimateLine("Estimate: 2h")).toBeNull();
  });
});
