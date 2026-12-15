// The recent folders menu once "Manage folders…" is gone
// (specs/app/spec-folders.feature.md "The recent folders menu") and
// specs/app/code-repo-mode.feature.md "Initialize a code folder as a specs
// folder", on the page: the web version opens another folder from the ▾
// menu, the desktop app from its File menu; a folder opened as code is made
// a specs folder from the same menu, or from File → Initialize as Specs
// Folder…, which the shell sends the page as INIT_SPECS_EVENT.
//
// The real App in happy-dom over the real API (the harness of
// syncProblem.test.tsx), on a code folder that is a git repository.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLFormElement",
  "Element",
  "Node",
  "Text",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
  "PopStateEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    let value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
    if (typeof value === "function" && /^[a-z]/.test(key)) value = (value as Function).bind(w);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 0));
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  saved.clear();
  await happyWindow?.happyDOM.close();
});

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/frontend/App";
import { handleApi, reloader } from "../src/server/api";
import { INIT_SPECS_EVENT } from "../src/server/intentNames";
import { readState, writeState } from "../src/server/state";
import { setWindowOpener } from "../src/server/windows";

let root: string;
let reactRoot: Root | undefined;
let host: HTMLElement | undefined;
const realFetch = globalThis.fetch;
const realEnv = { SPECDRIVEN_ROOT: process.env.SPECDRIVEN_ROOT, SPECDRIVEN_HOME: process.env.SPECDRIVEN_HOME };

afterEach(async () => {
  await act(async () => reactRoot?.unmount());
  host?.remove();
  reactRoot = undefined;
  globalThis.fetch = realFetch;
  setWindowOpener(null);
  reloader.stop();
  if (root) await rm(root, { recursive: true, force: true });
  for (const [name, value] of Object.entries(realEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function git(dir: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], { cwd: dir });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
  return proc.stdout.toString();
}

/** The app on a code folder — a git repository of notes — with the API answering in-process. */
async function openOnCodeFolder(extra: Record<string, string> = {}): Promise<string> {
  root = await realpath(await mkdtemp(join(tmpdir(), "specdriven-foldermenu-")));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = join(root, "home");
  const dir = join(root, "handbook");
  await mkdir(join(dir, "notes"), { recursive: true });
  await writeFile(join(dir, "notes", "onboarding.md"), "# Onboarding\n");
  for (const [file, text] of Object.entries(extra)) await writeFile(join(dir, file), text);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Ada");
  git(dir, "config", "user.email", "ada@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  await writeState({ openCodeRepo: dir, recentFolders: [{ path: dir, kind: "code" }], reloadFrequencySeconds: 0 }, root);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost/");
    const res = await handleApi(new Request(url, init));
    return res ?? new Response("Not found", { status: 404 });
  }) as typeof fetch;
  happyWindow!.happyDOM.setURL("http://localhost/");
  host = document.createElement("div");
  document.body.appendChild(host);
  reactRoot = createRoot(host);
  await act(async () => reactRoot!.render(<App />));
  await until(() => toggle() !== null, "the recent folders button");
  return dir;
}

/** Waits for the app's fetches and renders to settle on `done`. */
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (done()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  throw new Error(`gave up waiting for ${what}; the page shows: ${host?.textContent?.slice(0, 400)}`);
}

const toggle = () => host!.querySelector<HTMLButtonElement>("button.repo-recent-toggle");
const menuItems = () => [...host!.querySelectorAll<HTMLElement>(".repo-recent-menu [role^='menuitem']")];
const menuLabels = () => menuItems().map((el) => el.textContent?.trim() ?? "");

async function openMenu(): Promise<string[]> {
  await act(async () => toggle()!.click());
  await until(() => menuItems().length > 0, "the recent folders menu");
  return menuLabels();
}

test("the web version's ▾ menu opens a folder by path and initializes a code folder; Manage folders is gone", async () => {
  const dir = await openOnCodeFolder();
  const labels = await openMenu();
  expect(labels).toContain("Open folder…");
  expect(labels).toContain("Initialize as specs folder…");
  expect(labels.some((l) => l.includes("Manage folders"))).toBe(false);

  // Initialize: asked first, then set up, committed and opened as specifications.
  const init = menuItems().find((el) => el.textContent?.includes("Initialize as specs folder…"))!;
  await act(async () => init.click());
  await until(() => host!.querySelector(".modal-dialog") !== null, "the question");
  expect(host!.querySelector(".modal-dialog")!.textContent).toContain("handbook becomes a specs folder");
  const yes = [...host!.querySelectorAll<HTMLButtonElement>(".modal-dialog button")].find((b) => b.textContent === "Initialize")!;
  await act(async () => yes.click());
  await until(() => toggle() !== null && !toggle()!.disabled && host!.querySelector(".modal-dialog") === null, "the switch");
  let state: { codeRepoMode?: boolean; dataRepo?: string | null; recentFolders?: unknown } = {};
  for (let i = 0; i < 100 && state.codeRepoMode !== false; i++) {
    state = (await (await handleApi(new Request("http://localhost/api/state")))!.json()) as typeof state;
    if (state.codeRepoMode !== false) await act(async () => new Promise((r) => setTimeout(r, 20)));
  }
  expect(state.dataRepo).toBe(dir);
  expect(state.recentFolders).toEqual([{ path: dir, kind: "spec" }]);
  expect((await stat(join(dir, ".specdriven", "data-format.yaml"))).isFile()).toBe(true);
  // Its own commit; opening it as specifications then adds what every specs folder gets (AGENTS.md).
  expect(git(dir, "log", "--format=%s").trim().split("\n")).toContain("Set up specifications");
  // A specs folder is not offered initializing again.
  expect(await openMenu()).not.toContain("Initialize as specs folder…");
});

test("the desktop app's ▾ menu has no Open folder… — File → Open Folder… does that — and File → Initialize asks the page", async () => {
  setWindowOpener(() => "opened");
  const dir = await openOnCodeFolder();
  const labels = await openMenu();
  expect(labels).not.toContain("Open folder…");
  expect(labels).not.toContain("New window");
  expect(labels).toContain("Initialize as specs folder…");
  await act(async () => toggle()!.click());

  // The shell's File menu item: the page asks, and a no leaves the folder as it was.
  await act(async () => window.dispatchEvent(new Event(INIT_SPECS_EVENT)));
  await until(() => host!.querySelector(".modal-dialog") !== null, "the question");
  const no = [...host!.querySelectorAll<HTMLButtonElement>(".modal-dialog button")].find((b) => b.textContent === "Cancel")!;
  await act(async () => no.click());
  await until(() => host!.querySelector(".modal-dialog") === null, "the question to close");
  expect(await stat(join(dir, ".specdriven")).catch(() => null)).toBeNull();
  expect((await readState(root)).openCodeRepo).toBe(dir);
});

test("a plugin marketplace is never asked about, a notice says why it can't be a specs folder", async () => {
  const dir = await openOnCodeFolder({ "marketplace.json": '{"name":"ours","plugins":[]}\n' });
  await openMenu();
  const init = menuItems().find((el) => el.textContent?.includes("Initialize as specs folder…"))!;
  await act(async () => init.click());
  await until(() => host!.querySelector(".modal-dialog") !== null, "the notice");
  const dialog = host!.querySelector(".modal-dialog")!;
  expect(dialog.textContent).toContain("handbook can't be a specs folder");
  expect(dialog.textContent).toContain("handbook is a plugin marketplace (it has marketplace.json), not a specs folder");
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button")].map((b) => b.textContent);
  expect(buttons).toEqual(["OK"]);
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>("button")][0]!.click());
  await until(() => host!.querySelector(".modal-dialog") === null, "the notice to close");
  expect(await stat(join(dir, ".specdriven")).catch(() => null)).toBeNull();
  expect((await readState(root)).openCodeRepo).toBe(dir);
});
