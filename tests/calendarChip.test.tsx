// The calendar chip of a task and the switch behind it (specs/app/tasks
// .feature.md "Add task to Google Calendar", src/plugins/builtin/tasks/ui):
// shown only while Settings → Tasks has it on, opening on the task's own
// estimate, a model's, or none, and keeping the one the link was made with.
// Needs a DOM, borrowed the way tests/mcpServersDialog.test.tsx does.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "location",
  "localStorage",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MutationObserver",
  "KeyboardEvent",
  "MouseEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;
const realFetch = globalThis.fetch;

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
});

afterAll(async () => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  saved.clear();
  await happyWindow?.happyDOM.close();
});

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CalendarChip } from "../src/plugins/builtin/tasks/ui/CalendarChip";
import { TasksSettings } from "../src/plugins/builtin/tasks/ui/TasksSettings";
import { calendarSwitch } from "../src/plugins/builtin/tasks/ui/calendarSwitch";
import type { PageChipProps } from "../src/plugins/sdk/client";

let root: Root;
let box: HTMLElement;
/** What the server answers, by method and path, and what it was asked. */
let answers: Record<string, () => Response>;
let asked: string[];

beforeEach(async () => {
  asked = [];
  answers = { "GET /api/tasks-settings": () => Response.json({ googleCalendar: true }) };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    asked.push(key);
    return (answers[key] ?? (() => Response.json({ error: `unexpected ${key}` }, { status: 500 })))();
  }) as unknown as typeof fetch;
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
  await calendarSwitch.load();
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  calendarSwitch.reset();
  globalThis.fetch = realFetch;
});

const ESTIMATE = "POST /api/tasks/tasks%2Fship-v2.md/estimate";
const TEXT = "# Ship v2\n\n**Assigned:** Ada\n\nCut the build.\n";
const kept: string[] = [];
const props = (page: Partial<PageChipProps["page"]> = {}): PageChipProps => ({
  page: { fileName: "tasks/ship-v2.md", name: "Ship v2", ...page },
  text: TEXT,
  link: "/tasks/ship-v2",
  save: async (text) => {
    kept.push(text);
    return true;
  },
});
const chip = () => box.querySelector<HTMLButtonElement>("button.page-estimate");
const field = () => box.querySelector<HTMLInputElement>('input[aria-label="Estimate"]');
const press = (el: HTMLElement) => act(async () => el.click());

test("the calendar chip shows only while Google Calendar is switched on", async () => {
  await act(async () => root.render(<CalendarChip {...props()} />));
  expect(chip()?.textContent).toBe("Add to calendar");
  // Settings → Tasks flips it, and an open task follows; a refusal puts it back.
  answers["PUT /api/tasks-settings"] = () => Response.json({ googleCalendar: false });
  await act(async () => void (await calendarSwitch.save(false)));
  expect(chip()).toBeNull();
  answers["PUT /api/tasks-settings"] = () => Response.json({ error: "no" }, { status: 403 });
  await act(async () => expect(await calendarSwitch.save(true)).toBe("no"));
  expect(chip()).toBeNull();
});

test("Settings → Tasks flips the Google Calendar switch", async () => {
  await act(async () => root.render(<TasksSettings />));
  const input = box.querySelector<HTMLInputElement>('input[role="switch"]')!;
  expect(input.checked).toBe(true);
  answers["PUT /api/tasks-settings"] = () => Response.json({ googleCalendar: false });
  await press(input);
  expect(asked.at(-1)).toBe("PUT /api/tasks-settings");
  expect(box.textContent).toContain("Tasks have no calendar button.");
});

test("a task's calendar form opens on a model's estimate, and keeps the one it was made with", async () => {
  kept.length = 0;
  answers[ESTIMATE] = () => Response.json({ minutes: 90 });
  await act(async () => root.render(<CalendarChip {...props()} />));
  await press(chip()!);
  expect(field()?.value).toBe("1h 30m");
  const link = box.querySelector<HTMLAnchorElement>("a.button-link")!;
  const event = new URL(link.getAttribute("href")!).searchParams;
  expect(event.get("text")).toBe("Ship v2");
  expect(event.get("details")).toContain("Cut the build.");
  expect(event.get("details")).not.toContain("**Assigned:**");
  link.addEventListener("click", (e) => e.preventDefault());
  await press(link);
  expect(kept).toEqual(["# Ship v2\n\n**Assigned:** Ada\n\n**Estimate:** 1h 30m\n\nCut the build.\n"]);
  expect(field()).toBeNull();
});

test("a task's calendar form opens empty when no model proposes, and on the task's own estimate without asking", async () => {
  answers[ESTIMATE] = () => Response.json({ error: "No agent can estimate" }, { status: 503 });
  await act(async () => root.render(<CalendarChip {...props()} />));
  await press(chip()!);
  expect(field()?.value).toBe("");
  expect(box.textContent).toContain("How long will this take?");
  await press(chip()!);

  asked.length = 0;
  await act(async () => root.render(<CalendarChip {...props({ estimate: 120 })} />));
  expect(chip()?.textContent).toBe("2h");
  await press(chip()!);
  expect(field()?.value).toBe("2h");
  expect(asked).toEqual([]);
});
