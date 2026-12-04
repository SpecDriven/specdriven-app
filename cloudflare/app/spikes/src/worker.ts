// Spike Worker: one Durable Object class that holds a data repo in its SQLite
// database. Routes are for the driver scripts in ../drive; nothing here is
// the product.

import { DurableObject } from "cloudflare:workers";
import { DocsSpike } from "./docsSpike";
import { GitSpike } from "./gitSpike";
import { verifyPassword, type Implementation } from "./passwordSpike";
import { SqlFiles } from "./sqlFs";

interface Env {
  REPO: DurableObjectNamespace<SpikeRepo>;
}

/** Module state: what every object in this isolate can see (spike B). */
const namesSeenByThisModule = new Set<string>();

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value, null, 2), { status, headers: { "content-type": "application/json" } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    if (url.pathname === "/password/verify") {
      // In the Worker, not an object: a password check holds no state, and its
      // memory should not sit in a single-threaded object that also serves data.
      const { password, hash } = (await request.json()) as { password: string; hash: string };
      try {
        return json({ ok: await verifyPassword((url.searchParams.get("impl") ?? "bundled-wasm") as Implementation, password, hash) });
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) });
      }
    }
    const name = url.searchParams.get("name") ?? "a";
    const headers = new Headers(request.headers);
    headers.set("x-spike-name", name);
    return env.REPO.get(env.REPO.idFromName(name)).fetch(new Request(request, { headers }));
  },
} satisfies ExportedHandler<Env>;

export class SpikeRepo extends DurableObject<Env> {
  #files: SqlFiles | null = null;
  #docs: DocsSpike | null = null;

  get docs(): DocsSpike {
    this.#docs ??= new DocsSpike(this.files);
    return this.#docs;
  }

  get files(): SqlFiles {
    this.#files ??= new SqlFiles({
      exec: (query, ...bindings) => this.ctx.storage.sql.exec(query, ...(bindings as never[])),
      transactionSync: (work) => this.ctx.storage.transactionSync(work),
    });
    return this.#files;
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const name = request.headers.get("x-spike-name") ?? "?";
    namesSeenByThisModule.add(name);
    try {
      switch (url.pathname) {
        case "/shared":
          return json({ me: name, namesSeenByThisModule: [...namesSeenByThisModule] });
        case "/reset":
          await this.ctx.storage.deleteAll();
          this.#files = null;
          this.#docs = null;
          return json({ reset: true });
        case "/docs/load":
          return json(await this.docs.loadAll());
        case "/docs/drop":
          return json(this.docs.drop());
        case "/docs/edit":
          return json(await this.docs.editOne(url.searchParams.get("note") ?? "Edited in a Durable Object."));
        case "/fs/totals":
          return json({ ...this.files.totals(url.searchParams.get("prefix") ?? "/"), databaseBytes: this.ctx.storage.sql.databaseSize });
        case "/fs/put": {
          const path = url.searchParams.get("path") ?? "";
          const body = new Uint8Array(await request.arrayBuffer());
          this.files.mkdir(path.slice(0, path.lastIndexOf("/")) || "/", true);
          this.files.write(path, body);
          return json({ path, bytes: body.byteLength });
        }
        case "/fs/manifest": {
          // Every file under a folder with its SHA-256, `.git` left out: what a checkout should match.
          const out: Record<string, string> = {};
          const walk = async (dir: string): Promise<void> => {
            for (const entry of this.files.list(dir)) {
              if (entry === ".git") continue;
              const path = `${dir}/${entry}`;
              if (this.files.stat(path).isDirectory) await walk(path);
              else {
                const digest = await crypto.subtle.digest("SHA-256", this.files.read(path));
                out[path] = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
              }
            }
          };
          await walk(url.searchParams.get("prefix") ?? "/repo");
          return json(out);
        }
        case "/fs/get":
          return new Response(this.files.read(url.searchParams.get("path") ?? ""));
        case "/git/clone": {
          const depth = Number(url.searchParams.get("depth"));
          const steps = await new GitSpike(this.files).clone(url.searchParams.get("remote") ?? "", depth > 0 ? depth : null);
          return json({ steps, tree: this.files.totals("/repo"), databaseBytes: this.ctx.storage.sql.databaseSize });
        }
        case "/git/commit-push":
          return json({ steps: await new GitSpike(this.files).commitAndPush(url.searchParams.get("note") ?? "1") });
        case "/git/pull":
          return json({ steps: await new GitSpike(this.files).pull() });
        case "/git/run":
          return json(await new GitSpike(this.files).run("/repo", (await request.json()) as string[]));
        default:
          return new Response("not found", { status: 404 });
      }
    } catch (error) {
      return json({ error: error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error) }, 500);
    }
  }
}
