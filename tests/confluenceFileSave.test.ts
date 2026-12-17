// Automates the browser's side of specs/external-links/confluence-wiki
// .feature.md "Publish a feature to a file": the file the server answers is
// handed to the browser to save under its name, what it warns of reaches the
// dialog, a refusal is said in the server's words, and the target chosen
// last — Confluence or a file — is kept on this device.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  postConfluenceFile,
  storedPublishTarget,
  storePublishTarget,
  TARGETS,
} from "../src/plugins/builtin/confluence/ui/PublishDialog";
import { saveBlob } from "../src/frontend/saveFile";
import { PUBLISH_WARNING_HEADER } from "../src/plugins/builtin/confluence/server/pageFile";

const GLOBALS = ["document", "localStorage"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window;
const realFetch = globalThis.fetch;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;

/** What the browser was handed to save: each link's file name and bytes. */
let downloads: { name: string; blob: Blob }[];
let requests: { url: string; body: unknown }[];

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value: w[key], configurable: true, writable: true });
  }
  // A click on a download link saves its file; here it is recorded instead.
  const blobs = new Map<string, Blob>();
  URL.createObjectURL = (blob: Blob) => {
    const url = `blob:test/${blobs.size}`;
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = () => {};
  // Heard on this window's own document, and stopped there: nothing that
  // other tests' windows share is touched.
  document.addEventListener("click", (event) => {
    const link = event.target as unknown as { download?: string; href?: string };
    if (!link.download) return;
    event.preventDefault();
    downloads.push({ name: link.download, blob: blobs.get(link.href!)! });
  });
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  await happyWindow.happyDOM.close();
});

beforeEach(() => {
  downloads = [];
  requests = [];
  localStorage.clear();
});

/** The server answers every request with `answer`. */
function serverAnswers(answer: () => Response | Promise<Response>) {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init?.body ?? "null")) });
    return answer();
  }) as unknown as typeof fetch;
}

const fileAnswer = (name: string, body: string, warning?: string) =>
  new Response(body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      ...(warning ? { [PUBLISH_WARNING_HEADER]: encodeURIComponent(warning) } : {}),
    },
  });

test("the dialog opens on the target chosen last on this device, Confluence until a file was chosen", () => {
  expect(TARGETS.map((t) => t.value)).toEqual(["confluence", "file"]);
  expect(storedPublishTarget()).toBe("confluence");
  storePublishTarget("file");
  expect(storedPublishTarget()).toBe("file");
  // Back on Confluence nothing is kept: it is where a fresh device starts.
  storePublishTarget("confluence");
  expect(storedPublishTarget()).toBe("confluence");
  expect(localStorage.length).toBe(0);
});

test("the file the server answers is handed to the browser to save under its name", async () => {
  serverAnswers(() => fileAnswer("quote-policy.html", "<!doctype html><title>Quote Policy</title>"));
  const outcome = await postConfluenceFile("/api/features/specs%2Fquote-policy.feature.md/confluence/file", {
    scope: "published",
  });
  expect(outcome).toEqual({ kind: "saved", file: { name: "quote-policy.html" } });
  expect(requests).toEqual([
    { url: "/api/features/specs%2Fquote-policy.feature.md/confluence/file", body: { scope: "published" } },
  ]);
  expect(downloads.map((d) => d.name)).toEqual(["quote-policy.html"]);
  expect(downloads[0]!.blob.type).toStartWith("text/html");
  expect(await downloads[0]!.blob.text()).toBe("<!doctype html><title>Quote Policy</title>");
  // The link was only there for the click.
  expect(document.querySelectorAll("a").length).toBe(0);
});

test("a file is saved through a link clicked for the user, gone again afterwards", () => {
  saveBlob(new Blob(["<p>page</p>"], { type: "text/html" }), "vat.html");
  expect(downloads.map((d) => d.name)).toEqual(["vat.html"]);
  expect(document.querySelectorAll("a").length).toBe(0);
});

test("a folder's zip is saved as a zip, and an image left out is said beside it", async () => {
  serverAnswers(() =>
    fileAnswer("billing-confluence.zip", "PK", "Not stored in the data repo, so not shown: gone-ffffffff.png"),
  );
  const outcome = await postConfluenceFile("/api/folders/specs%2Fbilling/confluence/file", {
    scope: "all",
    files: ["specs/billing/invoices.feature.md"],
  });
  expect(outcome).toEqual({
    kind: "saved",
    file: { name: "billing-confluence.zip", warning: "Not stored in the data repo, so not shown: gone-ffffffff.png" },
  });
  expect(requests[0]!.body).toEqual({ scope: "all", files: ["specs/billing/invoices.feature.md"] });
  expect(downloads[0]!.name).toBe("billing-confluence.zip");
  expect(downloads[0]!.blob.type).toBe("application/zip");
});

test("a file the server refuses is said in its words, and nothing is saved", async () => {
  serverAnswers(() => Response.json({ error: "Confluence is off; switch it on in Settings → Confluence." }, { status: 403 }));
  expect(await postConfluenceFile("/api/features/f/confluence/file", { scope: "all" })).toEqual({
    kind: "failed",
    error: "Confluence is off; switch it on in Settings → Confluence.",
  });
  serverAnswers(() => new Response("oops", { status: 500 }));
  expect(await postConfluenceFile("/api/features/f/confluence/file", { scope: "all" })).toEqual({
    kind: "failed",
    error: "Could not write the file (HTTP 500)",
  });
  serverAnswers(() => {
    throw new TypeError("fetch failed");
  });
  expect(await postConfluenceFile("/api/features/f/confluence/file", { scope: "all" })).toEqual({
    kind: "failed",
    error: "Could not write the file — is the server running?",
  });
  expect(downloads).toEqual([]);
});
