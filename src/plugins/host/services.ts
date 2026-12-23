// The host half's extension points (roadmap/plugin-architecture.md
// "Extension points"): the route table, the shell paths, the sync tick's
// drift hook, data-repo access, the search scopes, the tools whose links are
// a plugin's and a code gen session's prompt sections, each a service on the
// kernel context and each registration a disposer. api.ts registers the core
// rows first, so core routes match before a plugin's.

import { AsyncLocalStorage } from "node:async_hooks";
import type { Disposer } from "../kernel";
import type { SessionSection } from "../../server/agent";
import type { Handler, Params } from "../../server/http";
import type { SearchSource } from "../../server/search";
import { sameLinkProgram } from "../../server/programLinks";

export interface ApiMatch {
  handler: Handler;
  params: Params;
  /** The route's pattern as registered (`/api/features/:file`). */
  pattern: string;
}

/**
 * Which plugins' registrations count for a caller: with several folders
 * open, each has its own enabled plugins while all of them are mounted
 * (specs/app/multiple-windows.feature.md "Background work"). What the app
 * itself registered always counts.
 */
export type PluginGate = (plugin: string) => boolean;

export interface RouteRegistry {
  /** Pattern segments starting with `:` bind the (decoded) path segment. */
  add(method: string, pattern: string, handler: Handler): Disposer;
  /** `allow` leaves out the routes of the plugins it refuses. */
  match(method: string, pathname: string, allow?: PluginGate): ApiMatch | null;
}

export interface ShellPaths {
  /** Serve the app shell under this prefix (`/tests` covers `/tests/*`). */
  add(prefix: string): Disposer;
  matches(pathname: string): boolean;
  prefixes(): string[];
  /** Hear of a prefix added or removed — a plugin folder came or went. */
  subscribe(listener: () => void): Disposer;
}

export interface SyncHooks {
  /**
   * Run on every sync tick after the specs' own drift pass, with the data
   * dir; whatever string it returns joins the tick's log line.
   */
  drift(fn: (dir: string) => Promise<string | void>): Disposer;
  /** The tick's side: every hook in registration order — those `allow` lets through. */
  run(dir: string, allow?: PluginGate): Promise<string[]>;
  /**
   * A top-level folder of the data repo the plugin owns: the specs-folder
   * migration (src/server/migrate.ts) never takes a `.feature.md` in it
   * for a stray spec.
   */
  reserve(folder: string): Disposer;
  /** The folders reserved now. */
  reserved(): string[];
  /**
   * Hear which features the specs-folder migration moved (old path to new),
   * to rewrite a plugin file that names them.
   */
  moved(fn: (dir: string, moved: ReadonlyMap<string, string>) => Promise<void>): Disposer;
  /** The migration's side: every hook in registration order — those `allow` lets through. */
  runMoved(dir: string, moved: ReadonlyMap<string, string>, allow?: PluginGate): Promise<void>;
}

/**
 * The search scopes beyond the specs and the special folders
 * (src/server/search.ts): `GET /api/search?scope=<name>` searches the
 * plugin's files, one hit per file — the Models tab's palette searches the
 * models this way.
 */
export interface SearchScopes {
  add(scope: string, source: SearchSource): Disposer;
}

/**
 * What a code gen session bundles beyond the specs (src/server/agent.ts
 * buildSessionPrompt). A tab names what is open on it (the client's
 * `TabPlugin.session`) and the request carries those names under the
 * plugin's id; every contributor is asked, with its own names — none when
 * the session came from elsewhere — and the session's spec files, and
 * answers with prompt sections and any specs to take on whole.
 */
export interface SessionContributor {
  (
    dir: string,
    request: { refs: string[]; specFiles: string[] },
  ): Promise<{ sections: SessionSection[]; features: string[] }>;
}

export interface SessionParts {
  add(id: string, contributor: SessionContributor): Disposer;
  /** The contributors, by plugin id, in registration order. */
  entries(): [string, SessionContributor][];
}

/**
 * What reads one kind of source for an import (specs/app/plugins.feature.md
 * "A plugin reads a kind of source for the import"): the Jira plugin's
 * reader of issues and Confluence's of wiki pages, asked by the import-specs
 * plugin. The import decides which urls are Jira issues and wiki pages; a
 * reader of any other kind says itself which urls it reads (`claims`). The
 * reader says which sites it can reach and reads what it is asked.
 */
export interface ImportReader {
  /** What the import calls a source of this kind ("Linear issue"); the kind itself when absent. */
  label?: string;
  /**
   * Whether a url is a source of this kind, and its site and key there; null
   * when it is not. Absent for the kinds the import knows itself (`jira`,
   * `wiki`).
   */
  claims?(url: string): { base: string; key: string } | null;
  /** The sites this device holds a token for — what the dialog checks a url against. */
  sites(): Promise<{ base: string }[]>;
  /**
   * One source as markdown, with the url it is shown at and what to call
   * it (an issue's key, a page's title). `key` is the issue's, and empty for
   * a kind that has none. A refusal is an Error carrying the HTTP status to
   * answer as `status`; its message is shown after the source's url.
   */
  read(ref: { url: string; base: string; key: string }): Promise<{ url: string; title: string; text: string }>;
}

export interface ImportReaders {
  /** Read sources of `kind` ("jira", "wiki"); the first reader added for a kind is the one asked. */
  add(kind: string, reader: ImportReader): Disposer;
  /** The reader of a kind — of a plugin `allow` lets through — or null. */
  get(kind: string, allow?: PluginGate): ImportReader | null;
  /** The kinds with a reader `allow` lets through, in registration order. */
  kinds(allow?: PluginGate): string[];
}

/**
 * A tool whose link lines (`[Tool:ID](url)`) are the plugin's and not
 * tickets (specs/app/plugins.feature.md "A plugin takes a tool's links as
 * its own"). The browser half registers what is shown for them
 * (src/plugins/client/linkPrograms.ts); this half's claim is what the server
 * refuses by: the tool is neither the project management tool nor a ticket's.
 */
export interface LinkProgramClaim {
  /** The tool as its link lines name it, `qTest`; case aside when compared. */
  program: string;
  /** The sentence a ticket under that name is refused with. */
  refusal: string;
}

export interface LinkClaims {
  add(claim: LinkProgramClaim): Disposer;
  /** The claim on a tool's name — of a plugin `allow` lets through — or null. */
  claimOn(program: string, allow?: PluginGate): LinkProgramClaim | null;
}

export interface DataAccess {
  /** Wrap a handler so it runs against the resolved data dir, or answers
      409 / 502 the way every core route does. */
  withDir(
    handler: (dir: string, req: Request, params: Params) => Response | Promise<Response>,
  ): Handler;
  /** The resolved data dir, or null while none is configured or reachable. */
  dir(): Promise<string | null>;
}

declare module "../kernel" {
  interface Services {
    routes: RouteRegistry;
    shell: ShellPaths;
    sync: SyncHooks;
    data: DataAccess;
    search: SearchScopes;
    sessions: SessionParts;
    importReaders: ImportReaders;
    linkClaims: LinkClaims;
  }
}

// Whose registration it is. A plugin is mounted inside `asPlugin`, so what
// its `apply` registers — then or later, from anything it started — carries
// its id; what the app registers itself carries none.
const mounting = new AsyncLocalStorage<string>();

/** Run a plugin's mount as that plugin: the routes and hooks it adds are its own. */
export function asPlugin<T>(id: string, fn: () => T): T {
  return mounting.run(id, fn);
}

function owner(): string | null {
  return mounting.getStore() ?? null;
}

const allowed = (plugin: string | null, allow?: PluginGate) => plugin === null || !allow || allow(plugin);

/** Remove one entry from a list, if it is still there. */
function drop<T>(list: T[], item: T): void {
  const i = list.indexOf(item);
  if (i >= 0) list.splice(i, 1);
}

export function createRouteRegistry(): RouteRegistry {
  const rows: { method: string; pattern: string; handler: Handler; plugin: string | null }[] = [];
  return {
    add(method, pattern, handler) {
      const row = { method, pattern, handler, plugin: owner() };
      rows.push(row);
      return () => {
        const i = rows.indexOf(row);
        if (i >= 0) rows.splice(i, 1);
      };
    },
    // Segments are matched before decoding, so an encoded `/` in a parameter
    // (`billing%2Fq.feature.md`) stays one segment — the params come out
    // decoded. First match wins, in registration order.
    match(method, pathname, allow) {
      const segments = pathname.split("/");
      for (const { method: m, pattern, handler, plugin } of rows) {
        if (m !== method) continue;
        if (!allowed(plugin, allow)) continue;
        const want = pattern.split("/");
        if (want.length !== segments.length) continue;
        const params: Params = {};
        let ok = true;
        for (let i = 0; i < want.length; i++) {
          const w = want[i]!;
          const got = segments[i]!;
          if (w.startsWith(":")) {
            try {
              params[w.slice(1)] = decodeURIComponent(got);
            } catch {
              ok = false; // malformed percent-encoding
              break;
            }
          } else if (w !== got) {
            ok = false;
            break;
          }
        }
        if (ok) return { handler, params, pattern };
      }
      return null;
    },
  };
}

export function createShellPaths(): ShellPaths {
  const prefixes: string[] = [];
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };
  return {
    add(prefix) {
      const clean = `/${prefix.replace(/^\/+|\/+$/g, "")}`;
      prefixes.push(clean);
      notify();
      return () => {
        const i = prefixes.indexOf(clean);
        if (i >= 0) prefixes.splice(i, 1);
        notify();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    matches(pathname) {
      return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
    },
    prefixes() {
      return [...prefixes];
    },
  };
}

export function createSyncHooks(): SyncHooks {
  const hooks: { fn: (dir: string) => Promise<string | void>; plugin: string | null }[] = [];
  const folders: string[] = [];
  const movedHooks: {
    fn: (dir: string, moved: ReadonlyMap<string, string>) => Promise<void>;
    plugin: string | null;
  }[] = [];
  return {
    drift(fn) {
      const row = { fn, plugin: owner() };
      hooks.push(row);
      return () => drop(hooks, row);
    },
    async run(dir, allow) {
      const lines: string[] = [];
      for (const hook of [...hooks]) {
        if (!allowed(hook.plugin, allow)) continue;
        const line = await hook.fn(dir);
        if (line) lines.push(line);
      }
      return lines;
    },
    reserve(folder) {
      folders.push(folder);
      return () => drop(folders, folder);
    },
    reserved() {
      return [...new Set(folders)];
    },
    moved(fn) {
      const row = { fn, plugin: owner() };
      movedHooks.push(row);
      return () => drop(movedHooks, row);
    },
    async runMoved(dir, moved, allow) {
      for (const hook of [...movedHooks]) {
        if (allowed(hook.plugin, allow)) await hook.fn(dir, moved);
      }
    },
  };
}

export function createImportReaders(): ImportReaders {
  const rows: { kind: string; reader: ImportReader; plugin: string | null }[] = [];
  const open = (allow?: PluginGate) => rows.filter((row) => allowed(row.plugin, allow));
  return {
    add(kind, reader) {
      const row = { kind, reader, plugin: owner() };
      rows.push(row);
      return () => drop(rows, row);
    },
    get(kind, allow) {
      return open(allow).find((row) => row.kind === kind)?.reader ?? null;
    },
    kinds(allow) {
      return [...new Set(open(allow).map((row) => row.kind))];
    },
  };
}

export function createLinkClaims(): LinkClaims {
  const rows: { claim: LinkProgramClaim; plugin: string | null }[] = [];
  return {
    add(claim) {
      const row = { claim, plugin: owner() };
      rows.push(row);
      return () => drop(rows, row);
    },
    claimOn(program, allow) {
      return rows.find((row) => allowed(row.plugin, allow) && sameLinkProgram(row.claim.program, program))?.claim ?? null;
    },
  };
}

export function createSessionParts(): SessionParts {
  const rows: [string, SessionContributor][] = [];
  return {
    add(id, contributor) {
      const row: [string, SessionContributor] = [id, contributor];
      rows.push(row);
      return () => drop(rows, row);
    },
    entries() {
      return [...rows];
    },
  };
}
