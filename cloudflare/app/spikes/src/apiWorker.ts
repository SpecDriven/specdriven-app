// Spike C: the app's whole API (src/server/api.ts handleApi) as a Worker, to
// learn what in its import graph the Workers runtime turns away. Built and
// run from wrangler.api.jsonc; the stubs it needs are listed there.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { handleApi } from "../../../../src/server/api";

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

/**
 * A data repo laid out in the runtime's own in-memory `node:fs` — which lasts
 * one request — and API calls answered from it in that same request. Nothing
 * like the product (the store is the Durable Object's SQLite database); it is
 * the quickest way to run the routes as they are and see which still fail.
 */
async function withData(request: Request): Promise<Response> {
  const { files, calls } = (await request.json()) as { files: Record<string, string>; calls: Call[] };
  const root = "/tmp/repo";
  for (const [path, base64] of Object.entries(files)) {
    mkdirSync(dirname(`${root}/${path}`), { recursive: true });
    writeFileSync(`${root}/${path}`, Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
  }
  const workspace = { id: "spike", folder: { dataRepo: root } };
  const origin = new URL(request.url).origin;
  const answers: unknown[] = [];
  for (const call of calls) {
    const started = Date.now();
    try {
      const res = await handleApi(
        new Request(`${origin}${call.path}`, {
          method: call.method,
          headers: call.body === undefined ? {} : { "content-type": "application/json" },
          body: call.body === undefined ? undefined : JSON.stringify(call.body),
        }),
        { workspace },
      );
      const text = res ? await res.text() : "";
      answers.push({ ...call, body: undefined, status: res?.status ?? null, ms: Date.now() - started, bytes: text.length, text: text.slice(0, 4000) });
    } catch (error) {
      answers.push({ ...call, body: undefined, status: "threw", ms: Date.now() - started, text: error instanceof Error ? `${error.message}\n${error.stack ?? ""}`.slice(0, 1500) : String(error) });
    }
  }
  return Response.json(answers);
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    if (url.pathname === "/spike/with-data") return withData(request);
    try {
      return (await handleApi(request)) ?? new Response("not an API route", { status: 404 });
    } catch (error) {
      const text = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
      return new Response(text, { status: 500 });
    }
  },
} satisfies ExportedHandler;
