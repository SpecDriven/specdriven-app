// The handlers that serve a code repository's files — the tree, a file's
// text and its save, IntelliJ, Git Pull, the name search and the text
// search — built over whichever folder the caller means. Two callers: the
// core's /api/files/* for a code repository opened in place of a
// specifications folder (specs/app/code-repo-mode.feature.md), and the
// Project plugin's /api/project/files/* for a specifications folder's own
// code repository (specs/app/project-plugin.feature.md). Each hands in how
// its folder is found; what is served, and what is refused, is the same.

import { refreshSource } from "./agentSource";
import { compileSearch, findFiles, searchRepo, type SearchOptions } from "./codeSearch";
import { FilesError, listDir, readFileText, readRepoImage, repoPath, writeFileText } from "./files";
import { fileExists } from "./fsx";
import { json, type Handler, type Params } from "./http";
import { IDEA_SYMLINK_HINT, ideaAvailable, openInIdea } from "./idea";

/** A handler that is handed the repository's folder. */
export type RepoHandler = (root: string, req: Request, params: Params) => Response | Promise<Response>;

/**
 * Finds the repository for a request and runs the handler in it, or answers
 * why there is none. A FilesError the handler throws is the caller's to
 * turn into an answer (`filesErrorResponse`).
 */
export type WithRepo = (handler: RepoHandler) => Handler;

/** A FilesError as the route's answer; null for anything else. */
export function filesErrorResponse(e: unknown): Response | null {
  return e instanceof FilesError ? json({ error: e.message, ...e.extra }, e.status) : null;
}

/** The `path` query parameter: a path relative to the repository, "" for its top. */
function pathParam(req: Request): string {
  return new URL(req.url).searchParams.get("path") ?? "";
}

export interface FilesHandlers {
  /** GET …/dir?path= */
  dir: Handler;
  /** GET …/file?path= */
  file: Handler;
  /** PUT …/file?path= */
  putFile: Handler;
  /** GET …/image?path= */
  image: Handler;
  /** POST …/open-in-idea */
  openInIdea: Handler;
  /** POST …/pull */
  pull: Handler;
  /** GET …/find?q= */
  find: Handler;
  /** GET …/search?q= */
  search: Handler;
}

export function filesHandlers(withRepo: WithRepo): FilesHandlers {
  return {
    // The navigation pane's tree (specs/app/code-repo-mode.feature.md "The
    // navigation pane lists the repository's files"): one folder at a time.
    dir: withRepo(async (root, req) => {
      const path = pathParam(req);
      return json({ path, entries: await listDir(root, path) });
    }),

    // The editor pane opens a file (specs/app/code-repo-mode.feature.md "A
    // file opens in a plain text editor").
    file: withRepo(async (root, req) => json(await readFileText(root, pathParam(req)))),

    // ...and saves it: refused with 409 when the file changed on disk since
    // it was opened, unless the body leaves `ifMtimeMs` out ("save over it").
    putFile: withRepo(async (root, req) => {
      const body = (await req.json().catch(() => null)) as
        | { content?: unknown; ifMtimeMs?: unknown; eol?: unknown }
        | null;
      if (typeof body?.content !== "string") return json({ error: "content must be a string" }, 400);
      if (body.ifMtimeMs !== undefined && (typeof body.ifMtimeMs !== "number" || !Number.isFinite(body.ifMtimeMs))) {
        return json({ error: "ifMtimeMs must be a number" }, 400);
      }
      if (body.eol !== undefined && body.eol !== "lf" && body.eol !== "crlf") {
        return json({ error: "eol must be lf or crlf" }, 400);
      }
      return json(
        await writeFileText(root, pathParam(req), body.content, {
          ...(body.ifMtimeMs !== undefined ? { ifMtimeMs: body.ifMtimeMs as number } : {}),
          ...(body.eol !== undefined ? { eol: body.eol as "lf" | "crlf" } : {}),
        }),
      );
    }),

    // An image a markdown file's Preview shows (specs/app/project-plugin
    // .feature.md "A markdown file has a Preview"): the bytes, as an image
    // only. An SVG opened on its own runs no script: the answer is sandboxed.
    image: withRepo(async (root, req) => {
      const { bytes, type } = await readRepoImage(root, pathParam(req));
      return new Response(bytes, {
        headers: {
          "content-type": type,
          "cache-control": "no-cache",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        },
      });
    }),

    // Open a file in IntelliJ IDEA (specs/app/code-repo-mode.feature.md "Open
    // the file in IntelliJ IDEA"): `idea [--line N] <file>`, as for test
    // links (src/server/idea.ts) but with no setting to turn on — the button
    // is the request. The file must be in the repository.
    openInIdea: withRepo(async (root, req) => {
      const body = (await req.json().catch(() => null)) as { path?: unknown; line?: unknown } | null;
      if (typeof body?.path !== "string" || !body.path) return json({ error: "path is required" }, 400);
      if (body.line !== undefined && (!Number.isInteger(body.line) || (body.line as number) < 1)) {
        return json({ error: "line must be a whole number from 1" }, 400);
      }
      const file = repoPath(root, body.path);
      if (!(await fileExists(file))) return json({ error: `No file at ${body.path}` }, 404);
      if (!ideaAvailable()) {
        return json({ error: `idea not found on PATH — on a Mac: ${IDEA_SYMLINK_HINT}`, hint: IDEA_SYMLINK_HINT }, 502);
      }
      const line = body.line as number | undefined;
      try {
        await openInIdea(file, line);
      } catch (e) {
        return json({ error: `Could not start idea: ${e instanceof Error ? e.message : String(e)}` }, 502);
      }
      return json({ file, ...(line !== undefined ? { line } : {}) });
    }),

    // Git Pull from the navigation pane (specs/app/code-repo-mode.feature.md
    // "Git Pull from the navigation pane"): `git pull --no-rebase` in the
    // repository, the one pull the app makes there and only because the user
    // asked. A dirty working tree is refused, a conflict or failure reported
    // (src/server/agentSource.ts refreshSource). The answer is always 200:
    // `ok` says whether the branch was brought up to date.
    pull: withRepo(async (root) => json(await refreshSource(root, "merge"))),

    // The palette's file search (specs/app/code-search.feature.md "Find a
    // file by name"): the repository's files whose name or path holds what
    // was typed, best first.
    find: withRepo(async (root, req) => {
      const params = new URL(req.url).searchParams;
      const query = (params.get("q") ?? "").trim();
      const limit = Math.min(Math.max(Number(params.get("limit") ?? "50") || 50, 1), 200);
      return json({ query, ...(await findFiles(root, query, limit)) });
    }),

    // Search the repository's text (specs/app/code-search.feature.md "Find
    // text in the repository"): one JSON object per line — a file with its
    // matches as each is found, in path order, then a last line with the
    // totals. The search stops when the client goes away. A query that
    // cannot be searched for is refused before anything is streamed.
    search: withRepo((root, req) => {
      const params = new URL(req.url).searchParams;
      const on = (name: string) => params.get(name) === "1";
      const options: SearchOptions = {
        query: params.get("q") ?? "",
        caseSensitive: on("case"),
        wholeWord: on("word"),
        regex: on("regex"),
      };
      compileSearch(options);
      const abort = new AbortController();
      req.signal.addEventListener("abort", () => abort.abort());
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (line: unknown) => {
            try {
              controller.enqueue(encoder.encode(JSON.stringify(line) + "\n"));
            } catch {
              // The client closed the stream: nobody is reading.
              abort.abort();
            }
          };
          void searchRepo(root, options, send, abort.signal)
            .then(
              (summary) => send({ done: true, ...summary }),
              (e) => send({ done: true, error: e instanceof Error ? e.message : String(e) }),
            )
            .finally(() => {
              try {
                controller.close();
              } catch {
                // already closed by the client
              }
            });
        },
        cancel() {
          abort.abort();
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "x-accel-buffering": "no",
        },
      });
    }),
  };
}
