// Automates specs/external-links/confluence-wiki.feature.md through the
// Confluence plugin's routes (src/plugins/builtin/confluence): a token per wiki kept on this device after Confluence accepts it,
// a feature published as a page under a parent page — created, then updated
// — and linked back from the feature. Confluence is a loopback stub that
// keeps its pages in memory, answers as Server / Data Center 7.19 does, and
// records what it was sent.

import { test, expect, beforeEach, afterEach, describe } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi, reloader } from "../src/server/api";
import { createFeature, readFeature, readFeatureView, saveConfluencePage, saveFeature } from "../src/server/features";
import { readState, writeState } from "../src/server/state";
import { queryLogs } from "../src/server/logs";
import { unzip } from "../src/plugins/host/zip";
import {
  forgetCallPauses,
  forgetResolvedParent,
  getPage,
  PARENT_MEMORY_MS,
  publishFeaturePage,
  resolveParentOnce,
  withCallPause,
  type PaceClock,
} from "../src/plugins/builtin/confluence/server/confluence";
import { BODY_EXCERPT_CHARS, bodyExcerpt } from "../src/server/httpFailure";
import { isPauseSeconds, MAX_PAUSE_SECONDS, pauseBefore } from "../src/server/callPause";
import { DEFAULT_PAUSE_SECONDS, PAUSE_KEY } from "../src/plugins/builtin/confluence/server/pause";
import { importReaders, syncPlugins } from "../src/plugins/host/loader";
import { CONFLUENCE_OFF } from "../src/server/jiraWikiImport";
import { DEFAULT_CONFLUENCE_TEMPLATE } from "../src/plugins/builtin/confluence/server/template";
import { setProjectionOptions, projectionOptions } from "../src/server/automerge/project";
import {
  confluenceToken,
  createConfluenceFileBackend,
  setConfluenceTokenBackend,
} from "../src/plugins/builtin/confluence/server/tokens";

const GOOD = "pat-good";
const ANON = "pat-anonymous";
const FILE = "specs/quote-policy.feature.md";

const SAMPLE = `# Quote Policy

Quotes for potential customers.

## Basic Quote @v1 [proposed]

- **Given** a potential customer has an account
- **Then** a quote is provided

## Declined Quote @v2 [published]

- **Given** the customer has no account
`;

interface StubPage {
  id: string;
  title: string;
  spaceKey: string;
  version: number;
  /** The current version's author, time and message, as Confluence keeps them. */
  by?: string;
  when?: string;
  message?: string;
  ancestors: string[];
  body: string;
}

let server: ReturnType<typeof Bun.serve>;
let wiki: string;
let pages: Map<string, StubPage>;
/** Attachments by page id: each file's bytes and content type under its name. */
let attachments: Map<string, Map<string, { bytes: Uint8Array; type: string }>>;
let nextId: number;
/** The next PUT finds the page a version on — someone saved it in between. */
let bumpOnPut = false;
/** Creating a page is refused with a 400 saying this. */
let refuseCreate: string | undefined;
let seen: { method: string; path: string; auth: string | null; body: unknown; at: number }[];

/**
 * A page as Confluence answers it. A lookup (`expand` given) gets only the
 * parts its `expand` names, the rest left collapsed; an answer to a create
 * or an update carries them all.
 */
function rawPage(p: StubPage, expand?: string | null) {
  const wants = (part: string) => expand === undefined || (expand ?? "").split(",").includes(part);
  return {
    id: p.id,
    type: "page",
    title: p.title,
    ...(wants("space") ? { space: { key: p.spaceKey } } : {}),
    ...(wants("version")
      ? {
          version: {
            number: p.version,
            ...(p.by ? { by: { type: "known", username: p.by.toLowerCase(), displayName: p.by } } : {}),
            ...(p.when ? { when: p.when } : {}),
            ...(p.message !== undefined ? { message: p.message } : {}),
          },
        }
      : {}),
    ...(expand && wants("body.export_view") ? { body: { export_view: { value: p.body } } } : {}),
    ...(wants("ancestors") ? { ancestors: p.ancestors.map((id) => ({ id })) } : {}),
    _links: { base: wiki, webui: `/spaces/${p.spaceKey}/pages/${p.id}/${encodeURIComponent(p.title)}` },
  };
}

const problem = (status: number, message: string) => Response.json({ statusCode: status, message }, { status });

function ancestorsOf(parentId: string): string[] {
  const parent = pages.get(parentId);
  return parent ? [...parent.ancestors, parent.id] : [parentId];
}

function stubConfluence(): string {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization");
      const multipart = req.headers.get("content-type")?.startsWith("multipart/form-data") ?? false;
      const body = req.method === "GET" || multipart ? undefined : await req.json().catch(() => undefined);
      seen.push({ method: req.method, path: url.pathname + url.search, auth, body, at: performance.now() });
      const att = url.pathname.match(/^\/rest\/api\/content\/(\d+)\/child\/attachment$/);
      if (att && auth === `Bearer ${GOOD}`) {
        if (!pages.has(att[1]!)) return problem(404, "No content found");
        const held = attachments.get(att[1]!) ?? new Map();
        attachments.set(att[1]!, held);
        if (req.method === "GET") {
          const results = [...held.keys()].map((title, i) => ({ id: `att${i}`, type: "attachment", title }));
          return Response.json({ results, size: results.length, _links: {} });
        }
        if (req.method === "POST") {
          // Confluence refuses an upload without this header (XSRF check).
          if (req.headers.get("x-atlassian-token") !== "nocheck") return problem(403, "XSRF check failed");
          if (!multipart) return problem(400, "No file");
          const form = await req.formData();
          const files = form.getAll("file").filter((f): f is File => f instanceof File);
          const flags = form.getAll("minorEdit").length;
          if (flags !== 0 && flags !== files.length) {
            return problem(400, "Must have the same number of attachment files and minorEdits flag, or not have any minorEdits flags at all");
          }
          // Confluence refuses a new attachment under a name the page already has.
          if (files.some((f) => held.has(f.name))) {
            return problem(400, "Cannot add a new attachment with same file name as an existing attachment");
          }
          for (const file of files) {
            held.set(file.name, { bytes: new Uint8Array(await file.arrayBuffer()), type: file.type });
          }
          return Response.json({ results: [...held.keys()].map((title) => ({ title })) });
        }
      }
      if (url.pathname === "/rest/api/user/current") {
        if (auth === `Bearer ${ANON}`) return Response.json({ type: "anonymous", username: "anonymous" });
        if (auth !== `Bearer ${GOOD}`) return problem(401, "Unauthorized");
        return Response.json({ type: "known", username: "dvydra", displayName: "David V" });
      }
      if (auth !== `Bearer ${GOOD}`) return problem(401, "Unauthorized");
      if (url.pathname === "/rest/api/content" && req.method === "GET") {
        const key = url.searchParams.get("spaceKey");
        const title = url.searchParams.get("title");
        const expand = url.searchParams.get("expand");
        const results = [...pages.values()]
          .filter((p) => p.spaceKey === key && p.title === title)
          .map((p) => rawPage(p, expand));
        return Response.json({ results, size: results.length });
      }
      if (url.pathname === "/rest/api/content" && req.method === "POST") {
        const b = body as { title: string; space: { key: string }; ancestors: { id: string }[]; body: { storage: { value: string } } };
        if (refuseCreate) return problem(400, refuseCreate);
        // Confluence refuses a page under a parent it does not have.
        if (!pages.has(b.ancestors[0]!.id)) return problem(400, "The parent ID specified does not exist");
        if ([...pages.values()].some((p) => p.spaceKey === b.space.key && p.title === b.title)) {
          return problem(400, "A page with this title already exists");
        }
        const page: StubPage = {
          id: String(nextId++),
          title: b.title,
          spaceKey: b.space.key,
          version: 1,
          ancestors: ancestorsOf(b.ancestors[0]!.id),
          body: b.body.storage.value,
        };
        pages.set(page.id, page);
        return Response.json(rawPage(page));
      }
      const m = url.pathname.match(/^\/rest\/api\/content\/(\d+)$/);
      if (m) {
        const page = pages.get(m[1]!);
        if (!page) return problem(404, "No content found");
        if (req.method === "GET") return Response.json(rawPage(page, url.searchParams.get("expand")));
        if (req.method === "PUT") {
          const b = body as {
            title: string;
            version: { number: number; message?: string };
            ancestors: { id: string }[];
            body: { storage: { value: string } };
          };
          if (bumpOnPut) {
            bumpOnPut = false;
            page.version += 1;
          }
          if (b.version.number !== page.version + 1) return problem(409, "Version must be incremented");
          Object.assign(page, {
            title: b.title,
            version: b.version.number,
            by: "David V",
            when: new Date().toISOString(),
            message: b.version.message ?? "",
            ancestors: ancestorsOf(b.ancestors[0]!.id),
            body: b.body.storage.value,
          });
          return Response.json(rawPage(page));
        }
      }
      return problem(404, "Not found");
    },
  });
  return `http://127.0.0.1:${server.port}`;
}

let root: string;
let home: string;
let data: string;
const defaults = projectionOptions();
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;
const realHosted = process.env.SPECDRIVEN_HOSTED;
const realDemo = process.env.DEMO_MODE;

/** Confluence on or off, the way the settings file's old switch — and so the plugin's — says. */
const confluenceOn = (on: boolean) => syncPlugins({ confluenceEnabled: on });
/** A settings file with Confluence on, and the pause the plugin keeps. */
const settingsOn = (pause?: unknown) => ({
  dataRepo: data,
  confluenceEnabled: true,
  ...(pause === undefined ? {} : { pluginSettings: { confluence: { [PAUSE_KEY]: pause } } }),
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-confluence-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-confluence-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  delete process.env.DEMO_MODE;
  delete process.env.SPECDRIVEN_HOSTED;
  setConfluenceTokenBackend(createConfluenceFileBackend(join(home, "confluence-tokens.json")));
  data = join(root, "data");
  await createFeature(data, "Quote Policy");
  await saveFeature(data, FILE, SAMPLE);
  // Confluence's routes and reader are its plugin's, mounted while its
  // switch is on: the server mounts it from the settings at startup; a state
  // written behind its back is followed by hand here. The off case is its
  // own test. No pause between the wiki's calls, or every publish here would
  // wait out the 1.5 second default; the pause has its own tests.
  await writeState(settingsOn(0), root);
  await confluenceOn(true);
  forgetResolvedParent();
  forgetCallPauses();
  pages = new Map();
  attachments = new Map();
  nextId = 100;
  bumpOnPut = false;
  refuseCreate = undefined;
  seen = [];
  wiki = stubConfluence();
  pages.set("1", { id: "1", title: "Specs", spaceKey: "ABC", version: 1, ancestors: [], body: "" });
  pages.set("2", { id: "2", title: "Archive", spaceKey: "ABC", version: 1, ancestors: [], body: "" });
});

afterEach(async () => {
  reloader.stop();
  server.stop(true);
  await confluenceOn(false);
  setProjectionOptions(defaults);
  setConfluenceTokenBackend(createConfluenceFileBackend());
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  for (const [name, value] of [
    ["SPECDRIVEN_ROOT", realRoot],
    ["SPECDRIVEN_HOME", realHome],
    ["SPECDRIVEN_HOSTED", realHosted],
    ["DEMO_MODE", realDemo],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** A request the API answers, or null for one it has no route for — which the server answers 404. */
const request = (method: string, path: string, body?: unknown) =>
  handleApi(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const call = async (method: string, path: string, body?: unknown) => {
  const res = (await request(method, path, body)) ?? Response.json({ error: "Not found" }, { status: 404 });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const saveToken = (token = GOOD, base = wiki) => call("POST", "/api/confluence/tokens", { base, token });
const publish = (parentUrl: string, scope: string = "all", force?: boolean) =>
  call("POST", `/api/features/${encodeURIComponent(FILE)}/confluence`, {
    parentUrl,
    scope,
    ...(force === undefined ? {} : { force }),
  });
const parentUrl = () => `${wiki}/spaces/ABC/pages/1/Specs`;
/** The feature's Confluence record — page, version and parent — from its document. */
const recorded = async (file = FILE) => (await readFeatureView(data, file))!.parsed.confluencePage;
/** The page's version as the app last published it, from the feature's document. */
const recordedVersion = async () => {
  const page = await recorded();
  return page && { id: page.id, version: page.version };
};
/** Someone edits the page in Confluence itself: a new version by them, with no message. */
const EDITED_AT = "2026-10-21T15:04:05.000+0000";
function editedInConfluence(id: string, by = "Jane Doe") {
  const page = pages.get(id)!;
  Object.assign(page, { version: page.version + 1, by, when: EDITED_AT, message: "", body: `${page.body}<p>edited</p>` });
}

describe("Confluence tokens", () => {
  test("a token Confluence accepts is kept, owner-only, and listed without the token", async () => {
    const saved = await saveToken(GOOD, `${wiki}/spaces/ABC/pages/1/Specs`);
    expect(saved).toEqual({ status: 200, body: { base: wiki, user: "David V" } });
    expect(seen.at(-1)).toMatchObject({ path: "/rest/api/user/current", auth: `Bearer ${GOOD}` });
    const listed = await call("GET", "/api/confluence/tokens");
    expect(listed.body).toEqual({ tokens: [{ base: wiki, user: "David V" }] });
    expect(JSON.stringify(listed.body)).not.toContain(GOOD);
    expect((await stat(join(home, "confluence-tokens.json"))).mode & 0o777).toBe(0o600);
  });

  test("a token Confluence refuses, or answers as anonymous, is not kept", async () => {
    const bad = await saveToken("pat-wrong");
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("did not accept this token");
    const anon = await saveToken(ANON);
    expect(anon.status).toBe(400);
    expect(anon.body.error).toContain("did not accept this token");
    expect(await confluenceToken(wiki)).toBeNull();
  });

  test("a blank token or a url that is no wiki is refused before Confluence is asked", async () => {
    expect((await saveToken("  ")).status).toBe(400);
    expect((await saveToken(GOOD, "wiki.acme.com")).status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  test("a saved token replaces the wiki's last one, and can be removed", async () => {
    await saveToken();
    await saveToken(GOOD, `${wiki}/`);
    expect((await call("GET", "/api/confluence/tokens")).body.tokens).toHaveLength(1);
    const removed = await call("DELETE", "/api/confluence/tokens", { base: wiki });
    expect(removed.body).toEqual({ tokens: [] });
    expect(await confluenceToken(wiki)).toBeNull();
  });
});

describe("publishing a feature", () => {
  test("creates the page under the parent, links it from the feature and remembers the parent", async () => {
    await saveToken();
    const res = await publish(parentUrl());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: "100", created: true, title: "Quote Policy", parentUrl: parentUrl() });
    const pageUrl = `${wiki}/spaces/ABC/pages/100/Quote%20Policy`;
    expect(res.body.url).toBe(pageUrl);

    const post = seen.find((r) => r.method === "POST")!;
    expect(post.auth).toBe(`Bearer ${GOOD}`);
    expect(post.body).toMatchObject({
      type: "page",
      title: "Quote Policy",
      space: { key: "ABC" },
      ancestors: [{ id: "1" }],
      body: { storage: { representation: "storage" } },
    });
    const xhtml = pages.get("100")!.body;
    expect(xhtml).toContain("</ac:link> · Basic Quote</h2>");
    expect(xhtml).toContain("</ac:link> · Declined Quote</h2>");

    const line = `[Confluence:100](${pageUrl})`;
    expect(await readFeature(data, FILE)).toContain(`# Quote Policy\n\n${line}\n\nQuotes for potential customers.`);
    expect((res.body.parsed as { confluence: unknown }).confluence).toEqual({ program: "Confluence", ticket: "100", url: pageUrl });
    // The parent is remembered in the feature's document only.
    expect((await recorded())?.parentUrl).toBe(parentUrl());
    expect(await readFeature(data, FILE)).not.toContain("/pages/1/");
    expect(await readState(root)).not.toHaveProperty("confluenceParentUrl");
    const state = await call("GET", "/api/state");
    expect(state.body).not.toHaveProperty("confluenceParentUrl");
  });

  test("each feature remembers the parent it was last published under", async () => {
    await saveToken();
    const other = "specs/claims.feature.md";
    await createFeature(data, "Claims", "# Claims\n\n## File a Claim @v1 [proposed]\n\n- **Given** a policy\n");
    const otherParent = `${wiki}/pages/viewpage.action?pageId=2`;
    await publish(parentUrl());
    const res = await call("POST", `/api/features/${encodeURIComponent(other)}/confluence`, {
      parentUrl: otherParent,
      scope: "all",
    });
    expect(res.status).toBe(200);
    expect((res.body.parsed as { confluencePage?: { parentUrl?: string } }).confluencePage?.parentUrl).toBe(otherParent);
    expect((await recorded())?.parentUrl).toBe(parentUrl());
    expect((await recorded(other))?.parentUrl).toBe(otherParent);
    // Publishing under a new parent replaces the one remembered.
    await publish(otherParent);
    expect((await recorded())?.parentUrl).toBe(otherParent);
    // Saving the file leaves the record alone.
    await saveFeature(data, FILE, (await readFeature(data, FILE))!.replace("is provided", "is emailed"));
    expect((await recorded())?.parentUrl).toBe(otherParent);
  });

  test("publishing again updates the page it links, as a new version", async () => {
    await saveToken();
    await publish(parentUrl());
    await saveFeature(data, FILE, (await readFeature(data, FILE))!.replace("is provided", "is emailed"));
    seen = [];
    const again = await publish(parentUrl());
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: "100", created: false });
    const put = seen.find((r) => r.method === "PUT")!;
    expect(put.path).toBe("/rest/api/content/100");
    expect(put.body).toMatchObject({ version: { number: 2 }, ancestors: [{ id: "1" }] });
    expect(seen.some((r) => r.method === "POST")).toBe(false);
    expect(pages.get("100")!.body).toContain("is emailed");
    expect(pages.size).toBe(3);
  });

  test("the linked page moves under a new parent", async () => {
    await saveToken();
    await publish(parentUrl());
    const moved = await publish(`${wiki}/pages/viewpage.action?pageId=2`);
    expect(moved.body).toMatchObject({ id: "100", created: false });
    expect(pages.get("100")!.ancestors).toEqual(["2"]);
  });

  test("a linked page that was deleted is found again by its title, or created anew", async () => {
    await saveToken();
    await publish(parentUrl());
    pages.delete("100");
    const res = await publish(parentUrl());
    expect(res.body).toMatchObject({ id: "101", created: true });
    expect(await readFeature(data, FILE)).toContain("[Confluence:101]");
  });

  test("a page of the same title under the parent is updated rather than duplicated", async () => {
    await saveToken();
    pages.set("50", { id: "50", title: "Quote Policy", spaceKey: "ABC", version: 4, ancestors: ["1"], body: "old" });
    const res = await publish(parentUrl());
    expect(res.body).toMatchObject({ id: "50", created: false });
    expect(pages.get("50")!.version).toBe(5);
  });

  test("a page of the same title elsewhere in the space is not taken over", async () => {
    await saveToken();
    pages.set("50", { id: "50", title: "Quote Policy", spaceKey: "ABC", version: 1, ancestors: ["2"], body: "theirs" });
    const res = await publish(parentUrl());
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("already exists elsewhere in space ABC");
    expect(pages.get("50")!.body).toBe("theirs");
    expect(await readFeature(data, FILE)).not.toContain("[Confluence:");
  });

  test("a /display/ parent url is found by its title", async () => {
    await saveToken();
    const res = await publish(`${wiki}/display/ABC/Specs`);
    expect(res.status).toBe(200);
    expect(pages.get(String(res.body.id))!.ancestors).toEqual(["1"]);
    expect(seen.some((r) => r.path.startsWith("/rest/api/content?spaceKey=ABC&title=Specs"))).toBe(true);
  });

  test("a first publish creates the page without looking its title up first", async () => {
    await saveToken();
    seen = [];
    expect((await publish(parentUrl())).body).toMatchObject({ id: "100", created: true });
    // The parent for its space, then the create: no title lookup.
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /rest/api/content/1?expand=space",
      "POST /rest/api/content",
    ]);
  });

  test("a title already taken is looked up only once Confluence refuses the create", async () => {
    await saveToken();
    pages.set("50", { id: "50", title: "Quote Policy", spaceKey: "ABC", version: 4, ancestors: ["1"], body: "old" });
    seen = [];
    expect((await publish(parentUrl())).body).toMatchObject({ id: "50", created: false });
    // One page at most, with its version and what is above it — the space is the parent's.
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /rest/api/content/1?expand=space",
      "POST /rest/api/content",
      "GET /rest/api/content?spaceKey=ABC&title=Quote%20Policy&type=page&status=current&limit=1&expand=version,ancestors",
      "PUT /rest/api/content/50",
    ]);
    // The refused create was expected and answered, so the log has none of it.
    const { entries } = await queryLogs({ components: ["confluence"], q: `${wiki}/rest/api/content` });
    expect(entries.filter((e) => e.attributes["http.request.method"] === "POST")).toEqual([]);
  });

  test("a create Confluence refuses for another reason fails as it did, and is logged", async () => {
    await saveToken();
    // A parent in a space where the stub holds no page of that title, and a
    // create the wiki refuses with a 400 of its own.
    refuseCreate = "Space does not exist";
    const res = await publish(parentUrl());
    expect(res.status).toBe(502);
    expect(res.body.error).toBe("Confluence answered HTTP 400: Space does not exist");
    const { entries } = await queryLogs({ components: ["confluence"], q: `${wiki}/rest/api/content` });
    expect(entries.some((e) => e.message === "Confluence answered HTTP 400: Space does not exist")).toBe(true);
  });

  test("publishing again reads the linked page by its id, without what is above it", async () => {
    await saveToken();
    await publish(parentUrl());
    seen = [];
    expect((await publish(parentUrl())).body).toMatchObject({ id: "100", created: false });
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /rest/api/content/100?expand=space,version",
      "PUT /rest/api/content/100",
    ]);
  });

  test("the parent page is looked up once for a run of publishes under it", async () => {
    await saveToken();
    await createFeature(data, "Claims");
    const other = "specs/claims.feature.md";
    const publishFile = (file: string) =>
      call("POST", `/api/features/${encodeURIComponent(file)}/confluence`, { parentUrl: `${wiki}/display/ABC/Specs`, scope: "all" });
    expect((await publishFile(FILE)).status).toBe(200);
    expect((await publishFile(other)).status).toBe(200);
    expect((await publishFile(FILE)).status).toBe(200);
    const parentLookups = seen.filter((r) => r.method === "GET" && r.path.includes("title=Specs"));
    expect(parentLookups.map((r) => r.path)).toEqual([
      "/rest/api/content?spaceKey=ABC&title=Specs&type=page&status=current&limit=1&expand=space",
    ]);
  });

  test("a remembered parent is looked up again after five minutes, or once a publish under it is refused", async () => {
    await saveToken();
    const ref = { base: wiki, pageId: "1" };
    const lookups = () => seen.filter((r) => r.path === "/rest/api/content/1?expand=space").length;
    const t0 = 1_000_000;
    expect(await resolveParentOnce(wiki, GOOD, ref, t0)).toEqual({ id: "1", spaceKey: "ABC" });
    await resolveParentOnce(wiki, GOOD, ref, t0 + PARENT_MEMORY_MS - 1);
    expect(lookups()).toBe(1);
    await resolveParentOnce(wiki, GOOD, ref, t0 + PARENT_MEMORY_MS);
    expect(lookups()).toBe(2);

    // The parent is deleted in Confluence: the create under it is refused,
    // and the next publish asks for the parent again rather than trusting
    // what it remembered.
    forgetResolvedParent();
    seen = [];
    expect((await publish(parentUrl())).status).toBe(200);
    pages.delete("1");
    await createFeature(data, "Claims");
    const claims = () =>
      call("POST", `/api/features/${encodeURIComponent("specs/claims.feature.md")}/confluence`, { parentUrl: parentUrl(), scope: "all" });
    expect((await claims()).status).toBeGreaterThanOrEqual(400);
    expect(lookups()).toBe(1);
    const again = await claims();
    expect(again.status).toBe(404);
    expect(again.body.error).toContain("no page 1");
    expect(lookups()).toBe(2);
  });

  test("published only leaves the proposed scenarios out of the page", async () => {
    await saveToken();
    await publish(parentUrl(), "published");
    const xhtml = pages.get("100")!.body;
    expect(xhtml).toContain("Declined Quote");
    expect(xhtml).not.toContain("Basic Quote");
  });

  test("with the Positive and negative scenarios setting on the page is split by polarity", async () => {
    await saveToken();
    await saveFeature(data, FILE, SAMPLE.replace("## Basic Quote @v1 [proposed]\n", "## Basic Quote @v1 [proposed]\n\n[negative]\n"));
    await publish(parentUrl());
    expect(pages.get("100")!.body).not.toContain("Negative");
    await writeState({ ...(await readState(root)), scenarioPolarity: true }, root);
    await publish(parentUrl());
    const xhtml = pages.get("100")!.body;
    expect(xhtml.indexOf(">Positive<")).toBeLessThan(xhtml.indexOf("Declined Quote"));
    expect(xhtml.indexOf("Declined Quote")).toBeLessThan(xhtml.indexOf(">Negative<"));
    expect(xhtml.indexOf(">Negative<")).toBeLessThan(xhtml.indexOf("Basic Quote"));
    expect(xhtml).toContain('<h1><span style="color: rgb(222,53,11);">Negative</span></h1>');
    expect(xhtml).not.toContain('ac:name="status"');
    // The parent is still remembered on the way.
    expect((await recorded())?.parentUrl).toBe(parentUrl());
  });

  test("with Publish external links off the file has no line, but the feature keeps the link", async () => {
    setProjectionOptions({ publishExternalLinks: false });
    await saveToken();
    await publish(parentUrl());
    expect(await readFeature(data, FILE)).not.toContain("[Confluence:");
    expect((await readFeatureView(data, FILE))!.parsed.confluence?.ticket).toBe("100");
  });

  test("what cannot be published says why", async () => {
    expect((await publish(parentUrl())).body.error).toContain("No Confluence token for");
    await saveToken();
    expect((await publish("https://wiki.acme.com/x/abc")).status).toBe(400);
    expect((await publish(parentUrl(), "some")).status).toBe(400);
    const missing = await publish(`${wiki}/spaces/ABC/pages/999/Gone`);
    expect(missing.status).toBe(404);
    expect(missing.body.error).toContain("no page 999");
    const unknown = await call("POST", `/api/features/${encodeURIComponent("specs/nope.feature.md")}/confluence`, {
      parentUrl: parentUrl(),
      scope: "all",
    });
    expect(unknown.status).toBe(404);
  });

  test("a token Confluence no longer accepts is reported as such", async () => {
    await saveToken();
    server.stop(true);
    const port = new URL(wiki).port;
    server = Bun.serve({ port: Number(port), fetch: () => problem(401, "Unauthorized") });
    const res = await publish(parentUrl());
    expect(res.status).toBe(401);
    expect(res.body.error).toContain("save a new one in Settings");
  });

  test("a folder lists its features, its subfolders' too, with the page each links and its last parent", async () => {
    await saveToken();
    await createFeature(data, "billing/Invoices", "# Invoices\n\n## Send an Invoice @v1 [proposed]\n\n- **Given** an order\n");
    await createFeature(data, "billing/tax/VAT", "# VAT\n\n## Charge VAT @v1 [proposed]\n\n- **Given** a buyer in the EU\n");
    await createFeature(data, "billing-old/Refunds", "# Refunds\n");
    const invoices = "specs/billing/invoices.feature.md";
    const published = await call("POST", `/api/features/${encodeURIComponent(invoices)}/confluence`, {
      parentUrl: parentUrl(),
      scope: "all",
    });
    expect(published.status).toBe(200);
    const res = await call("GET", `/api/folders/${encodeURIComponent("specs/billing")}/confluence`);
    expect(res.status).toBe(200);
    expect(res.body.features).toEqual([
      { file: invoices, name: "Invoices", linkedUrl: published.body.url, parentUrl: parentUrl() },
      { file: "specs/billing/tax/vat.feature.md", name: "VAT" },
    ]);
    // A folder with no features lists none; a folder whose name merely
    // starts the same is another folder.
    expect((await call("GET", `/api/folders/${encodeURIComponent("specs/nothing")}/confluence`)).body).toEqual({
      features: [],
    });
  });

  test("the hosted app refuses Confluence altogether", async () => {
    process.env.SPECDRIVEN_HOSTED = "1";
    expect((await call("GET", "/api/confluence/tokens")).status).toBe(403);
    expect((await saveToken()).status).toBe(403);
    expect((await publish(parentUrl())).status).toBe(403);
    expect((await call("GET", `/api/folders/${encodeURIComponent("specs")}/confluence`)).status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  /** The name storeImage gives these bytes: the stem and the first 8 hex digits of their SHA-256. */
  const stored = (stem: string, bytes: Uint8Array) => `${stem}-${createHash("sha256").update(bytes).digest("hex").slice(0, 8)}.png`;
  const uploads = () => seen.filter((r) => r.method === "POST" && r.path.endsWith("/child/attachment")).length;

  test("the images a page shows are uploaded as its attachments, once", async () => {
    await saveToken();
    const flow = stored("flow", PNG);
    await mkdir(join(data, ".images"), { recursive: true });
    await writeFile(join(data, ".images", flow), PNG);
    const images = `![the flow](/api/images/${flow})\n\n![gone](/api/images/gone-ffffffff.png)\n\n`;
    await saveFeature(data, FILE, SAMPLE.replace("## Basic", `${images}## Basic`));
    const res = await publish(parentUrl());
    expect(res.status).toBe(200);
    const xhtml = pages.get("100")!.body;
    expect(xhtml).toContain(`<ac:image ac:alt="the flow"><ri:attachment ri:filename="${flow}" /></ac:image>`);
    expect(xhtml).not.toContain("/api/images/");
    expect(attachments.get("100")!.get(flow)).toEqual({ bytes: PNG, type: "image/png" });
    // One the data repo does not hold cannot go up; the page is published anyway.
    expect(attachments.get("100")!.has("gone-ffffffff.png")).toBe(false);
    expect(res.body.warning).toContain("gone-ffffffff.png");
    expect(uploads()).toBe(1);
    // Published again, the attachment is already there — nothing is sent twice.
    await publish(parentUrl());
    expect(uploads()).toBe(1);
    expect(pages.get("100")!.version).toBe(2);
  });

  test("several images go up in one upload", async () => {
    await saveToken();
    const other = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]);
    const [flow, map] = [stored("flow", PNG), stored("map", other)];
    await mkdir(join(data, ".images"), { recursive: true });
    await writeFile(join(data, ".images", flow), PNG);
    await writeFile(join(data, ".images", map), other);
    const images = `![flow](/api/images/${flow})\n\n![map](/api/images/${map})\n\n`;
    await saveFeature(data, FILE, SAMPLE.replace("## Basic", `${images}## Basic`));
    const res = await publish(parentUrl());
    expect(res.status).toBe(200);
    expect(res.body.warning).toBeUndefined();
    expect(uploads()).toBe(1);
    expect([...attachments.get("100")!.keys()].sort()).toEqual([flow, map].sort());
  });

  test("an image edited in place since it was stored is attached again under the name its bytes earn", async () => {
    await saveToken();
    const flow = stored("flow", PNG);
    await mkdir(join(data, ".images"), { recursive: true });
    await writeFile(join(data, ".images", flow), PNG);
    await saveFeature(data, FILE, SAMPLE.replace("## Basic", `![the flow](/api/images/${flow})\n\n## Basic`));
    expect((await publish(parentUrl())).status).toBe(200);
    expect(uploads()).toBe(1);
    // A touch-up saved over the file keeps its name in the repo, so the name
    // no longer says what the page's attachment holds: the page now refers
    // to the file by the name of its current bytes, uploaded alongside.
    const touched = new Uint8Array([...PNG, 9]);
    await writeFile(join(data, ".images", flow), touched);
    const res = await publish(parentUrl());
    expect(res.status).toBe(200);
    expect(res.body.warning).toBeUndefined();
    const renamed = stored("flow", touched);
    expect(renamed).not.toBe(flow);
    const xhtml = pages.get("100")!.body;
    expect(xhtml).toContain(`<ri:attachment ri:filename="${renamed}" />`);
    expect(xhtml).not.toContain(`"${flow}"`);
    expect(attachments.get("100")!.get(renamed)).toEqual({ bytes: touched, type: "image/png" });
    expect(attachments.get("100")!.get(flow)).toEqual({ bytes: PNG, type: "image/png" });
    expect(uploads()).toBe(2);
    // Unchanged since, it is not sent again.
    await publish(parentUrl());
    expect(uploads()).toBe(2);
  });

  test("a page whose images cannot be attached is still published, with a warning", async () => {
    await saveToken();
    await mkdir(join(data, ".images"), { recursive: true });
    const flow = stored("flow", PNG);
    await writeFile(join(data, ".images", flow), PNG);
    await saveFeature(data, FILE, SAMPLE.replace("## Basic", `![flow](/api/images/${flow})\n\n## Basic`));
    const inner = server;
    server = Bun.serve({
      port: 0,
      fetch: (req) => (req.url.includes("/child/attachment") ? problem(500, "disk full") : inner.fetch(req)),
    });
    const base = `http://127.0.0.1:${server.port}`;
    await saveToken(GOOD, `${base}/spaces/ABC/pages/1/Specs`);
    const res = await publish(`${base}/spaces/ABC/pages/1/Specs`);
    inner.stop(true);
    expect(res.status).toBe(200);
    expect(pages.get("100")!.body).toContain("ri:attachment");
    expect(res.body.warning).toContain("images were not attached");
    expect(res.body.warning).toContain("disk full");
  });
});

// "Confluence is on while the plugin is on": its routes and its reader of
// wiki pages come and go with it, and the switch Settings → Confluence had
// is the plugin's.
describe("Confluence is on while the plugin is on", () => {
  const ROUTES = [
    ["GET", "/api/confluence/tokens"],
    ["POST", "/api/confluence/tokens"],
    ["DELETE", "/api/confluence/tokens"],
    ["GET", "/api/confluence/pause"],
    ["PUT", "/api/confluence/pause"],
    ["GET", "/api/confluence/template"],
    ["PUT", "/api/confluence/template"],
    ["POST", `/api/features/${encodeURIComponent(FILE)}/confluence`],
    ["POST", `/api/features/${encodeURIComponent(FILE)}/confluence/file`],
    ["GET", "/api/folders/specs/confluence"],
    ["POST", "/api/folders/specs/confluence/file"],
  ] as const;
  const answer = (method: string, path: string) => request(method, path, method === "GET" ? undefined : {});

  test("its routes and its reader are there while it is on, and gone while it is off", async () => {
    for (const [method, path] of ROUTES) expect(await answer(method, path)).not.toBeNull();
    expect(importReaders.kinds()).toContain("wiki");
    await saveToken();
    await confluenceOn(false);
    for (const [method, path] of ROUTES) expect(await answer(method, path)).toBeNull();
    expect(importReaders.get("wiki")).toBeNull();
    expect((await publish(parentUrl())).status).toBe(404);
    expect(seen.some((r) => r.method === "POST" && r.path === "/rest/api/content")).toBe(false);
    const refused = await call("POST", "/api/import/propose", { sources: [parentUrl()] });
    expect(refused).toEqual({ status: 403, body: { error: CONFLUENCE_OFF } });
    expect(CONFLUENCE_OFF).toBe("Confluence is off; turn on the Confluence plugin in Settings → Plugins.");
  });

  test("the tokens a wiki has are kept while it is off", async () => {
    await saveToken();
    await confluenceOn(false);
    expect((await confluenceToken(wiki))?.token).toBe(GOOD);
    await confluenceOn(true);
    expect((await call("GET", "/api/confluence/tokens")).body).toEqual({ tokens: [{ base: wiki, user: "David V" }] });
  });

  test("the switch Settings → Confluence had is the plugin's, on or off, and never a key in the settings file", async () => {
    // A fresh device: no switch, the plugin off.
    await writeState({ dataRepo: data }, root);
    await syncPlugins({});
    expect(importReaders.get("wiki")).toBeNull();

    const on = await call("PUT", "/api/state", { confluenceEnabled: true });
    expect(on.status).toBe(200);
    expect(on.body.confluenceEnabled).toBe(true);
    expect(on.body.importKinds).toEqual(["wiki"]);
    expect((on.body.plugins as { id: string; enabled: boolean }[]).find((p) => p.id === "confluence")?.enabled).toBe(true);
    expect((await readState(root)).confluenceEnabled).toBeUndefined();
    expect(await request("GET", "/api/confluence/tokens")).not.toBeNull();

    const off = await call("PUT", "/api/state", { confluenceEnabled: false });
    expect(off.body.confluenceEnabled).toBe(false);
    expect(off.body.importKinds).toEqual([]);
    expect((await readState(root)).confluenceEnabled).toBeUndefined();
    expect(await request("GET", "/api/confluence/tokens")).toBeNull();

    expect((await call("PUT", "/api/state", { confluenceEnabled: "yes" })).status).toBe(400);
  });

  test("a settings file from before the plugin, with Confluence on, has the plugin on and its pause kept", async () => {
    await confluenceOn(false);
    await writeState({ dataRepo: data, confluenceEnabled: true, [PAUSE_KEY]: 4 }, root);
    const state = await call("GET", "/api/state");
    expect(state.body.confluenceEnabled).toBe(true);
    expect(state.body.importKinds).toEqual(["wiki"]);
    expect((await call("GET", "/api/confluence/pause")).body).toEqual({ pauseSeconds: 4 });
  });

  test("a token saved while Confluence was built in is still listed", async () => {
    // The file the app kept before the plugin did: same name, same place.
    setConfluenceTokenBackend(createConfluenceFileBackend());
    await writeFile(
      join(home, "confluence-tokens.json"),
      JSON.stringify([{ base: "https://wiki.acme.com", token: "pat-earlier", user: "Ada" }]),
      { mode: 0o600 },
    );
    expect((await call("GET", "/api/confluence/tokens")).body).toEqual({
      tokens: [{ base: "https://wiki.acme.com", user: "Ada" }],
    });
    expect((await confluenceToken("https://wiki.acme.com"))?.token).toBe("pat-earlier");
  });

  test("the hosted app refuses its routes and reads no page; the demo reads none either", async () => {
    await confluenceOn(false);
    process.env.SPECDRIVEN_HOSTED = "1";
    await confluenceOn(true);
    for (const [method, path] of ROUTES) expect((await answer(method, path))?.status).toBe(403);
    expect(importReaders.get("wiki")).toBeNull();
    expect(seen).toEqual([]);
    await confluenceOn(false);
    delete process.env.SPECDRIVEN_HOSTED;
    process.env.DEMO_MODE = "1";
    await confluenceOn(true);
    expect(importReaders.get("wiki")).toBeNull();
  });
});

// "Import from Jira/Wiki": the plugin reads the pages.
describe("the reader the import asks", () => {
  const reader = () => importReaders.get("wiki")!;

  test("names the wikis with a token, and reads a page as markdown", async () => {
    expect(await reader().sites()).toEqual([]);
    await saveToken();
    expect(await reader().sites()).toEqual([{ base: wiki }]);
    expect((await call("GET", "/api/import/sites")).body).toEqual({ wiki: [{ base: wiki }] });
    pages.get("1")!.body = "<h1>Quotes</h1><p>A <b>quote</b> is <em>free</em>.</p>";
    const read = await reader().read({ url: parentUrl(), base: wiki, key: "" });
    expect(read.title).toBe("Specs");
    expect(read.url).toContain("/pages/1/");
    expect(read.text.trim()).toBe("### Quotes\n\nA **quote** is _free_.");
  });

  test("a wiki without a token, a page it does not have and a url that is no page say so with the status to answer", async () => {
    const refusal = async (url: string) => {
      const e = (await reader().read({ url, base: wiki, key: "" }).then(
        () => new Error("nothing was refused"),
        (error: Error) => error,
      )) as Error & { status?: number };
      return [e.status, e.message] as const;
    };
    expect(await refusal(parentUrl())).toEqual([401, `No Confluence token for ${wiki} — add one in Settings → Confluence.`]);
    await saveToken();
    expect((await refusal(`${wiki}/spaces/ABC/pages/999/Gone`))[0]).toBe(404);
    expect(await refusal(`${wiki}/dashboard`)).toEqual([400, "Not a Confluence page url"]);
  });
});

// "Publish a feature to a file": for a Confluence the app cannot reach
// through its API, the page is answered as a file to copy in by hand.
// Nothing is asked of the wiki, no token is needed, and the feature is left
// as it was.
describe("publishing to a file", () => {
  /** A route that answers a file: its status, name, text or bytes, and what it warns of. */
  const download = async (path: string, body?: unknown) => {
    const res = (await handleApi(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      }),
    ))!;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const warning = res.headers.get("x-specdriven-warning");
    return {
      status: res.status,
      disposition: res.headers.get("content-disposition"),
      type: res.headers.get("content-type"),
      warning: warning === null ? undefined : decodeURIComponent(warning),
      bytes,
      text: new TextDecoder().decode(bytes),
    };
  };
  const toFile = (scope?: string, file = FILE) =>
    download(`/api/features/${encodeURIComponent(file)}/confluence/file`, scope === undefined ? {} : { scope });
  const folderToFile = (folder: string, body?: unknown) =>
    download(`/api/folders/${encodeURIComponent(folder)}/confluence/file`, body);

  test("a feature is answered as an HTML file of its page, with no token and nothing asked of Confluence", async () => {
    const before = await readFeature(data, FILE);
    const res = await toFile();
    expect(res.status).toBe(200);
    // A download of opaque bytes: never a page rendered in the app's origin.
    expect(res.type).toBe("application/octet-stream");
    expect(res.disposition).toBe(`attachment; filename="quote-policy.html"; filename*=UTF-8''quote-policy.html`);
    expect(res.text.startsWith("<!doctype html>")).toBe(true);
    expect(res.text).toContain("<title>Quote Policy</title>");
    expect(res.text).toContain('<h2><span id="S1">S1</span> · Basic Quote</h2>');
    expect(res.text).toContain('<h2><span id="S2">S2</span> · Declined Quote</h2>');
    expect(res.text).not.toMatch(/<\/?(ac|ri):/);
    expect(res.warning).toBeUndefined();
    expect(seen).toHaveLength(0);
    // A file is no page: the feature links none and records no version.
    expect(await readFeature(data, FILE)).toBe(before);
    const parsed = (await readFeatureView(data, FILE))!.parsed;
    expect(parsed.confluence).toBeUndefined();
    expect(parsed.confluencePage).toBeUndefined();
  });

  test("published only leaves the proposed scenarios out of the file", async () => {
    const res = await toFile("published");
    expect(res.text).toContain("Declined Quote");
    expect(res.text).not.toContain("Basic Quote");
    expect((await toFile("drafts")).status).toBe(400);
    expect((await toFile("all", "specs/nothing.feature.md")).status).toBe(404);
  });

  test("the images the app stores are embedded in the file, and one it has not is named", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    await mkdir(join(data, ".images"), { recursive: true });
    await writeFile(join(data, ".images", "flow-0a1b2c3d.png"), png);
    const images = "![the flow](/api/images/flow-0a1b2c3d.png)\n\n![gone](/api/images/gone-ffffffff.png)\n\n";
    await saveFeature(data, FILE, SAMPLE.replace("## Basic", `${images}## Basic`));
    const res = await toFile();
    expect(res.status).toBe(200);
    expect(res.text).toContain(`<img src="data:image/png;base64,${Buffer.from(png).toString("base64")}" alt="the flow" />`);
    expect(res.text).not.toContain("/api/images/");
    expect(res.text).toContain("<em>gone</em>");
    expect(res.warning).toBe("Not stored in the data repo, so not shown: gone-ffffffff.png");
  });

  test("a folder is answered as a zip, each feature its own file under its path in the folder", async () => {
    await createFeature(data, "billing/Invoices", "# Invoices\n\n## Send an Invoice @v1 [proposed]\n\n- **Given** an order\n");
    await createFeature(data, "billing/tax/VAT", "# VAT\n\n## Charge VAT @v1 [published]\n\n- **Given** a buyer in the EU\n");
    await createFeature(data, "billing-old/Refunds", "# Refunds\n");
    const res = await folderToFile("specs/billing", { scope: "all" });
    expect(res.status).toBe(200);
    expect(res.disposition).toContain('filename="billing-confluence.zip"');
    const files = unzip(res.bytes);
    expect(files.map((f) => f.path)).toEqual(["invoices.html", "tax/vat.html"]);
    const text = (path: string) => new TextDecoder().decode(files.find((f) => f.path === path)!.data);
    expect(text("invoices.html")).toContain("<title>Invoices</title>");
    expect(text("invoices.html")).toContain("Send an Invoice");
    expect(text("tax/vat.html")).toContain("Charge VAT");
    expect(seen).toHaveLength(0);
    // Only the features the dialog left checked, in the scope it chose.
    const one = await folderToFile("specs/billing", { scope: "published", files: ["specs/billing/invoices.feature.md"] });
    const only = unzip(one.bytes);
    expect(only.map((f) => f.path)).toEqual(["invoices.html"]);
    expect(new TextDecoder().decode(only[0]!.data)).not.toContain("Send an Invoice");
    // A feature outside the folder is not the folder's to publish.
    expect((await folderToFile("specs/billing", { files: [FILE] })).status).toBe(400);
    expect((await folderToFile("specs/nothing")).status).toBe(400);
    expect((await folderToFile("specs/billing", { files: "all" })).status).toBe(400);
  });
});

// "Changes made in Confluence are not overwritten unnoticed": the page's
// version is recorded in the feature's document after each publish, and a
// page past it — changed in Confluence itself since — is left alone until
// the user says Publish anyway.
describe("a page changed in Confluence since the last publish", () => {
  test("publishing records the page's version in the feature's document", async () => {
    await saveToken();
    const first = await publish(parentUrl());
    expect(first.body).toMatchObject({ id: "100", version: 1 });
    expect(await recordedVersion()).toEqual({ id: "100", version: 1 });
    const again = await publish(parentUrl());
    expect(again.body).toMatchObject({ id: "100", version: 2, message: "page link unchanged" });
    expect(await recordedVersion()).toEqual({ id: "100", version: 2 });
    // The record is the document's alone: the file holds only the link line.
    expect(await readFeature(data, FILE)).not.toContain("version");
  });

  test("a page changed in Confluence since the last publish is not overwritten without confirmation", async () => {
    await saveToken();
    await publish(parentUrl());
    editedInConfluence("100");
    seen = [];
    const res = await publish(parentUrl());
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("changed in Confluence");
    expect(res.body.conflict).toEqual({
      pageId: "100",
      url: `${wiki}/spaces/ABC/pages/100/Quote%20Policy`,
      version: 2,
      lastVersion: 1,
      by: "Jane Doe",
      when: EDITED_AT,
    });
    expect(seen.some((r) => r.method === "PUT" || r.method === "POST")).toBe(false);
    expect(pages.get("100")!.body).toContain("<p>edited</p>");
    expect(await recordedVersion()).toEqual({ id: "100", version: 1 });
  });

  test("Publish anyway replaces the changes and records the new version", async () => {
    await saveToken();
    await publish(parentUrl());
    editedInConfluence("100");
    seen = [];
    const res = await publish(parentUrl(), "all", true);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: "100", created: false, version: 3 });
    const put = seen.find((r) => r.method === "PUT")!;
    expect(put.body).toMatchObject({ version: { number: 3 } });
    expect(pages.get("100")!.body).not.toContain("<p>edited</p>");
    expect(await recordedVersion()).toEqual({ id: "100", version: 3 });
  });

  test("a version recorded by a teammate's publish is no conflict", async () => {
    await saveToken();
    await publish(parentUrl());
    // A teammate published version 2 from their device; the record came
    // over with the data repo, as the page's version did in Confluence.
    Object.assign(pages.get("100")!, { version: 2, by: "Jane Doe", when: EDITED_AT, message: "Published from SpecDriven" });
    await saveConfluencePage(data, FILE, { id: "100", version: 2 });
    const res = await publish(parentUrl());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 3 });
    expect(await recordedVersion()).toEqual({ id: "100", version: 3 });
  });

  test("a page published before versions were recorded publishes and starts recording", async () => {
    await saveToken();
    // The feature links a page the app published before it kept versions,
    // since changed in Confluence: nothing to compare against, so it is
    // updated as before, and the record starts now.
    pages.set("100", {
      id: "100",
      title: "Quote Policy",
      spaceKey: "ABC",
      version: 3,
      by: "Jane Doe",
      when: EDITED_AT,
      ancestors: ["1"],
      body: "<p>old</p>",
    });
    await saveFeature(
      data,
      FILE,
      SAMPLE.replace("# Quote Policy\n", `# Quote Policy\n\n[Confluence:100](${wiki}/spaces/ABC/pages/100/Quote+Policy)\n`),
    );
    expect(await recordedVersion()).toBeUndefined();
    const res = await publish(parentUrl());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: "100", created: false, version: 4 });
    expect(await recordedVersion()).toEqual({ id: "100", version: 4 });
  });

  test("the app's versions carry a message in the page history", async () => {
    await saveToken();
    await publish(parentUrl());
    await publish(parentUrl());
    const put = seen.find((r) => r.method === "PUT")!;
    expect(put.body).toMatchObject({ version: { number: 2, message: "Published from SpecDriven" } });
    expect(pages.get("100")!.message).toBe("Published from SpecDriven");
  });

  test("saving the file keeps the recorded version", async () => {
    await saveToken();
    await publish(parentUrl());
    await saveFeature(data, FILE, (await readFeature(data, FILE))!.replace("is provided", "is emailed"));
    expect(await recordedVersion()).toEqual({ id: "100", version: 1 });
  });

  test("a page changed between the version check and the update is reported, not replaced", async () => {
    await saveToken();
    await publish(parentUrl());
    // Confluence itself refuses a stale version number: the page moves on
    // just as the update arrives.
    bumpOnPut = true;
    seen = [];
    const res = await publish(parentUrl());
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("changed while it was being published");
    expect(res.body.conflict).toBeUndefined();
    expect(pages.get("100")!.version).toBe(2);
    expect(await recordedVersion()).toEqual({ id: "100", version: 1 });
  });
});

// A Confluence failure is never only a line in the dialog: the call that
// failed — the request, Confluence's status and its answer — goes back with
// the error for the dialog's detail box, and into the app's log under
// "confluence", where the Observability page shows it.
describe("a failed Confluence call", () => {
  const ERROR_PAGE = `<!DOCTYPE html><html><head><title>Oops</title><style>body{color:red}</style></head>
<body><h1>System Error</h1><p>java.lang.NullPointerException &amp; friends</p></body></html>`;

  /** Confluence answers creating a page with its HTML error page. */
  function failingCreate(): string {
    const inner = server;
    server = Bun.serve({
      port: 0,
      fetch: (req) =>
        req.method === "POST" && new URL(req.url).pathname === "/rest/api/content"
          ? new Response(ERROR_PAGE, { status: 500, headers: { "content-type": "text/html;charset=UTF-8" } })
          : inner.fetch(req),
    });
    const stop = server.stop.bind(server);
    server.stop = (force?: boolean) => {
      inner.stop(true);
      return stop(force);
    };
    return `http://127.0.0.1:${server.port}`;
  }

  test("answers the request, the status and Confluence's answer as details", async () => {
    const base = failingCreate();
    await saveToken(GOOD, `${base}/spaces/ABC/pages/1/Specs`);
    const res = await publish(`${base}/spaces/ABC/pages/1/Specs`);
    expect(res.status).toBe(502);
    expect(res.body.error).toBe("Confluence answered HTTP 500");
    const details = res.body.details as Record<string, unknown>;
    expect(details).toMatchObject({
      method: "POST",
      url: `${base}/rest/api/content`,
      status: 500,
      contentType: "text/html;charset=UTF-8",
    });
    // The error page reads as text: no markup, no stylesheet, entities decoded.
    expect(details.body).toBe("Oops\nSystem Error java.lang.NullPointerException & friends");
    expect(Number.isNaN(Date.parse(details.time as string))).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain(GOOD);
  });

  test("is recorded in the log under confluence, with what Confluence answered", async () => {
    const base = failingCreate();
    await saveToken(GOOD, `${base}/spaces/ABC/pages/1/Specs`);
    await publish(`${base}/spaces/ABC/pages/1/Specs`);
    const { entries } = await queryLogs({ components: ["confluence"], q: base });
    const entry = entries.find((e) => e.message === "Confluence answered HTTP 500");
    expect(entry).toBeDefined();
    expect(entry!.level).toBe("error");
    expect(entry!.attributes).toMatchObject({
      "http.request.method": "POST",
      "url.full": `${base}/rest/api/content`,
      "http.response.status_code": "500",
    });
    expect(entry!.attributes["http.response.body"]).toContain("NullPointerException");
    expect(JSON.stringify(entries)).not.toContain(GOOD);
  });

  test("a refusal Confluence explains is logged as a warning", async () => {
    await saveToken();
    const res = await publish(`${wiki}/spaces/ABC/pages/404/Nowhere`);
    expect(res.status).toBe(404);
    expect(res.body.error).toContain("no page 404");
    const { entries } = await queryLogs({ components: ["confluence"], q: `${wiki}/rest/api/content/404` });
    expect(entries[0]?.level).toBe("warn");
  });

  test("an unreachable wiki is logged with the network error, and no status", async () => {
    const base = failingCreate();
    await saveToken(GOOD, `${base}/spaces/ABC/pages/1/Specs`);
    server.stop(true);
    const res = await publish(`${base}/spaces/ABC/pages/1/Specs`);
    expect(res.status).toBe(502);
    expect(res.body.error).toContain(`Could not reach Confluence at ${base}`);
    const details = res.body.details as Record<string, unknown>;
    expect(details.status).toBeUndefined();
    expect(details.cause).toBeTruthy();
    // Restart something for afterEach to stop.
    wiki = stubConfluence();
  });

  test("a long answer is cut to a readable length", () => {
    const cut = bodyExcerpt("x".repeat(BODY_EXCERPT_CHARS + 10), "application/json");
    expect(cut).toBe(`${"x".repeat(BODY_EXCERPT_CHARS)}… (10 more characters)`);
  });
});

describe("the pause between a publish's calls", () => {
  const pause = () => call("GET", "/api/confluence/pause");
  const setPause = (pauseSeconds: unknown) => call("PUT", "/api/confluence/pause", { pauseSeconds });
  const stored = async () =>
    ((await readState(root)) as { pluginSettings?: { confluence?: Record<string, unknown> } }).pluginSettings?.confluence?.[PAUSE_KEY];

  /** A clock that only moves when a call sleeps, or the test says so. */
  function fakeClock(): PaceClock & { sleeps: number[]; pass(ms: number): void } {
    let t = 1_000_000;
    const sleeps: number[] = [];
    return {
      sleeps,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
      pass: (ms) => void (t += ms),
    };
  }

  test("the pause is 1.5 seconds until it is set, and takes a fraction or 0", async () => {
    await writeState(settingsOn(), root);
    expect(DEFAULT_PAUSE_SECONDS).toBe(1.5);
    expect((await pause()).body).toEqual({ pauseSeconds: 1.5 });
    expect((await setPause(0.25)).body).toEqual({ pauseSeconds: 0.25 });
    expect(await stored()).toBe(0.25);
    expect((await setPause(0)).body).toEqual({ pauseSeconds: 0 });
    expect(await stored()).toBe(0);
    expect((await setPause(60)).body).toEqual({ pauseSeconds: 60 });
    // Kept to the millisecond.
    expect((await setPause(0.12345)).body).toEqual({ pauseSeconds: 0.123 });
  });

  test("a pause that is no number from 0 to 60 seconds is refused and the last one kept", async () => {
    await setPause(2);
    for (const bad of [-1, 60.5, "3", null, Number.NaN]) {
      const res = await setPause(bad);
      expect(res).toEqual({ status: 400, body: { error: "The pause is a number of seconds from 0 to 60" } });
    }
    expect(await stored()).toBe(2);
  });

  test("a call waits what is left of the pause since the last one ended, and never longer than the pause", () => {
    expect(pauseBefore(undefined, 5_000, 1_500)).toBe(0);
    expect(pauseBefore(5_000, 5_000, 1_500)).toBe(1_500);
    expect(pauseBefore(5_000, 5_400, 1_500)).toBe(1_100);
    expect(pauseBefore(5_000, 6_500, 1_500)).toBe(0);
    expect(pauseBefore(5_000, 9_000, 1_500)).toBe(0);
    // A clock set back does not stretch the wait.
    expect(pauseBefore(5_000, 1_000, 1_500)).toBe(1_500);
    expect(pauseBefore(5_000, 5_000, 0)).toBe(0);
  });

  test("each call of a publish after the first waits out the pause", async () => {
    await saveToken();
    seen = [];
    const clock = fakeClock();
    const parent = { base: wiki, pageId: "1" };
    const publishPage = (title: string, existingPageId?: string) =>
      withCallPause(
        1_500,
        async () =>
          publishFeaturePage({
            base: wiki,
            token: GOOD,
            parent: await resolveParentOnce(wiki, GOOD, parent),
            title,
            body: "<p>x</p>",
            existingPageId,
          }),
        clock,
      );
    // The parent lookup goes at once; the create waits.
    const first = await publishPage("Quote Policy");
    expect(seen.map((r) => r.method)).toEqual(["GET", "POST"]);
    expect(clock.sleeps).toEqual([1_500]);
    // The next publish in the run waits out the last call of the one before,
    // and its own second call waits again.
    await publishPage("Quote Policy", first.id);
    expect(seen.map((r) => r.method)).toEqual(["GET", "POST", "GET", "PUT"]);
    expect(clock.sleeps).toEqual([1_500, 1_500, 1_500]);
    // Part of the pause already gone by: only the rest is waited.
    clock.pass(600);
    await withCallPause(1_500, () => getPage(wiki, GOOD, "1"), clock);
    expect(clock.sleeps).toEqual([1_500, 1_500, 1_500, 900]);
    // The whole pause gone by on its own: sent at once.
    clock.pass(1_500);
    await withCallPause(1_500, () => getPage(wiki, GOOD, "1"), clock);
    expect(clock.sleeps).toHaveLength(4);
  });

  test("paced calls to one wiki go one at a time, and a pause of 0 or a call outside a publish waits for nothing", async () => {
    await saveToken();
    const clock = fakeClock();
    await withCallPause(1_500, () => Promise.all([1, 2, 3].map(() => getPage(wiki, GOOD, "1"))), clock);
    expect(clock.sleeps).toEqual([1_500, 1_500]);
    await withCallPause(0, () => Promise.all([1, 2, 3].map(() => getPage(wiki, GOOD, "1"))), clock);
    await getPage(wiki, GOOD, "1");
    expect(clock.sleeps).toEqual([1_500, 1_500]);
  });

  test("a folder's publishes keep the pause set in Settings between every call to the wiki", async () => {
    await saveToken();
    await createFeature(data, "Claims");
    await setPause(0.06);
    seen = [];
    const publishFile = (file: string) =>
      call("POST", `/api/features/${encodeURIComponent(file)}/confluence`, { parentUrl: parentUrl(), scope: "all" });
    expect((await publishFile(FILE)).status).toBe(200);
    expect((await publishFile("specs/claims.feature.md")).status).toBe(200);
    // The parent lookup and the first page, then the second feature's page.
    expect(seen.map((r) => r.method)).toEqual(["GET", "POST", "POST"]);
    const gaps = seen.slice(1).map((r, i) => r.at - seen[i]!.at);
    // Each call reached the wiki no sooner than the pause after the one
    // before (a few ms allowed for the timer's grain).
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(55);
  });

  test("a pause in the settings file that is no number from 0 to 60 counts as the default", async () => {
    expect(MAX_PAUSE_SECONDS).toBe(60);
    for (const usable of [0, 0.5, 1.5, 60]) expect(isPauseSeconds(usable)).toBe(true);
    for (const unusable of [undefined, null, "2", -0.5, 60.001, Number.NaN, Number.POSITIVE_INFINITY, true]) {
      expect(isPauseSeconds(unusable)).toBe(false);
    }
    // A settings file edited by hand to hold something else: the plugin
    // reads the default, and the publish is paced by it.
    await writeState(settingsOn(-3), root);
    expect((await pause()).body).toEqual({ pauseSeconds: 1.5 });
  });
});

// "The page's layout is a template, edited in Settings": the data repo's own
// template, kept in .specdriven/ and read by every publish from the repo.
describe("the page's template", () => {
  const TEMPLATE_FILE = ".specdriven/confluence-page-template.xhtml";
  const TOC = '<ac:structured-macro ac:name="toc" ac:schema-version="1"><ac:parameter ac:name="maxLevel">2</ac:parameter></ac:structured-macro>';
  const CUSTOM = `${TOC}\n<h1>{{feature}}</h1>\n{{#scenarios}}\n<h3>{{name}} ({{status}})</h3>\n{{body}}\n{{/scenarios}}`;
  const template = () => call("GET", "/api/confluence/template");
  const save = (text: unknown) => call("PUT", "/api/confluence/template", { template: text });
  const onDisk = async () => {
    const file = Bun.file(join(data, TEMPLATE_FILE));
    return (await file.exists()) ? await file.text() : null;
  };
  const fileOf = async () => {
    const res = (await handleApi(
      new Request(`http://localhost/api/features/${encodeURIComponent(FILE)}/confluence/file`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    ))!;
    return { status: res.status, text: await res.text() };
  };

  test("a data repo with no template of its own publishes with the built-in one", async () => {
    const res = await template();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ file: TEMPLATE_FILE, template: DEFAULT_CONFLUENCE_TEMPLATE, isDefault: true });
    expect(await onDisk()).toBeNull();
  });

  test("a saved template is kept in the data repo, and answered from then on", async () => {
    const saved = await save(`\r\n${CUSTOM.replaceAll("\n", "\r\n")}\r\n`);
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ file: TEMPLATE_FILE, template: CUSTOM, isDefault: false });
    expect(await onDisk()).toBe(`${CUSTOM}\n`);
    expect((await template()).body).toEqual({ file: TEMPLATE_FILE, template: CUSTOM, isDefault: false });
  });

  test("a template with a problem is refused and the one before it kept", async () => {
    await save(CUSTOM);
    const refused = await save("<h1>{{feature}}\n{{#scenarios}}{{name}}{{/scenarios}}");
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("Line 1: <h1> is never closed");
    expect((await save("{{author}}")).body.error).toBe("Line 1: {{author}} is not a placeholder");
    expect((await save(42)).status).toBe(400);
    expect(await onDisk()).toBe(`${CUSTOM}\n`);
  });

  test("saving the built-in template, or none, takes the data repo's own away", async () => {
    await save(CUSTOM);
    const reset = await save(DEFAULT_CONFLUENCE_TEMPLATE);
    expect(reset.body).toEqual({ file: TEMPLATE_FILE, template: DEFAULT_CONFLUENCE_TEMPLATE, isDefault: true });
    expect(await onDisk()).toBeNull();
    await save(CUSTOM);
    expect((await save("  \n")).body.isDefault).toBe(true);
    expect(await onDisk()).toBeNull();
  });

  test("a page sent to the wiki is laid out by the data repo's template", async () => {
    await saveToken();
    await save(CUSTOM);
    const res = await publish(parentUrl());
    expect(res.status).toBe(200);
    expect(pages.get(String(res.body.id))!.body).toBe(
      `${TOC}<h1>Quote Policy</h1>` +
        "<h3>Basic Quote (proposed)</h3><ul><li><strong>Given</strong> a potential customer has an account</li><li><strong>Then</strong> a quote is provided</li></ul>" +
        "<h3>Declined Quote (published)</h3><ul><li><strong>Given</strong> the customer has no account</li></ul>",
    );
  });

  test("a page saved as a file follows the template, with none of its macros left", async () => {
    await save(CUSTOM);
    const res = await fileOf();
    expect(res.status).toBe(200);
    expect(res.text).toContain("<h3>Basic Quote (proposed)</h3>");
    expect(res.text).not.toContain("<h2>");
    expect(res.text).not.toMatch(/<\/?(ac|ri):/);
    expect(res.text).not.toContain("maxLevel");
  });

  test("a template file with a problem refuses a publish, to the wiki or to a file, before anything is sent", async () => {
    await saveToken();
    await mkdir(join(data, ".specdriven"), { recursive: true });
    await writeFile(join(data, TEMPLATE_FILE), "<h1>{{feature}}\n{{#scenarios}}{{name}}{{/scenarios}}\n");
    const shown = await template();
    expect(shown.body.problem).toBe("Line 1: <h1> is never closed");
    expect(shown.body.isDefault).toBe(false);
    const sent = seen.length;
    const res = await publish(parentUrl());
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(
      `The page template (${TEMPLATE_FILE}) has a problem — Line 1: <h1> is never closed. Fix it in Settings → Confluence, or reset it to the default there.`,
    );
    expect(seen).toHaveLength(sent);
    expect((await fileOf()).status).toBe(400);
    const folder = (await handleApi(
      new Request("http://localhost/api/folders/specs/confluence/file", { method: "POST", body: "{}" }),
    ))!;
    expect(folder.status).toBe(400);
    // Reset in Settings, and the repo publishes again.
    await save("");
    expect((await publish(parentUrl())).status).toBe(200);
  });
});
