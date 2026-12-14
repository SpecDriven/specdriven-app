// Spec folders (specs/app/spec-folders.feature.md): the switch dialog in
// src/frontend/SpecFolders.tsx as static markup — the modal that covers the
// app while a folder switch runs — and the recent list's parser. App.tsx
// owns the state; what these check is what the user is shown for it.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  FolderSwitchDialog,
  SWITCH_STEPS,
  parseRecentFolders,
} from "../src/frontend/SpecFolders";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("FolderSwitchDialog — Switch spec folder", () => {
  test("a modal dialog names the folder being opened and the step it is on", () => {
    const markup = html(<FolderSwitchDialog folder="/Users/me/specs/insurance" step="opening" />);
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain("Switching spec folder");
    expect(markup).toContain("<strong>insurance</strong>");
    expect(markup).toContain("/Users/me/specs/insurance");
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain('aria-valuetext="Opening the folder"');
  });

  test("the steps read done → current → pending as the switch advances", () => {
    const classes = (markup: string) =>
      [...markup.matchAll(/class="switch-step (\w+)"/g)].map((m) => m[1]);
    expect(SWITCH_STEPS.map((s) => s.id)).toEqual(["saving", "opening", "loading"]);
    expect(classes(html(<FolderSwitchDialog folder="/a" step="saving" />))).toEqual([
      "current",
      "pending",
      "pending",
    ]);
    expect(classes(html(<FolderSwitchDialog folder="/a" step="opening" />))).toEqual([
      "done",
      "current",
      "pending",
    ]);
    expect(classes(html(<FolderSwitchDialog folder="/a" step="loading" />))).toEqual([
      "done",
      "done",
      "current",
    ]);
    expect(html(<FolderSwitchDialog folder="/a" step="loading" />)).toContain('aria-current="step"');
  });

  test("nothing on it can be pressed — no buttons, and it says the rest waits", () => {
    const markup = html(<FolderSwitchDialog folder="/a" step="saving" />);
    expect(markup).not.toContain("<button");
    expect(markup).toContain("Everything else waits until the folder has loaded.");
    // Its own backdrop, stacked above every other dialog.
    expect(markup).toContain('class="dialog-backdrop switch-backdrop"');
  });
});

describe("parseRecentFolders", () => {
  test("keeps well-formed entries in order and drops the rest", () => {
    expect(
      parseRecentFolders([
        { path: "/a", kind: "spec" },
        { path: "/b", kind: "code" },
        { path: "/c", kind: "other" },
        { kind: "spec" },
        "/d",
        null,
      ]),
    ).toEqual([
      { path: "/a", kind: "spec" },
      { path: "/b", kind: "code" },
    ]);
    expect(parseRecentFolders(undefined)).toEqual([]);
  });
});
