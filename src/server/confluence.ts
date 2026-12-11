// Confluence Server / Data Center REST client
// (specs/external-links/confluence-wiki.feature.md), REST API 7.19:
// https://docs.atlassian.com/ConfluenceServer/rest/7.19.2/
//
// Every call carries a personal access token as a bearer token. A feature is
// published as one page under a parent page: created the first time, updated
// (a new version) after that — found by the page the feature already links,
// else by its title, which Confluence keeps unique within a space.

import { AsyncLocalStorage } from "node:async_hooks";
import { pauseBefore } from "./confluencePause";
import type { ParentPageRef } from "./confluenceUrl";
import { BODY_EXCERPT_CHARS, bodyExcerpt, failureAttributes, type FailureDetails } from "./httpFailure";
import { getLogger } from "./telemetry";

const log = getLogger("confluence");

/** What went wrong on the wire, for the dialog's detail box and the log. */
export type ConfluenceFailureDetails = FailureDetails;
export { BODY_EXCERPT_CHARS, bodyExcerpt };

/** A failed Confluence call, with the HTTP status so the route can pass it on. */
export class ConfluenceError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly details?: ConfluenceFailureDetails,
  ) {
    super(message);
  }
}

/**
 * Record a failed call in the app's log (the Observability page) with
 * everything the dialog's detail box shows: server errors and unreachable
 * wikis as errors, refusals Confluence explains (401, 404, 409…) as warnings.
 */
function logFailure(error: ConfluenceError): ConfluenceError {
  const d = error.details;
  const attributes = d ? failureAttributes(d) : undefined;
  const serious = d?.status === undefined || d.status >= 500;
  log[serious ? "error" : "warn"](error.message, attributes);
  return error;
}

interface Init {
  method?: string;
  json?: unknown;
  /** A multipart body (an attachment upload); fetch writes its content type. */
  form?: FormData;
  /**
   * Statuses the caller expects and answers itself: a refusal with one of
   * them is thrown as any other but not written to the log.
   */
  expected?: number[];
}

// --- Pacing ------------------------------------------------------------------------

/** The clock a paced call waits by; a test hands in its own. */
export interface PaceClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const wallClock: PaceClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** The pause the calls made inside withCallPause keep, and the clock they keep it by. */
const pacing = new AsyncLocalStorage<{ pauseMs: number; clock: PaceClock }>();
/** Per wiki: when its last paced call ended, and the paced calls waiting their turn. */
const lastCallEnded = new Map<string, number>();
const turns = new Map<string, Promise<void>>();

/**
 * Run `run` with a pause between its calls to a wiki (specs/external-links/
 * confluence-wiki.feature.md "Publishing pauses between its calls to the
 * wiki"): each call it makes — however deep, through any function of this
 * module — waits until `pauseMs` has passed since the last paced call to
 * that wiki ended, so a run of publishes stays under the wiki's rate limit.
 * The wait spans runs: a folder's features are published one request after
 * another, and the first call of each waits out the last call of the one
 * before. Paced calls to one wiki go one at a time; a wiki's first call, or
 * one made after the pause has passed on its own, is sent at once. Calls
 * made outside — an import, the agent's reads, a token check — are not
 * paced. A pause of 0 paces nothing.
 */
export function withCallPause<T>(pauseMs: number, run: () => Promise<T>, clock: PaceClock = wallClock): Promise<T> {
  return pacing.run({ pauseMs, clock }, run);
}

/** Forget when each wiki was last called: the next paced call to any is sent at once. */
export function forgetCallPauses(): void {
  lastCallEnded.clear();
}

/** Send one call to a wiki in its turn, after what is left of the pause. */
async function paced<T>(base: string, send: () => Promise<T>): Promise<T> {
  const pace = pacing.getStore();
  if (!pace || pace.pauseMs <= 0) return send();
  const before = turns.get(base) ?? Promise.resolve();
  let done!: () => void;
  const sent = new Promise<void>((resolve) => (done = resolve));
  // The next call's turn comes once every call before it has been sent.
  const mine = before.then(() => sent);
  turns.set(base, mine);
  await before;
  try {
    const wait = pauseBefore(lastCallEnded.get(base), pace.clock.now(), pace.pauseMs);
    if (wait > 0) await pace.clock.sleep(wait);
    return await send();
  } finally {
    lastCallEnded.set(base, pace.clock.now());
    if (turns.get(base) === mine) turns.delete(base);
    done();
  }
}

/**
 * One request to a wiki's REST API, with the token and headers it wants —
 * paced when made inside withCallPause.
 */
export async function confluenceRequest(base: string, path: string, token: string, init: Init = {}): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "SpecDriven",
    Authorization: `Bearer ${token}`,
  };
  if (init.json !== undefined) headers["Content-Type"] = "application/json";
  // Confluence refuses a multipart upload without this (XSRF protection).
  if (init.form !== undefined) headers["X-Atlassian-Token"] = "nocheck";
  const method = init.method ?? "GET";
  const url = `${base}${path}`;
  let res: Response;
  try {
    res = await paced(base, () =>
      fetch(url, {
        method,
        headers,
        body: init.json !== undefined ? JSON.stringify(init.json) : init.form,
        redirect: "manual",
      }),
    );
  } catch (e) {
    const cause = (e as Error).message;
    throw logFailure(
      new ConfluenceError(`Could not reach Confluence at ${base}: ${cause}`, 502, {
        method,
        url,
        cause,
        time: new Date().toISOString(),
      }),
    );
  }
  if (res.status >= 300 && res.status < 400) {
    // A redirect from the REST API is a sign-in page or SSO, never data.
    throw logFailure(
      new ConfluenceError(
        "Confluence redirected the request — check the wiki url, and that the token is a personal access token",
        401,
        { ...(await answered(method, url, res)), location: res.headers.get("location") ?? undefined },
      ),
    );
  }
  if (!res.ok) {
    const error = describeFailure(res, await answered(method, url, res));
    throw init.expected?.includes(res.status) ? error : logFailure(error);
  }
  return res;
}

/** The details of a response Confluence answered, its body read as text. */
async function answered(method: string, url: string, res: Response): Promise<ConfluenceFailureDetails> {
  const contentType = res.headers.get("content-type") ?? "";
  const text = await res.text().catch(() => "");
  return {
    method,
    url,
    status: res.status,
    ...(res.statusText ? { statusText: res.statusText } : {}),
    ...(contentType ? { contentType } : {}),
    ...(text ? { body: bodyExcerpt(text, contentType) } : {}),
    time: new Date().toISOString(),
  };
}

async function confluence<T>(base: string, path: string, token: string, init: Init = {}): Promise<T> {
  const res = await confluenceRequest(base, path, token, init);
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    const contentType = res.headers.get("content-type") ?? "";
    throw logFailure(
      new ConfluenceError("Confluence answered with something that is not JSON — check the wiki url", 502, {
        method: init.method ?? "GET",
        url: `${base}${path}`,
        status: res.status,
        ...(contentType ? { contentType } : {}),
        ...(text ? { body: bodyExcerpt(text, contentType) } : {}),
        time: new Date().toISOString(),
      }),
    );
  }
}

/** A Confluence failure as one sentence the dialog can show, with the status and details kept. */
function describeFailure(res: Response, details: ConfluenceFailureDetails): ConfluenceError {
  const err = (message: string, status: number) => new ConfluenceError(message, status, details);
  let detail: string | undefined;
  try {
    detail = (JSON.parse(details.body ?? "") as { message?: string } | null)?.message;
  } catch {
    // Not JSON (an HTML error page, say): the detail box shows the body.
  }
  if (res.status === 401) {
    return err("Confluence rejected the token; save a new one in Settings → Confluence.", 401);
  }
  if (res.status === 403) {
    return err(
      `Confluence refused the request — the token cannot write to this space${detail ? `: ${detail}` : ""}`,
      403,
    );
  }
  if (res.status === 404) {
    return err("Confluence reports no such page, or the token cannot see it.", 404);
  }
  if (res.status === 413) {
    return err("The page is too large for Confluence to accept.", 413);
  }
  if (res.status === 409) {
    // A stale version number: the page changed between the version check
    // and the update.
    return err("Confluence reports the page changed while it was being published — publish again.", 409);
  }
  return err(`Confluence answered HTTP ${res.status}${detail ? `: ${detail}` : ""}`, 502);
}

/**
 * The page was changed in Confluence since the app last published it
 * (specs/external-links/confluence-wiki.feature.md "Changes made in
 * Confluence are not overwritten unnoticed"): its version is past the one
 * recorded, so publishing would replace what was changed. The route hands
 * the details to the dialog, which asks before going ahead.
 */
export class ConfluenceConflict extends ConfluenceError {
  constructor(
    public readonly conflict: {
      pageId: string;
      url: string;
      /** The page's version in Confluence now. */
      version: number;
      /** The version the app last published. */
      lastVersion: number;
      /** Who made the current version, and when, as Confluence reports them. */
      by?: string;
      when?: string;
    },
  ) {
    const who = conflict.by ? ` by ${conflict.by}` : "";
    super(
      `The page was changed in Confluence since it was last published from here (version ${conflict.version}${who}); publishing would replace those changes.`,
      409,
    );
  }
}

// --- Shapes ------------------------------------------------------------------------

interface RawUser {
  type?: string;
  username?: string;
  userKey?: string;
  displayName?: string;
}

interface RawPage {
  id: string;
  title: string;
  space?: { key?: string };
  /** The current version: its number, who made it and when (`expand=version`). */
  version?: { number?: number; when?: string; by?: RawUser; message?: string };
  ancestors?: { id: string }[];
  _links?: { base?: string; webui?: string };
}

/** A page as the publish flow needs it. */
export interface PageInfo {
  id: string;
  title: string;
  spaceKey: string;
  version: number;
  /** Who made the current version, and when (ISO 8601), when Confluence says. */
  by?: string;
  when?: string;
  /** Ancestor page ids, the root first; the last is the parent. */
  ancestors: string[];
  url: string;
}

/** The message each version the app publishes carries in the page's history. */
export const VERSION_MESSAGE = "Published from SpecDriven";

function pageUrl(base: string, raw: RawPage): string {
  const webui = raw._links?.webui;
  if (!webui) return `${base}/pages/viewpage.action?pageId=${raw.id}`;
  if (/^https?:\/\//.test(webui)) return webui;
  return `${(raw._links?.base ?? base).replace(/\/+$/, "")}${webui}`;
}

function pageInfo(base: string, raw: RawPage, spaceKey?: string): PageInfo {
  const by = raw.version?.by;
  const who = by?.displayName || by?.username || by?.userKey;
  return {
    id: String(raw.id),
    title: raw.title,
    spaceKey: raw.space?.key ?? spaceKey ?? "",
    version: raw.version?.number ?? 1,
    ...(who ? { by: who } : {}),
    ...(raw.version?.when ? { when: raw.version.when } : {}),
    ancestors: (raw.ancestors ?? []).map((a) => String(a.id)),
    url: pageUrl(base, raw),
  };
}

// --- Calls -------------------------------------------------------------------------

/**
 * Who a token signs in as, or a 401 ConfluenceError. Some installs answer
 * an unknown bearer token with the anonymous user rather than a 401, so the
 * anonymous answer is refused here — that check is what keeps a typo out.
 */
export async function validateToken(base: string, token: string): Promise<{ user: string }> {
  const refused = new ConfluenceError("Confluence did not accept this token — check it and its expiry", 401);
  let user: RawUser;
  try {
    user = await confluence<RawUser>(base, "/rest/api/user/current", token);
  } catch (e) {
    throw e instanceof ConfluenceError && e.status === 401 ? refused : e;
  }
  if (user.type === "anonymous" || user.username === "anonymous" || (!user.username && !user.userKey)) {
    throw refused;
  }
  return { user: user.displayName || user.username || user.userKey! };
}

/**
 * What a lookup asks Confluence to fill in beyond the page itself — each a
 * part the answer would otherwise leave collapsed. A caller names only what
 * it reads, so the wiki does no more work than the publish needs: `space`
 * for the page's space key, `version` for its number, author and time,
 * `ancestors` for the pages above it (the costly one — every ancestor comes
 * back as a page of its own).
 */
export type PageExpand = "space" | "version" | "ancestors";

/**
 * A page by id, or null when Confluence has none (a deleted page). Only the
 * parts named in `expand` are filled in; the rest of the PageInfo holds its
 * defaults (no space key, version 1, no ancestors).
 */
export async function getPage(
  base: string,
  token: string,
  id: string,
  expand: PageExpand[] = ["space", "version", "ancestors"],
): Promise<PageInfo | null> {
  try {
    const raw = await confluence<RawPage>(
      base,
      `/rest/api/content/${encodeURIComponent(id)}?expand=${expand.join(",")}`,
      token,
    );
    return pageInfo(base, raw);
  } catch (e) {
    if (e instanceof ConfluenceError && e.status === 404) return null;
    throw e;
  }
}

/** A page's text as the import reads it: its title and body, rendered as HTML. */
export interface PageBody {
  id: string;
  title: string;
  url: string;
  /** The body as Confluence renders it for export — macros expanded, HTML. */
  html: string;
  spaceKey?: string;
  version?: number;
}

/**
 * A page with its body rendered as HTML (specs/external-links/jira-wiki
 * -import.feature.md): the export view, which expands macros the way a PDF
 * export does, falling back to the plain view when an install has none.
 */
export async function getPageBody(base: string, token: string, id: string): Promise<PageBody> {
  const raw = await confluence<RawPage & { body?: { export_view?: { value?: string }; view?: { value?: string } } }>(
    base,
    `/rest/api/content/${encodeURIComponent(id)}?expand=body.export_view,body.view,space,version`,
    token,
  );
  const html = raw.body?.export_view?.value ?? raw.body?.view?.value ?? "";
  return {
    id: String(raw.id),
    title: raw.title,
    url: pageUrl(base, raw),
    html,
    ...(raw.space?.key ? { spaceKey: raw.space.key } : {}),
    ...(raw.version?.number ? { version: raw.version.number } : {}),
  };
}

/**
 * The current page titled `title` in a space, or null — one page at most
 * (a title is unique within a space), with only the parts named in `expand`
 * filled in, as getPage does.
 */
export async function findPageByTitle(
  base: string,
  token: string,
  spaceKey: string,
  title: string,
  expand: PageExpand[] = ["space", "version", "ancestors"],
): Promise<PageInfo | null> {
  const query = `spaceKey=${encodeURIComponent(spaceKey)}&title=${encodeURIComponent(title)}&type=page&status=current&limit=1&expand=${expand.join(",")}`;
  const found = await confluence<{ results?: RawPage[] }>(base, `/rest/api/content?${query}`, token);
  const raw = found.results?.[0];
  return raw ? pageInfo(base, raw, spaceKey) : null;
}

/** A page a search or a child listing names: enough to open it or read it. */
export interface PageHit {
  id: string;
  title: string;
  spaceKey: string;
  url: string;
  /** Who made the current version, and when (ISO 8601), when Confluence says. */
  by?: string;
  when?: string;
}

function pageHit(base: string, raw: RawPage): PageHit {
  const { id, title, spaceKey, url, by, when } = pageInfo(base, raw);
  return { id, title, spaceKey, url, ...(by ? { by } : {}), ...(when ? { when } : {}) };
}

/** A CQL string literal: quoted, with its quotes and backslashes escaped. */
function cqlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * The current pages whose text matches `query` — CQL `text ~`, so words
 * or a phrase, in Confluence's own ranking — up to `limit` (default 10,
 * at most 50), within one space when `spaceKey` names it.
 */
export async function searchPages(
  base: string,
  token: string,
  query: string,
  opts: { spaceKey?: string; limit?: number } = {},
): Promise<PageHit[]> {
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 10)), 50);
  const cql = [
    "type=page",
    `text ~ ${cqlString(query)}`,
    ...(opts.spaceKey ? [`space=${cqlString(opts.spaceKey)}`] : []),
  ].join(" AND ");
  const found = await confluence<{ results?: RawPage[] }>(
    base,
    `/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${limit}&expand=space,version`,
    token,
  );
  return (found.results ?? []).map((raw) => pageHit(base, raw));
}

/** The pages directly under a page, in Confluence's order, up to `limit` (default 50, at most 200). */
export async function listChildren(
  base: string,
  token: string,
  id: string,
  opts: { limit?: number } = {},
): Promise<PageHit[]> {
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 50)), 200);
  const hits: PageHit[] = [];
  const path = `/rest/api/content/${encodeURIComponent(id)}/child/page`;
  for (let start = 0; hits.length < limit; ) {
    const page = await confluence<{ results?: RawPage[]; _links?: { next?: string } }>(
      base,
      `${path}?limit=${Math.min(100, limit - hits.length)}&start=${start}&expand=space,version`,
      token,
    );
    for (const raw of page.results ?? []) hits.push(pageHit(base, raw));
    if (!page._links?.next || !page.results?.length) break;
    start += page.results.length;
  }
  return hits.slice(0, limit);
}

/** The parent page a url names, with its space. */
export async function resolveParent(
  base: string,
  token: string,
  ref: ParentPageRef,
): Promise<{ id: string; spaceKey: string }> {
  if (ref.pageId) {
    // Only the parent's id and space are read.
    const page = await getPage(base, token, ref.pageId, ["space"]);
    if (!page) throw new ConfluenceError(`Confluence has no page ${ref.pageId}, or the token cannot see it.`, 404);
    return { id: page.id, spaceKey: page.spaceKey || ref.spaceKey || "" };
  }
  if (ref.spaceKey && ref.title) {
    const page = await findPageByTitle(base, token, ref.spaceKey, ref.title, ["space"]);
    if (!page) {
      throw new ConfluenceError(`Confluence has no page titled “${ref.title}” in space ${ref.spaceKey}.`, 404);
    }
    return { id: page.id, spaceKey: page.spaceKey };
  }
  throw new ConfluenceError("The parent page url names no page", 400);
}

/** How long a parent page a publish resolved is remembered. */
export const PARENT_MEMORY_MS = 5 * 60_000;
const resolvedParents = new Map<string, { parent: { id: string; spaceKey: string }; at: number }>();
const parentKey = (ref: ParentPageRef) => [ref.base, ref.pageId ?? "", ref.spaceKey ?? "", ref.title ?? ""].join("\n");

/**
 * The parent page a publish goes under, looked up once and remembered for
 * five minutes: a folder's features are published one after another under
 * one parent, and asking the wiki for it before each is a call per feature
 * its rate limit counts. A parent that could not be found is not remembered.
 */
export async function resolveParentOnce(
  base: string,
  token: string,
  ref: ParentPageRef,
  now: number = Date.now(),
): Promise<{ id: string; spaceKey: string }> {
  const key = parentKey(ref);
  const known = resolvedParents.get(key);
  if (known && now - known.at < PARENT_MEMORY_MS) return known.parent;
  resolvedParents.delete(key);
  const parent = await resolveParent(base, token, ref);
  resolvedParents.set(key, { parent, at: now });
  return parent;
}

/**
 * Forget a remembered parent — after a publish under it was refused in a
 * way a moved or deleted parent would explain — or, with no `ref`, all of
 * them.
 */
export function forgetResolvedParent(ref?: ParentPageRef): void {
  if (ref) resolvedParents.delete(parentKey(ref));
  else resolvedParents.clear();
}

interface PageFields {
  title: string;
  spaceKey: string;
  parentId: string;
  /** Confluence storage format (XHTML). */
  body: string;
}

function contentBody(p: PageFields) {
  return {
    type: "page",
    title: p.title,
    space: { key: p.spaceKey },
    ancestors: [{ id: p.parentId }],
    body: { storage: { value: p.body, representation: "storage" } },
  };
}

/**
 * A new page. `expected` names the refusals the caller answers itself
 * (publishFeaturePage, a title already taken), which are then not logged.
 */
export async function createPage(base: string, token: string, p: PageFields, expected?: number[]): Promise<PageInfo> {
  const raw = await confluence<RawPage>(base, "/rest/api/content", token, {
    method: "POST",
    json: contentBody(p),
    expected,
  });
  return pageInfo(base, raw, p.spaceKey);
}

/**
 * A new version of a page, carrying the app's message in the page's history.
 * Naming the parent as the ancestor moves the page under it when it sat
 * elsewhere.
 */
export async function updatePage(
  base: string,
  token: string,
  p: PageFields & { id: string; version: number },
): Promise<PageInfo> {
  const raw = await confluence<RawPage>(base, `/rest/api/content/${encodeURIComponent(p.id)}`, token, {
    method: "PUT",
    json: { id: p.id, ...contentBody(p), version: { number: p.version + 1, message: VERSION_MESSAGE } },
  });
  return pageInfo(base, raw, p.spaceKey);
}

/** What a publish leaves: the page, whether it was created, and its version now. */
export interface PublishedPage {
  id: string;
  url: string;
  created: boolean;
  version: number;
}

/**
 * Publish a feature's page under a parent: update the page the feature
 * already links (`existingPageId`) when it still exists, else the page of the
 * same title under that parent, else create one. A page of the same title
 * elsewhere in the space is refused rather than taken over. With no linked
 * page the create is tried first and the title looked up only when
 * Confluence refuses it, so a first publish is one call.
 *
 * The linked page is checked against `lastVersion`, the version the app
 * last published: a page past it was changed in Confluence since, and is
 * left alone — a ConfluenceConflict, naming who changed it — unless `force`
 * says the user chose to replace those changes. No record (a page from
 * before versions were kept, or one found by its title) means no check.
 */
export async function publishFeaturePage(p: {
  base: string;
  token: string;
  parent: { id: string; spaceKey: string };
  title: string;
  body: string;
  existingPageId?: string;
  lastVersion?: number;
  force?: boolean;
}): Promise<PublishedPage> {
  const fields: PageFields = { title: p.title, spaceKey: p.parent.spaceKey, parentId: p.parent.id, body: p.body };
  const published = (page: PageInfo, created: boolean): PublishedPage => ({
    id: page.id,
    url: page.url,
    created,
    version: page.version,
  });
  if (p.existingPageId) {
    // The linked page is updated where it is: its version (for the check
    // and the next number) and its space are read, never what is above it.
    const linked = await getPage(p.base, p.token, p.existingPageId, ["space", "version"]);
    if (linked) {
      if (p.lastVersion !== undefined && linked.version > p.lastVersion && !p.force) {
        throw new ConfluenceConflict({
          pageId: linked.id,
          url: linked.url,
          version: linked.version,
          lastVersion: p.lastVersion,
          ...(linked.by ? { by: linked.by } : {}),
          ...(linked.when ? { when: linked.when } : {}),
        });
      }
      const page = await updatePage(p.base, p.token, {
        ...fields,
        spaceKey: linked.spaceKey || fields.spaceKey,
        id: linked.id,
        version: linked.version,
      });
      return published(page, false);
    }
  }
  // No linked page: the page is created straight away — one call, and no
  // title lookup, which a wiki's rate limit is quickest to refuse. Confluence
  // keeps titles unique within a space and answers a taken one with a 400,
  // in the wiki's own language; only then is the title looked up, and a 400
  // with no page of that title behind it is the failure it always was.
  let refused: ConfluenceError;
  try {
    return published(await createPage(p.base, p.token, fields, [400]), true);
  } catch (e) {
    if (!(e instanceof ConfluenceError) || e.details?.status !== 400) throw e;
    refused = e;
  }
  // The space is the parent's, already known; the ancestors say whether the
  // page of that title sits under the parent.
  const same = await findPageByTitle(p.base, p.token, p.parent.spaceKey, p.title, ["version", "ancestors"]);
  if (!same) throw logFailure(refused);
  if (!same.ancestors.includes(p.parent.id)) {
    throw new ConfluenceError(
      `A page titled “${p.title}” already exists elsewhere in space ${p.parent.spaceKey}: ${same.url}`,
      409,
    );
  }
  const page = await updatePage(p.base, p.token, { ...fields, id: same.id, version: same.version });
  return published(page, false);
}

/** A file to attach to a page: the name the page's body refers to it by. */
export interface AttachmentFile {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

/** The names of a page's current attachments. */
async function attachmentNamesOf(base: string, token: string, pageId: string): Promise<Set<string>> {
  const names = new Set<string>();
  const path = `/rest/api/content/${encodeURIComponent(pageId)}/child/attachment`;
  for (let start = 0; ; ) {
    const page = await confluence<{ results?: { title?: string }[]; size?: number; _links?: { next?: string } }>(
      base,
      `${path}?limit=200&start=${start}`,
      token,
    );
    for (const a of page.results ?? []) if (a.title) names.add(a.title);
    if (!page._links?.next || !page.results?.length) break;
    start += page.results.length;
  }
  return names;
}

/**
 * Attach the files a page's body refers to (confluenceStorage's
 * attachmentNames). A stored image's name carries a hash of its bytes, so an
 * attachment already there under the name is the same file and is left
 * alone; only the missing ones are uploaded. Returns how many were.
 */
export async function attachFiles(base: string, token: string, pageId: string, files: AttachmentFile[]): Promise<number> {
  if (files.length === 0) return 0;
  const present = await attachmentNamesOf(base, token, pageId);
  const missing = files.filter((f) => !present.has(f.name));
  if (missing.length === 0) return 0;
  // Confluence takes a minorEdit flag per file, or none at all — one for a
  // whole upload of several is refused.
  const form = new FormData();
  for (const f of missing) {
    form.append("file", new Blob([f.bytes as BlobPart], { type: f.mime }), f.name);
    form.append("minorEdit", "true");
  }
  await confluenceRequest(base, `/rest/api/content/${encodeURIComponent(pageId)}/child/attachment`, token, {
    method: "POST",
    form,
  });
  return missing.length;
}
