// The source-check dialog (src/frontend/SourceCheckDialog.tsx): before a
// session starts in a code repo it shows how the branch stands against its
// remote of record and offers a merge, a rebase, or to start as-is — offline
// or local-only, only the state and a confirm (specs/agents/
// agent-plugins.feature.md "A coding session should check that source is up to
// date"). The summary and the button set are pure, so the right words and the
// right buttons per state are checked without a DOM (bun test has none).
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  SourceCheckFields,
  WorktreeAheadFields,
  aheadWarning,
  canRefresh,
  refreshHint,
  sourceHeading,
  sourceSummary,
  worktreeAheadSummary,
} from "../src/frontend/SourceCheckDialog";
import { RequestError, worktreeAheadOf, worktreeSwitchedNote } from "../src/frontend/agentChat";
import type { SourceStatus, WorktreeAhead } from "../src/frontend/agentChat";

const noop = () => undefined;
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!);

const base: SourceStatus = {
  repo: "/code",
  branch: "main",
  upstream: "origin/main",
  online: true,
  hasRemote: true,
  detached: false,
  behind: 0,
  ahead: 0,
  dirty: false,
};

const behind: SourceStatus = { ...base, behind: 2 };
const offline: SourceStatus = { ...base, behind: 1, online: false, reason: "Could not reach origin — showing the last known state" };
const localOnly: SourceStatus = { ...base, upstream: undefined, hasRemote: false, reason: "The branch has no upstream — local only" };
const detached: SourceStatus = { ...base, branch: undefined, detached: true, reason: "HEAD is detached — no branch to refresh" };
const dirtyBehind: SourceStatus = { ...base, behind: 1, dirty: true };

describe("sourceSummary", () => {
  test("names how far behind and ahead the branch is of its upstream", () => {
    expect(sourceSummary(behind)).toContain("2 behind origin/main");
    expect(sourceSummary({ ...base, ahead: 1 })).toContain("1 ahead of origin/main");
    expect(sourceSummary(base)).toContain("up to date with origin/main");
  });
  test("flags an offline (last-known) comparison and uncommitted changes", () => {
    expect(sourceSummary(offline)).toContain("last known");
    expect(sourceSummary(dirtyBehind)).toContain("uncommitted changes");
  });
  test("says local-only and detached in words, with no upstream talk", () => {
    expect(sourceSummary(localOnly)).toContain("local only");
    expect(sourceSummary(detached)).toContain("detached HEAD");
  });
});

describe("canRefresh", () => {
  test("is on only with a remote, a clean tree, online, and a branch", () => {
    expect(canRefresh(behind)).toBe(true);
    expect(canRefresh(offline)).toBe(false);
    expect(canRefresh(localOnly)).toBe(false);
    expect(canRefresh(detached)).toBe(false);
    expect(canRefresh(dirtyBehind)).toBe(false);
  });
});

describe("refreshHint", () => {
  test("explains why a refresh is off when there is a remote but it cannot run", () => {
    expect(refreshHint(dirtyBehind)).toContain("stash");
    expect(refreshHint(offline)).toContain("could not be reached");
    expect(refreshHint(behind)).toBeNull();
    expect(refreshHint(localOnly)).toBeNull();
  });
});

describe("SourceCheckFields", () => {
  test("a behind branch offers Rebase, Update, Start anyway, and Cancel", () => {
    const markup = html(<SourceCheckFields status={behind} onRefresh={noop} onStartAnyway={noop} onCancel={noop} />);
    const labels = buttons(markup);
    expect(labels).toContain("Cancel");
    expect(labels).toContain("Start anyway");
    expect(labels.some((l) => l.includes("Rebase"))).toBe(true);
    expect(labels.some((l) => l.includes("Update"))).toBe(true);
    expect(markup).toContain(sourceSummary(behind));
  });

  test("offline and local-only drop the refresh buttons and keep confirm-or-cancel", () => {
    for (const status of [offline, localOnly, detached, dirtyBehind]) {
      const labels = buttons(html(<SourceCheckFields status={status} onRefresh={noop} onStartAnyway={noop} onCancel={noop} />));
      expect(labels).toEqual(["Cancel", "Start anyway"]);
    }
  });

  test("the why-off hint shows when a refresh is blocked, not when it is available", () => {
    expect(html(<SourceCheckFields status={dirtyBehind} onRefresh={noop} onStartAnyway={noop} onCancel={noop} />)).toContain(
      "start-off",
    );
    expect(html(<SourceCheckFields status={behind} onRefresh={noop} onStartAnyway={noop} onCancel={noop} />)).not.toContain(
      "start-off",
    );
  });

  test("busy disables every action so a refresh cannot be double-run", () => {
    const markup = html(<SourceCheckFields status={behind} onRefresh={noop} onStartAnyway={noop} onCancel={noop} busy />);
    const disabled = [...markup.matchAll(/<button[^>]*>/g)].every((m) => m[0]!.includes("disabled"));
    expect(disabled).toBe(true);
  });
});

// A branch ahead of its origin (specs/agents/agent-plugins.feature.md "start
// session with branch that is ahead its origin"): warned about, with where its
// commits are, and started only when the user says to.
describe("a branch ahead of its origin", () => {
  const aheadOnly: SourceStatus = { ...base, ahead: 2, heldBy: ["origin/fix-login"] };
  const worktreeAhead: WorktreeAhead = { branch: "main", upstream: "origin/main", ahead: 1, behind: 0, heldBy: [] };

  test("the warning names the remote branch holding the commits as a likely unmerged pull request, or says they are pushed nowhere", () => {
    expect(aheadWarning(2, ["origin/fix-login"])).toBe(
      "Those commits are on origin/fix-login — perhaps a pull request that is not merged yet. A session started now builds on them.",
    );
    expect(aheadWarning(1)).toBe("That commit is on no branch of the remote yet. A session started now builds on it.");
  });

  test("a branch only ahead offers no pull, only Start anyway or Cancel, under its own heading", () => {
    expect(canRefresh(aheadOnly)).toBe(false);
    expect(sourceHeading(aheadOnly)).toBe("Branch ahead of its origin");
    const markup = html(<SourceCheckFields status={aheadOnly} onRefresh={noop} onStartAnyway={noop} onCancel={noop} />);
    expect(buttons(markup)).toEqual(["Cancel", "Start anyway"]);
    expect(markup).toContain("source-ahead");
    expect(markup).toContain("origin/fix-login");
    expect(markup).not.toContain("start-off");
  });

  test("a branch both ahead and behind still offers the pull, and warns about its own commits", () => {
    const diverged: SourceStatus = { ...aheadOnly, behind: 1 };
    expect(canRefresh(diverged)).toBe(true);
    expect(sourceHeading(diverged)).toBe("Start from up-to-date source");
    const markup = html(<SourceCheckFields status={diverged} onRefresh={noop} onStartAnyway={noop} onCancel={noop} />);
    expect(buttons(markup)).toContain("Update &amp; start");
    expect(markup).toContain("source-ahead");
  });

  test("the worktree warning says what main has that origin lacks, and that a diverged main is not brought level", () => {
    expect(worktreeAheadSummary(worktreeAhead)).toBe("Worktree sessions start from main, which has 1 commit that origin/main does not.");
    expect(worktreeAheadSummary({ ...worktreeAhead, ahead: 2, behind: 3 })).toBe(
      "Worktree sessions start from main, which has 2 commits that origin/main does not and is 3 commits behind it. Started anyway, main is not brought level with origin/main first.",
    );
    const markup = html(<WorktreeAheadFields ahead={worktreeAhead} onStartAnyway={noop} onCancel={noop} />);
    expect(buttons(markup)).toEqual(["Cancel", "Start anyway"]);
    expect(markup).toContain("main is ahead of its origin");
    expect(markup).toContain(aheadWarning(1));
  });

  test("only a 409 that carries the ahead details is read as the worktree warning", () => {
    const data = { error: "x", ahead: { branch: "main", upstream: "origin/main", ahead: 2, behind: 1, heldBy: ["origin/pr", 3] } };
    expect(worktreeAheadOf(new RequestError("x", 409, data))).toEqual({
      branch: "main",
      upstream: "origin/main",
      ahead: 2,
      behind: 1,
      heldBy: ["origin/pr"],
    });
    expect(worktreeAheadOf(new RequestError("x", 500, data))).toBeNull();
    expect(worktreeAheadOf(new RequestError("x", 409, { error: "x" }))).toBeNull();
    expect(worktreeAheadOf(new Error("x"))).toBeNull();
  });

  test("a folder switched to a main started on anyway is not said to be level with origin", () => {
    const worktree = { folder: "/c", repo: "/c", path: "/w", cwd: "/w", branch: "specdriven/x", base: "main", switchedFrom: "feature" };
    expect(worktreeSwitchedNote({ worktree })).toBe("Switched /c from feature to main, level with origin, for the worktree");
    expect(worktreeSwitchedNote({ worktree: { ...worktree, ahead: 2 } })).toBe(
      "Switched /c from feature to main, with its 2 commits origin lacks, for the worktree",
    );
  });
});
