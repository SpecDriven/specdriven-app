// The plan dialog (specs/agents/agent-pane.feature.md "Approving a plan picks
// the mode it is carried out in"): Claude's ExitPlanMode request becomes a
// plan card whose dialog opens by itself, shows the plan, and answers with
// the permission mode the user picked — or keeps Claude planning. React
// needs a DOM for the dialog, so this file borrows one the way
// tests/agentTabs.test.tsx does.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { TranscriptRow, type Answer } from "../src/frontend/AgentPane";
import type { TranscriptItem } from "../src/frontend/agentChat";
import {
  initialPlanMode,
  keepPlanningMessage,
  planModeOptions,
  planOf,
  type PlanModeOption,
} from "../src/frontend/PlanApprovalDialog";
import { CLAUDE_AGENT, CODEX_AGENT } from "./fixtures/agents";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "localStorage",
  "HTMLElement",
  "HTMLTextAreaElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "Event",
  "MutationObserver",
  "FocusEvent",
  "KeyboardEvent",
  "MouseEvent",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;
let root: Root | null = null;
let host: HTMLElement | null = null;

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

afterAll(async () => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  saved.clear();
  await happyWindow?.happyDOM.close();
});

const at = "2026-11-30T10:00:00.000Z";
const PLAN = "## Plan\n\n1. Add the dialog\n2. Test it";

function planItem(requestId: string, resolved?: { behavior: "allow" | "deny"; via: string }): TranscriptItem {
  return {
    kind: "permission",
    id: `p:${requestId}`,
    requestId,
    toolName: "ExitPlanMode",
    input: { plan: PLAN },
    summary: "",
    suggestions: [],
    ...(resolved ? { resolved } : {}),
    at,
  };
}

function render(item: TranscriptItem, onAnswer: (a: Answer) => void, agent = CLAUDE_AGENT) {
  host = document.createElement("div");
  document.body.appendChild(host);
  const r = createRoot(host);
  root = r;
  act(() => r.render(<TranscriptRow item={item} agent={agent} onAnswer={onAnswer} />));
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Implement this plan?"]');
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);
const click = (el: Element | null | undefined) =>
  act(() => {
    el!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }) as unknown as Event);
  });

describe("what the plan dialog offers", () => {
  const options: PlanModeOption[] = CLAUDE_AGENT.capabilities.permissionModes.map((mode) => ({
    mode,
    label: mode,
    description: "",
  }));

  test("only ExitPlanMode with a plan is a plan", () => {
    expect(planOf("ExitPlanMode", { plan: "x" })).toBe("x");
    expect(planOf("ExitPlanMode", {})).toBeNull();
    expect(planOf("Bash", { plan: "x" })).toBeNull();
  });

  test("every mode but plan is offered, starting on the default, else Accept edits, else the first", () => {
    const offered = planModeOptions(options);
    expect(offered.map((o) => o.mode)).not.toContain("plan");
    expect(offered).toHaveLength(options.length - 1);
    expect(initialPlanMode(offered, "auto")).toBe("auto");
    expect(initialPlanMode(offered, "plan")).toBe("acceptEdits");
    expect(initialPlanMode(offered.filter((o) => o.mode !== "acceptEdits"), "plan")).toBe(offered[0]!.mode);
    expect(initialPlanMode([], "auto")).toBeNull();
  });

  test("keeping Claude planning tells it what the user said, or just to keep planning", () => {
    expect(keepPlanningMessage("  Keep the old route  ")).toBe("The user wants to keep planning: Keep the old route");
    expect(keepPlanningMessage(" ")).toBe("The user wants to keep planning.");
  });
});

describe("the plan card and its dialog", () => {
  test("a plan card shows the plan and says how it was answered", () => {
    const open = renderToStaticMarkup(<TranscriptRow item={planItem("s1")} agent={CLAUDE_AGENT} />);
    expect(open).toContain("Claude has a plan");
    expect(open).toContain("Add the dialog");
    expect(open).not.toContain("Allow once");
    const approved = renderToStaticMarkup(
      <TranscriptRow item={planItem("s2", { behavior: "allow", via: "user" })} agent={CLAUDE_AGENT} />,
    );
    expect(approved).toContain("Approved");
    const kept = renderToStaticMarkup(
      <TranscriptRow item={planItem("s3", { behavior: "deny", via: "user" })} agent={CLAUDE_AGENT} />,
    );
    expect(kept).toContain("Kept planning");
    const stopped = renderToStaticMarkup(
      <TranscriptRow item={planItem("s4", { behavior: "deny", via: "interrupt" })} agent={CLAUDE_AGENT} />,
    );
    expect(stopped).toContain("Not approved (stopped)");
  });

  test("the dialog opens by itself and Implement plan answers with the mode picked", () => {
    const answers: Answer[] = [];
    render(planItem("d1"), (a) => answers.push(a));
    const d = dialog();
    expect(d).not.toBeNull();
    expect(d!.textContent).toContain("Add the dialog");
    const radios = [...d!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.value)).toEqual(["auto", "default", "acceptEdits", "bypassPermissions"]);
    // Claude's default mode is where the dialog starts.
    expect(radios.find((r) => r.checked)?.value).toBe(CLAUDE_AGENT.defaultPermissionMode);
    click(radios.find((r) => r.value === "acceptEdits"));
    click(button("Implement plan"));
    expect(answers).toEqual([{ requestId: "d1", behavior: "allow", permissionMode: "acceptEdits" }]);
    expect(dialog()).toBeNull();
  });

  test("Keep planning sends what should change as a denial", () => {
    const answers: Answer[] = [];
    render(planItem("d2"), (a) => answers.push(a));
    click(button("Keep planning…"));
    const box = dialog()!.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => {
      box.focus();
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Split step 2");
      box.dispatchEvent(new window.KeyboardEvent("keyup", { key: "a", bubbles: true }) as unknown as Event);
    });
    click(button("Keep planning"));
    expect(answers).toEqual([
      { requestId: "d2", behavior: "deny", message: "The user wants to keep planning: Split step 2" },
    ]);
  });

  test("closing the dialog answers nothing, and Review plan brings it back", () => {
    const answers: Answer[] = [];
    render(planItem("d3"), (a) => answers.push(a));
    click(dialog()!.querySelector('button[aria-label="Close"]'));
    expect(dialog()).toBeNull();
    expect(answers).toEqual([]);
    // Shown again (another tab and back): it stays closed.
    act(() => root!.unmount());
    render(planItem("d3"), (a) => answers.push(a));
    expect(dialog()).toBeNull();
    click(button("Review plan…"));
    expect(dialog()).not.toBeNull();
  });

  test("an agent with no permission modes is asked only whether to go ahead", () => {
    const answers: Answer[] = [];
    const bare = { ...CODEX_AGENT, capabilities: { ...CODEX_AGENT.capabilities, permissionModes: [] } };
    render(planItem("d4"), (a) => answers.push(a), bare);
    expect(dialog()!.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    click(button("Implement plan"));
    expect(answers).toEqual([{ requestId: "d4", behavior: "allow" }]);
  });
});
