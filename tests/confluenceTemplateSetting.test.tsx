// Automates the browser's side of specs/external-links/confluence-wiki
// .feature.md "The page's layout is a template, edited in Settings": the
// Settings row reads the open data folder's template from the server, saves
// what was typed, and says a refusal in the server's words.

import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfluenceTemplateSetting, fetchConfluenceTemplate, putConfluenceTemplate } from "../src/frontend/ConfluenceTemplate";
import { DEFAULT_CONFLUENCE_TEMPLATE } from "../src/server/confluenceTemplate";

const FILE = ".specdriven/confluence-page-template.xhtml";
const realFetch = globalThis.fetch;
let requests: { url: string; method: string; body: unknown }[] = [];

/** The server, answering every call with one status and body — or not answering at all. */
function server(status: number, body: unknown, down = false) {
  requests = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (down) throw new TypeError("fetch failed");
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the row reads the data folder's template, with what is wrong with it when something is", async () => {
  server(200, { file: FILE, template: DEFAULT_CONFLUENCE_TEMPLATE, isDefault: true });
  expect(await fetchConfluenceTemplate()).toEqual({ file: FILE, template: DEFAULT_CONFLUENCE_TEMPLATE, isDefault: true });
  expect(requests).toEqual([{ url: "/api/confluence/template", method: "GET", body: undefined }]);
  server(200, { file: FILE, template: "<h1>{{feature}}", isDefault: false, problem: "Line 1: <h1> is never closed" });
  expect(await fetchConfluenceTemplate()).toEqual({
    file: FILE,
    template: "<h1>{{feature}}",
    isDefault: false,
    problem: "Line 1: <h1> is never closed",
  });
});

test("there is no template to show with no data folder open, Confluence off, or no server", async () => {
  server(409, { error: "data repo not configured" });
  expect(await fetchConfluenceTemplate()).toBeNull();
  server(403, { error: "Confluence is off; switch it on in Settings → Confluence." });
  expect(await fetchConfluenceTemplate()).toBeNull();
  server(200, { unexpected: true });
  expect(await fetchConfluenceTemplate()).toBeNull();
  server(200, {}, true);
  expect(await fetchConfluenceTemplate()).toBeNull();
  // Until a template has arrived the row shows nothing.
  expect(renderToStaticMarkup(<ConfluenceTemplateSetting />)).toBe("");
});

test("saving sends what was typed and answers the template the folder now publishes with", async () => {
  const own = "<h1>{{feature}}</h1>";
  server(200, { file: FILE, template: own, isDefault: false });
  expect(await putConfluenceTemplate(`${own}\n`)).toEqual({ stored: { file: FILE, template: own, isDefault: false } });
  expect(requests).toEqual([{ url: "/api/confluence/template", method: "PUT", body: { template: `${own}\n` } }]);
});

test("a save the server refuses is said in its words, and one that never arrives says so", async () => {
  server(400, { error: "Line 1: <h1> is never closed" });
  expect(await putConfluenceTemplate("<h1>{{feature}}")).toEqual({ error: "Line 1: <h1> is never closed" });
  server(502, "Bad gateway");
  expect(await putConfluenceTemplate("<p>x</p>")).toEqual({ error: "Saving the template failed (HTTP 502)" });
  server(200, {}, true);
  expect(await putConfluenceTemplate("<p>x</p>")).toEqual({ error: "Could not save the template — is the server running?" });
});
