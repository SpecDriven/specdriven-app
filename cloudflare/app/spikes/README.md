# Cloud mode spikes

Four experiments that test the riskiest parts of running SpecDriven on
Cloudflare Workers and Durable Objects, before any of the app is changed.
What they found, and what it means for the plan, is in
[docs/cloudflare-migration.md](../../../docs/cloudflare-migration.md).

Nothing here is the product. It is a package of its own, with its own
dependencies; the app does not import it, and it changes nothing under `src/`.
Everything runs in Cloudflare's local runtime (`wrangler dev`), so no
Cloudflare account is needed.

| Spike | Question | Driver |
| --- | --- | --- |
| A | Can the app's JavaScript git engine clone, commit, push and pull inside a Durable Object? | `drive/git.ts` |
| B | Does the app's document store run unchanged on a Durable Object's database, and what does loading documents cost? | `drive/docs.ts` |
| C | Does the app's whole API bundle, start and answer requests as a Worker? | `drive/api.ts` |
| D | Can a Worker check the passwords the hosted app stores today? | `drive/password.ts` |

## Run them

```sh
cd cloudflare/app/spikes
bun install
```

Spikes A, B and D share one Worker. Start it in one shell and leave it running:

```sh
bun run dev
```

Then, in another shell:

```sh
bun drive/git.ts
```

```sh
bun drive/docs.ts
```

```sh
bun drive/password.ts
```

Spike C has a Worker of its own, built from the app's API:

```sh
bunx wrangler dev -c wrangler.api.jsonc --port 8798 --inspector-port 9230
```

```sh
bun drive/api.ts
```

Each driver prints what it did and writes its measurements to `drive/results/`.
When a call fails, the driver shows the error's message; its stack trace is in
the output of the `wrangler dev` that served it.

- `drive/git.ts` takes dataset names: `demo` (the app's `demo-data/`), `specs`
  (a spec repository beside this one, `../specs-specdriven` unless
  `SPIKE_SPECS_DIR` says otherwise) and `history` (the demo data with
  `SPIKE_HISTORY_COMMITS` commits on top, 400 by default, and three 3 MB files).
- `drive/docs.ts` uses the same spec repository, because it needs real
  Automerge documents.
- If your shell sends requests through a proxy, set
  `NO_PROXY=127.0.0.1,localhost` for the drivers.

Start-up time and bundle size:

```sh
bunx wrangler check startup
```

```sh
bunx wrangler check startup --args="-c wrangler.api.jsonc"
```

## How the numbers are taken

- **CPU** is read from the local runtime's process (`/proc/<pid>/stat`) around
  each call, so it includes the runtime's own overhead.
- **Memory** is the JavaScript heap plus its buffers, read through the
  runtime's inspector every 10 ms while a call runs. The local runtime will
  not collect garbage on request, so a peak includes garbage left by earlier
  calls: read each figure as an upper bound. The process's own memory use is
  recorded too, and is not a useful guide.
- All of it is measured on this machine. Cloudflare's machines differ, so the
  figures show the order of magnitude, not what a deployed Worker will report.

## What is here

- `src/sqlFs.ts` — a file tree kept in a Durable Object's SQLite database, with
  the face the git engine wants. `src/effectFs.ts` gives the same tree the
  face the app's document store wants.
- `src/gitSpike.ts`, `src/docsSpike.ts`, `src/passwordSpike.ts` — the work each
  spike does inside the Worker.
- `src/worker.ts` — the Worker and Durable Object for spikes A, B and D.
- `src/apiWorker.ts`, `wrangler.api.jsonc` — spike C. The `define` and `vars`
  entries in that config are findings: each stands in for something the
  Workers runtime does not provide.
- `drive/` — the drivers, and `drive/results/` with the measurements they wrote.
