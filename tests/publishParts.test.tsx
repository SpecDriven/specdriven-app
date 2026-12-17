// What the app keeps for the plugins that publish a feature elsewhere — the
// Confluence and the qTest marketplace plugins — and hands them through
// `@specdriven/host` and `@specdriven/client`: the publish request and the
// notice for a page changed since (specs/external-links/confluence-wiki
// .feature.md), the pause between calls, the scope, what a failed call
// answered, and a file handed to the browser to save. The plugins' own
// dialogs and calls are tested in their packages.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfluenceConflictNotice, parentUrlProblem, postConfluencePublish } from "../src/frontend/confluencePublish";
import { FailureDetailsBox } from "../src/frontend/FailureDetails";
import { dispositionFileName, saveBlob } from "../src/frontend/saveFile";
import { isPauseSeconds, MAX_PAUSE_SECONDS, pauseBefore, pauseSecondsFromDraft } from "../src/server/callPause";
import { createFeature, readFeature, readFeatureView, saveConfluencePage, saveFeature } from "../src/server/features";
import { BODY_EXCERPT_CHARS, bodyExcerpt } from "../src/server/httpFailure";
import { escapeXml, isPublishScope } from "../src/server/publishText";

const PARENT = "https://wiki.acme.com/spaces/ABC/pages/99999/Parent+Page";
const WIKI = { base: "https://wiki.acme.com", user: "David V" };
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("publishing a page through the plugin's route", () => {
  let sent: { url: string; body: unknown }[];
  const answer = (body: unknown, status = 200) => {
    sent = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status });
    }) as unknown as typeof fetch;
  };
  const publish = (force?: boolean) =>
    postConfluencePublish("specs/quote.feature.md", { parentUrl: ` ${PARENT} `, scope: "all", ...(force ? { force } : {}) });

  test("sends the parent and the scope, and answers the page", async () => {
    answer({ created: true, title: "Quote Policy" });
    expect(await publish()).toMatchObject({ kind: "done", result: { created: true, title: "Quote Policy" } });
    expect(sent).toEqual([
      { url: "/api/features/specs%2Fquote.feature.md/confluence", body: { parentUrl: PARENT, scope: "all" } },
    ]);
    await publish(true);
    expect(sent[1]!.body).toEqual({ parentUrl: PARENT, scope: "all", force: true });
  });

  test("a page changed in Confluence since is a conflict to ask about, anything else a failure with what is known of it", async () => {
    const conflict = { pageId: "5", url: `${WIKI.base}/pages/5`, version: 7, lastVersion: 6 };
    answer({ error: "changed", conflict }, 409);
    expect(await publish()).toEqual({ kind: "conflict", conflict });
    const details = { method: "POST", url: `${WIKI.base}/rest/api/content`, status: 500, time: "2026-10-23T10:15:00.000Z" };
    answer({ error: "Confluence answered HTTP 500", details }, 502);
    expect(await publish()).toEqual({ kind: "failed", error: "Confluence answered HTTP 500", status: 502, details });
    answer({}, 502);
    expect(await publish()).toEqual({ kind: "failed", error: "Confluence publish failed (HTTP 502)", status: 502 });
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect((await publish()).kind).toBe("failed");
  });

  test("the conflict notice says who changed the page and that publishing replaces it", () => {
    const markup = renderToStaticMarkup(
      <ConfluenceConflictNotice
        conflict={{
          pageId: "5",
          url: "https://wiki.acme.com/spaces/ABC/pages/5/F",
          version: 7,
          lastVersion: 6,
          by: "Jane Doe",
          when: "2026-10-21T15:04:05.000+0000",
        }}
      />,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("version 7 by Jane Doe on ");
    expect(markup).toContain("wrote version 6");
    expect(markup).toContain("Publishing will replace those changes");
    expect(markup).toContain('href="https://wiki.acme.com/spaces/ABC/pages/5/F"');
    // Without an author or a time, Confluence's answer is still a sentence.
    const bare = renderToStaticMarkup(
      <ConfluenceConflictNotice conflict={{ pageId: "5", url: "https://w/5", version: 7, lastVersion: 6 }} />,
    );
    expect(bare).toContain("version 7 (the last publish wrote version 6)");
  });

  test("a parent page is a page url on a wiki with a token, and what is missing is said", () => {
    expect(parentUrlProblem(PARENT, [WIKI])).toBeNull();
    expect(parentUrlProblem("", [WIKI])).toContain("Paste the url");
    expect(parentUrlProblem("https://wiki.acme.com/x/abc", [WIKI])).toContain("Not a Confluence page url");
    expect(parentUrlProblem("https://other.acme.com/spaces/ABC/pages/1/P", [WIKI])).toBe(
      "No token for https://other.acme.com — add one in Settings → Confluence.",
    );
  });
});

describe("the version of a feature's page", () => {
  let data: string;
  beforeEach(async () => {
    data = await mkdtemp(join(tmpdir(), "specdriven-publish-parts-"));
  });
  afterEach(() => rm(data, { recursive: true, force: true }));

  test("is recorded beside the file, never in it, and kept when the file is saved", async () => {
    const file = await createFeature(data, "Quote", "# Quote\n\n## Basic @v1 [proposed]\n\n- **Then** a quote is provided\n");
    const before = await readFeature(data, file);
    const page = { id: "100", version: 3, parentUrl: PARENT };
    expect((await saveConfluencePage(data, file, page)).parsed.confluencePage).toEqual(page);
    expect(await readFeature(data, file)).toBe(before);
    await saveFeature(data, file, before!.replace("is provided", "is emailed"));
    expect((await readFeatureView(data, file))!.parsed.confluencePage).toEqual(page);
    await expect(saveConfluencePage(data, "specs/none.feature.md", page)).rejects.toThrow("Feature file not found");
  });
});

describe("the pause between a plugin's calls", () => {
  test("is a number of seconds from 0 to 60", () => {
    expect([0, 0.25, MAX_PAUSE_SECONDS].map(isPauseSeconds)).toEqual([true, true, true]);
    expect([-1, 60.5, "3", null, Number.NaN].map(isPauseSeconds)).toEqual([false, false, false, false, false]);
  });

  test("what is typed is held to the range and the millisecond, and an unusable field keeps the pause", () => {
    expect(["0.12345", "90", "", "soon", "-1"].map((draft) => pauseSecondsFromDraft(draft, 1.5))).toEqual([0.123, 60, 1.5, 1.5, 1.5]);
  });

  test("a call waits what is left of it since the last one ended, and never longer than the pause", () => {
    expect(pauseBefore(undefined, 5_000, 1_500)).toBe(0);
    expect(pauseBefore(5_000, 5_000, 1_500)).toBe(1_500);
    expect(pauseBefore(5_000, 5_400, 1_500)).toBe(1_100);
    expect(pauseBefore(5_000, 9_000, 1_500)).toBe(0);
    // A clock set back does not stretch the wait.
    expect(pauseBefore(5_000, 1_000, 1_500)).toBe(1_500);
    expect(pauseBefore(5_000, 5_000, 0)).toBe(0);
  });
});

describe("what goes out and what came back", () => {
  test("the scope is every scenario or the published ones, and text is made safe for markup", () => {
    expect(["all", "published", "draft", undefined].map(isPublishScope)).toEqual([true, true, false, false]);
    expect(escapeXml(`<a href="x">Tom & 'Ann'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Ann&#39;&lt;/a&gt;");
  });

  test("an error page is read as text, and a long answer is cut to a readable length", () => {
    expect(bodyExcerpt("<html><style>p{}</style><body><p>System&nbsp;Error</p>\n<p>a &lt; b</p></body></html>", "text/html")).toBe(
      "System Error\na < b",
    );
    expect(bodyExcerpt("x".repeat(BODY_EXCERPT_CHARS + 10), "application/json")).toBe(
      `${"x".repeat(BODY_EXCERPT_CHARS)}… (10 more characters)`,
    );
  });

  test("a failed call's details show the request and the answer, or that there was none", () => {
    const call = { method: "POST", url: "https://wiki.acme.com/rest/api/content", time: "2026-10-23T10:15:00.000Z" };
    const answered = renderToStaticMarkup(
      <FailureDetailsBox service="Confluence" details={{ ...call, status: 500, statusText: "Internal Server Error", body: "System Error" }} />,
    );
    expect(answered).toContain("POST https://wiki.acme.com/rest/api/content");
    expect(answered).toContain("500 Internal Server Error");
    expect(answered).toContain("System Error</pre>");
    const silent = renderToStaticMarkup(<FailureDetailsBox service="Confluence" details={{ ...call, cause: "Unable to connect" }} />);
    expect(silent).toContain("No answer");
    expect(silent).toContain("Unable to connect");
    expect(silent).not.toContain("<pre");
  });
});

describe("a file a plugin's route answered", () => {
  const realDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  let happyWindow: Window;

  beforeAll(() => {
    happyWindow = new Window({ url: "http://localhost/" });
    Object.defineProperty(globalThis, "document", { value: happyWindow.document, configurable: true, writable: true });
    URL.createObjectURL = () => "blob:test/0";
    URL.revokeObjectURL = () => {};
  });
  afterAll(async () => {
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
    if (realDocument) Object.defineProperty(globalThis, "document", realDocument);
    else delete (globalThis as unknown as Record<string, unknown>).document;
    await happyWindow.happyDOM.close();
  });

  test("is named by the header, the UTF-8 form first", () => {
    expect(dispositionFileName(`attachment; filename="uber.html"; filename*=UTF-8''%C3%BCber.html`)).toBe("über.html");
    expect(dispositionFileName('attachment; filename="vat.html"')).toBe("vat.html");
    expect(dispositionFileName(`attachment; filename="vat.html"; filename*=UTF-8''%`)).toBe("vat.html");
    expect([dispositionFileName(null), dispositionFileName("inline")]).toEqual([null, null]);
  });

  test("is saved through a link clicked for the user, gone again afterwards", () => {
    const names: string[] = [];
    document.addEventListener("click", (event) => {
      event.preventDefault();
      names.push((event.target as HTMLAnchorElement).download);
    });
    saveBlob(new Blob(["<p>page</p>"], { type: "text/html" }), "vat.html");
    expect(names).toEqual(["vat.html"]);
    expect(document.querySelectorAll("a").length).toBe(0);
  });
});
