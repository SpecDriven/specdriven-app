# Cloud mode on Cloudflare

A plan for a **cloud mode** of SpecDriven that runs on Cloudflare Workers and
Durable Objects, and the results of the four experiments that tested its
riskiest parts.

**Status:** plan approved, experiments done, nothing else built. No app code
has changed, and nothing has been deployed: every measurement below was taken
in Cloudflare's local runtime (`wrangler dev`) on a development machine. The
experiments are in [`cloudflare/app/spikes`](../cloudflare/app/spikes/README.md).

## In short

- **All four experiments passed.** The app's JavaScript git engine, its
  Automerge document store, its whole API and its password check all run in
  the Workers runtime.
- **The plan stands, with three adjustments:**
  1. Documents must be loaded one at a time, when asked for. Loading all 150
     documents of a real spec repository takes about 7 seconds of CPU.
  2. The first refactoring phase is smaller than planned. The whole API
     bundles and starts as a Worker as it is, so the API does not have to be
     split in two first.
  3. Memory, not CPU, is what limits git on a large repository. A repository
     with a 25 MB history came close to the 128 MB a Worker may use.
- **Still unknown:** anything that needs a real Cloudflare account. The list is
  under [First checks on a real account](#first-checks-on-a-real-account).

## What cloud mode is

Today SpecDriven keeps its data in git: one Automerge document per feature,
saved as files inside the data repository and carried by pull and push. The
hosted version runs on Railway, as a gateway that starts one sandboxed Linux
process for each signed-in person.

Cloud mode keeps the same documents in a Durable Object, one per data
repository, that everyone with access to the repository shares. That gives
live collaboration, removes the per-person processes, and costs nothing while
nobody is editing. **Today's local mode stays**: the desktop app and the
single-user server keep working from git, as now.

Decisions taken:

| Topic | Decision |
| --- | --- |
| The record in cloud mode | One Durable Object per data repository holds the Automerge documents and is the source of truth. GitHub becomes a mirror. |
| Hosting | Workers, Durable Objects and static assets. No Containers. |
| Sign-in | Email and password stay. Existing accounts and password hashes move over unchanged. |
| The Bun gateway | Stays in the tree for people who host SpecDriven themselves. Only SpecDriven's own Railway deployment is retired. |
| Data location | No jurisdiction restriction. |

## Target architecture

```
browser ──► Worker "specdriven-app" (cloudflare/app, routes by Host)
              ├─ static assets: dist/cf/_app/*, /_gw/*            (no Worker invocation)
              ├─ account host ─► AccountsDO   users, sessions, secrets, grants, user settings
              ├─ app host ─────► admit() ─► RepoDO  <host>/<owner>/<name>   ← the record
              ├─ demo host ────► DemoRepoDO   one per visitor, deleted by idle alarm
              └─ specs host ───► PublicRepoDO one per project, read-only
desktop app (local mode) ──► RepoDO /sync   existing automerge-repo websocket protocol
RepoDO ──alarm──► GitHub mirror (just-git over fetch)  ◄── push webhook
```

**RepoDO**, one per repository:

- A **file store in the object's SQLite database**, with two faces: Effect's
  `FileSystem` service, which the app's document store is written against,
  and the file system interface the JavaScript git engine (`just-git`) wants.
  The layout is the same as a data repository on disk. So the document store
  runs unchanged, the mirror on GitHub is an ordinary data repository the
  desktop app can open, and leaving cloud mode needs no conversion.
- Git objects and refs in SQL tables, through `just-git`'s `objectStore` and
  `refStore` options.
- The hosted part of the app's API (`handleApi`) runs inside the object, with
  one `Workspace` per object.
- Changes reach browsers over a **WebSocket that lets the object sleep**
  between messages. Today's server-sent events stream would keep the object
  awake, and billed, for as long as a tab is open.
- The once-a-minute sync becomes **alarms**: 60 seconds after the last edit,
  and at once when GitHub reports a push.
- Commits to the mirror name the person who made each edit as author, with
  the app as committer. They are unsigned. A repository that only takes
  signed commits shows its mirror as blocked, with the reason.

**AccountsDO**, a single object: the gateway's existing tables behind a small
database interface, plus each person's settings, a ten-minute cache of who may
open which repository, and the list of repositories. A person's settings live
here, not in a RepoDO, so they follow the person from one repository to
another.

**No longer needed on the hosted path** (kept for the self-hosted Bun
gateway): starting a process per person, the per-user Linux account, the
sandbox launcher, the egress proxy, the token socket, the volume, and the
datastore mirror.

### What reading the code corrected

1. **Durable Objects of one class can share memory.** The server keeps
   process-wide singletons: the Effect runtime, the route registry, the git
   engine, the signed-in user. In cloud mode all of that must belong to the
   `Workspace` (`src/server/effect/runtime.ts`, `handleApi` in
   `src/server/api.ts`), or one repository's state leaks into another's.
   Spike B confirmed the sharing.
2. **The server assumes one user per process.** Who is signed in, their
   GitHub credential and their settings must become part of each request.
3. **One object handling one request at a time does not stop lost edits.**
   A save compares the whole text with the current document
   (`automerge/reconcile.ts`), so a browser holding an old copy would delete a
   colleague's insert. A save must say which version the editor loaded, and
   be applied to that version.
4. **Live sync loads every document when it starts** (`netsync.ts`). The
   object needs a store that finds a document's files by its id, when asked.
   Spike B shows why: loading every document is far too slow.

## Spike results

How the figures are taken, and how to run each spike again, is in the
[spikes README](../cloudflare/app/spikes/README.md). Two cautions apply to all
of them:

- CPU times are from a development machine, not Cloudflare's.
- Memory is the JavaScript heap plus its buffers, sampled while a call runs.
  The local runtime does not collect garbage on request, so each peak is an
  upper bound that includes garbage left by earlier calls.

The limits that matter: **128 MB of memory** for a Worker's isolate, wasm
included; **30 seconds of CPU** per request to a Durable Object, which can be
raised to 5 minutes; **1 second** to start; **64 MiB** of bundle.

### A. The git engine — passed

**Question.** Can `just-git`, the app's JavaScript git engine, clone, commit,
push and pull inside a Durable Object, with its files in the object's SQLite
database and its network calls going through `fetch`?

**What ran.** A git server on the same machine stood in for GitHub
(`tests/helpers/gitHttpServer.ts`). For each dataset the object cloned, in
full and at depth 1; its files were compared byte for byte with a checkout
made by real git; it committed and pushed, and the server's repository was
checked with `git fsck --strict`; someone else pushed, the object pulled, and
the files were compared again.

**Result.** All runs passed, including the stress run.

| Dataset | Clone | Commit and push | Pull | Peak memory |
| --- | --- | --- | --- | --- |
| Demo data: 113 files, 0.3 MB | 0.11 s | 0.26–0.28 s | 0.05 s | under 30 MB |
| A real spec repository: 1,137 files, 13 MB | 0.65–0.72 s | 1.2 s | 0.2 s | 30–83 MB |
| 401 commits, an 11 MB history, three 3 MB files | 0.5–0.7 s | 0.9–1.3 s | 0.2 s | 36–75 MB |
| Stress: 3,001 commits, a 25 MB history | 3.8 s (1.2 s at depth 1) | 8.9 s (2.9 s at depth 1) | 0.4 s | 60–99 MB |

Times are CPU seconds.

**Found on the way.**

- A Worker's clock stands still between network or storage calls. Two writes
  in one turn got the same modification time, and git takes an unchanged time
  to mean an unchanged file, so an edit went uncommitted. The file store now
  stamps every write later than the last. This belongs in the real store.
- The store keeps no symbolic links; a link is checked out as a plain file.
  The hosted app already works this way.
- A file over 1 MB is cut into rows of 1 MB. The three 3 MB files came back
  identical.

**What it means.**

- **Phase 6 (mirror): go.** CPU is nowhere near the limit.
- **Phase 9 (import): adjust.** Memory is the limit. With a 25 MB history the
  peak came within about 30 MB of what a Worker may use, and that is before
  the object does anything else. Import should clone at depth 1, keep git
  objects in SQL rows rather than reading whole pack files into memory, and
  check a repository's size before starting, with a clear refusal above a
  size still to be set on a real account.
- Not tested: GitHub itself, and a repository with large binary history.

### B. The document store — passed, with a finding

**Question.** Does the app's own document store (`DocStore`, unchanged) run on
the object's database? What do start-up and loading documents cost? Do two
objects share module state?

**What ran.** The object cloned the real spec repository, loaded every
Automerge document with `DocStore`, edited one feature, saved, committed and
pushed. The app's `loadFeatureDoc`, on an ordinary clone on disk, then read
the edit back, as the desktop app would.

**Result.**

| Measure | Value |
| --- | --- |
| Start-up, Automerge and Effect included | 41–44 ms of work (limit: 1 s) |
| Bundle | 4.7 MiB, 1.4 MiB compressed (limit: 64 MiB) |
| Loading all 150 documents (760 files, 2.3 MB, 3,802 changes) | 6.3 s, 7.3 s of CPU |
| The same load with Bun on a local disk | 4.0–5.7 s |
| Memory with all 150 loaded | from 6 MB to 16 MB; 30 MB after a second load |
| Editing one feature and saving, with a compaction | 0.95 s of CPU |
| The edit read back by the app from a clone | yes |
| Two objects in one isolate share module state | yes |

**The finding.** Loading a document costs about 40 ms wherever it runs; that
is Automerge replaying the document's changes, not the database. A repository
of 150 documents therefore cannot be loaded when the object wakes.

**What it means.**

- **Phase 2 (file store): go.** `DocStore` needed no change.
- **Phase 4 (API in the object): adjust.** Load a document when it is asked
  for and keep a bounded number in memory. Anything that reads every document
  — listings, search, the data viewer, the sync pass — must work from the
  markdown files or from an index, and needs measuring on a repository of
  this size before phase 6.
- **Phase 7 (desktop peers): adjust, as expected.** The lazy store adapter is
  required, not an optimisation.
- **Correction 1 above is confirmed**: module state is shared between objects.
- Not measured: Automerge's own wasm memory, which the heap figures may not
  include. The budget of about 32 MB for an awake object looks reasonable and
  is unproven.

### C. The whole API as a Worker — passed, better than expected

**Question.** Does everything `handleApi` imports bundle and start in the
Workers runtime? Which parts break?

**What ran.** A Worker that imports `handleApi` from `src/server/api.ts`
unchanged. The demo dataset was written into the runtime's in-memory file
system and 17 ordinary API calls were answered from it.

**Result.**

| Measure | Value |
| --- | --- |
| Bundles without removing or replacing any module | yes |
| Bundle | 7.6 MiB, 2.0 MiB compressed (limit: 64 MiB) |
| Start-up | 89 ms of work (limit: 1 s) |
| Calls answered | 17 of 17 |

The calls: the app state, the feature list, reading a feature, **saving a
feature and reading the saved text back**, the data viewer's tables, search,
reading and saving the readme, project settings, images, repository access,
the sync pass (`/api/reload`), plugin marketplaces and the log.

**What had to be supplied** (both are in `wrangler.api.jsonc`):

1. `import.meta.url` is undefined in a Worker bundle. Two modules use it when
   they load, to find a sibling file: `src/server/git/cli.ts` and
   `src/server/agentMcp.ts`. Without a stand-in the Worker does not start.
2. The app's home and working folders default to the folder the code runs
   from, which a Worker cannot write to. `SPECDRIVEN_HOME` and
   `SPECDRIVEN_ROOT` pointed them elsewhere.

**What this run does not show.**

- The calls worked on files because the local runtime offers an in-memory
  `node:fs` that lasts one request. The app's direct `node:fs` calls (about 70,
  in about 20 files) would write there, and not to the object's database. They
  still have to go through the file store.
- Not exercised: git routes on a real repository, anything that starts a
  process (agents, terminals, opening an editor), the event stream, sign-in,
  and two repositories in one isolate.
- Type checking the API against the Workers types fails in three places: the
  server reaches front-end `.tsx` files through `src/plugins/sdk/client.ts`,
  a text import of `AGENTS.template.md`, and the `BlobPart` type. None stops
  the bundle; they stop a clean type check of the cloud package.

**What it means.**

- **Phase 1 (seams): adjust — smaller, and in a different order.** Splitting
  `api.ts` into a core and a local half is not needed to get it running, and
  can wait or be dropped. What phase 1 must do:
  1. Route the direct `node:fs` calls through the file store.
  2. Hang process-wide state on the `Workspace`.
  3. Make the signed-in person part of the request.
  4. Let the platform say where the home and working folders are, and remove
     the two load-time uses of `import.meta.url`.
  5. Refuse, at run time, the routes cloud mode does not offer.
- The planned test that walks the cloud entry's imports stays useful as a
  guard on bundle size, and no longer decides when phase 1 is done.

### D. The password check — passed

**Question.** Can a Worker check the password hashes the hosted app stores
today? They are argon2id with 64 MiB of memory, made by `Bun.password`.

**What ran.** A hash made by `Bun.password`, checked in the Worker with the
right and the wrong password, by three implementations, once and five at once.

**Result.**

| Implementation | Today's hashes (64 MiB) | Lighter hashes (19 MiB) |
| --- | --- | --- |
| wasm bundled with the Worker (`argon2id`) | works: 0.26 s; five at once 1.0 s | works: 0.06 s; five at once 0.4 s |
| Plain JavaScript (`@noble/hashes`) | works, too slow: 2.1 s; five at once 10.5 s | works: 0.6 s; five at once 3.2 s |
| wasm compiled at run time (`hash-wasm`) | fails: Workers refuse to compile wasm at run time | fails the same way |

Times are CPU seconds. Five checks at once run one after another.

**What it means.**

- **Phase 3 (accounts): go, as planned.** Existing accounts can sign in with
  their present passwords. The fallback of sending everyone a reset link is
  not needed on this evidence.
- Use the bundled-wasm implementation, in a small Worker of its own that
  holds nothing else, so its 64 MiB never shares an isolate with a RepoDO.
- Rewrite a hash at 19 MiB when its owner next signs in: four times faster.
- Sign-in must stay rate limited, since checks queue behind each other.
- To confirm on a real account: that a 64 MiB wasm memory is accepted there.

## Roadmap

Phase 0 is done. The last column is what the spikes say about each phase.

| # | Phase | Main work | Verified by | After the spikes |
| --- | --- | --- | --- | --- |
| 0 | Spikes | The four experiments above | Local measurements, this document | Done |
| 1 | Seams, no behaviour change | `src/server/platform/` (file system, git engine, scheduler, change sink, session, GitHub credential) with today's behaviour as the default; direct `node:fs` calls routed through the file store; process-wide state moved onto the `Workspace`; gateway stores take their database, password hasher and token signer by injection | Full `bun test` green; the Bun gateway still runs | **Adjust:** smaller; the `api.ts` split is not a precondition (spike C) |
| 2 | File store and package skeleton | `cloudflare/app` with the file store, its two faces, schema, timers and worker; a build script; type check and a dry-run deploy in CI | One file-system test suite run against the disk and against the file store; the document and feature suites re-run on the file store | **Go** (spikes A, B); carry over the write-time fix; type check against `@cloudflare/workers-types/latest` |
| 3 | Accounts and sign-in | AccountsDO; the gateway's account, session and secret code behind injected interfaces; the password check in its own Worker, with a rewrite on sign-in | The gateway's test suites reused; sign-up, reset and GitHub connect on staging | **Go** (spike D) |
| 4 | API in RepoDO | One workspace per object; the WebSocket change stream; admission and grants | Two sessions with attributed edits; two browsers under `wrangler dev` | **Adjust:** documents loaded when asked for, a bounded number kept (spike B) |
| 5 | Saves at the loaded version | A save carries the version the editor loaded and is applied to it | Two stale saves to one scenario both survive | Unchanged |
| 6 | Mirror | The alarm-driven sync pass; per-author commits; one-repository tokens; the GitHub webhook; mirror status in the app state | A local git server as GitHub: out, in, divergence, a failed push, a signed-only repository | **Go** (spike A); first measure the sync pass on 150 documents |
| 7 | Desktop peers | A store adapter that finds a document's files by id; live sync for pages and the testing document | The existing sleep and wake tests against RepoDO; a desktop edit appears in a browser | **Adjust:** the lazy adapter is required (spike B) |
| 8 | Specs site, then demo | A read-only object per public project; a per-visitor demo object seeded from `demo-data/` and deleted when idle | Staging hosts match today's behaviour | Unchanged |
| 9 | Import, export, recovery, operations | Resumable import; export that flushes and freezes; a recovery point before each import and deploy; a daily sealed export to R2; an operations guide; a deploy workflow | Import then export is byte-identical in local mode; a restore drill | **Adjust:** shallow import, git objects in SQL, a size check (spike A) |
| 10 | Cutover | Drain mode and a report of unpushed work; account import; DNS moved host by host with a way back; order: specs site, demo, private app | An empty drain report; two stable weeks; then SpecDriven's Railway services are retired | Unchanged |

## First checks on a real account

None of these could be run here. They come first once there is a Cloudflare
account to deploy to, before phase 2 is called done.

1. The four spikes again, deployed: CPU and memory as Cloudflare reports them.
2. A 64 MiB wasm memory for the password check: accepted or refused.
3. Git against GitHub itself: a clone, a push with an app token, a push that
   GitHub refuses.
4. Signing the GitHub App's token in a Worker with the app's present key.
5. The sign-in cookie and the handover between the account host and the app
   host, on two real domains.
6. Static assets and the Worker on one host: which requests reach the Worker.
7. How many objects of one class share an isolate under real traffic, and
   what that does to the memory each may use.
8. The size above which a repository's import should be refused.

## Code to reuse

- `cloudflare/sync-server/src/{network,tickets,access,expiry,routes,storage}.ts`
  — the WebSocket protocol, passes, the GitHub push check and the pattern for
  large values in SQL rows. That package stays deployable on its own, as the
  relay for local mode.
- `src/server/persistence/{DocStore,Files,Settings}.ts` — written against
  Effect's `FileSystem`, so they run on the file store unchanged. Spike B
  showed this for `DocStore`.
- `src/server/git/js.ts` and `nodeFs.ts` — how `just-git` is given a file
  system, credentials and an identity.
- `src/server/automerge/{reconcile,merge,driftSync,project}.ts` and the body
  of the sync pass in `reload.ts` — the mirror's logic in both directions.
- `src/server/workspace.ts` — the per-request workspace, already in use.
- `src/gateway/{accounts,sessions,crypto,secrets,githubApp,githubLinks,rateLimit,mail,appCsp}.ts`
  — moved behind injected interfaces.
- `src/server/requestGuard.ts` — as it is, plus an origin check on WebSocket
  upgrades.
- The test pattern of `tests/syncServer.test.ts`: everything except a thin
  worker file runs under `bun test`, with `bun:sqlite` standing in for the
  object's database.
- From the spikes: `src/sqlFs.ts` and `src/effectFs.ts` are a starting point
  for the file store, and the drivers for its tests.

## Specs to draft

Specs come first, as `[proposed]`, and the spec repository is not edited from
this one. These are for a person to draft there.

**New `specs/app/cloud-mode.feature.md`** — the record and its mirror:

1. A cloud repository's documents are the record; GitHub is a mirror.
2. An edit is safe once the cloud has it, whether or not GitHub is reachable.
3. Edits reach GitHub within a minute, attributed to who made them.
4. A change made on GitHub reaches the cloud record.
5. A mirror that cannot be pushed is shown, retried, and blocks no edits.
6. A repository that requires signed commits says why its mirror is blocked.
7. Two people editing the same scenario both keep their edits.
8. A desktop app in local mode converges with cloud editors.
9. The same operations arriving by socket and by git are applied once.
10. An existing GitHub data repository is imported into cloud mode.
11. Leaving cloud mode leaves a complete data repository on GitHub.
12. A cloud repository costs nothing while nobody edits.
13. One repository's data never reaches another's.
14. Data written by a newer app stops the cloud record from changing.
15. The cloud record is restored to an earlier moment after a bad import.

Scenarios 7 to 9 may sit better in `automerge-store`, and 14 in `data-format`.

**New `specs/app/cloud-app.feature.md`** — accounts, access and hosting:

1. Each repository has one cloud store that everyone with access shares.
2. Only people GitHub lets into a repository open it; read access opens it
   read-only.
3. Access taken away on GitHub ends an open session within ten minutes.
4. The mirror gets a token for one repository and gives it up after each push.
5. Accounts and settings survive every deploy, with no datastore repository.
6. Accounts are exported daily, still sealed.
7. The master key is rotated without a restart.
8. The account pages always have a host of their own.
9. What a repository's store answers cannot act as a page.
10. A person's settings and recent repositories follow them to any browser.
11. An admin deleting an account ends its open connections.
12. Accounts and sealed tokens from the Railway service keep working.

**Changes to existing features:**

- `automerge-store`: scope "Decisions" and the scenario saying git remains
  the source of record to local mode.
- `hosted-app`: the scenarios about a process per person and its sandbox
  apply to the self-hosted gateway only.
- `public-demo`: add "Each visitor gets a copy of their own" and "A demo
  nobody is using is deleted".
- `public-specs-site`: add "A push shows up without waiting for the next
  poll" and "The site's plugins are built in".
- `editor-autosave` ("Autosave saves locally") and `multiple-windows` need a
  note on what applies in cloud mode.

## Defaults assumed

Say if any of these is wrong:

- Someone with only read access on GitHub opens a repository read-only.
- The GitHub App's webhooks get turned on. They carry pushes and removed
  access.
- Jira, Confluence and Aha are refused in cloud mode at launch, and come
  later with their credentials stored sealed.
- Backups: 30 days of point-in-time recovery, plus a daily sealed export to R2.
- To confirm before cutover: whether `ACCOUNT_URL` is set in production, and
  to which host. That decides whether people stay signed in across the move.

## Risks

| Risk | How it is met | After the spikes |
| --- | --- | --- |
| Module state leaks between repositories that share an isolate | State on the workspace and the session; a test that two repositories stay apart | Sharing confirmed; the work is required |
| `just-git` too heavy on a large history | Shallow, resumable import; git objects in SQL; a size check | CPU fine; memory tight at 25 MB of history |
| Loading documents too slow | Lazy loading, a bounded cache, listings from markdown or an index | New: 40 ms a document |
| The API refactoring larger than expected | Spike C sized it | Smaller than expected |
| Lost edits between browsers | Phase 5 before anyone shares a repository | Unchanged |
| An object kept awake by a stray timer | Alarms only; a soak test that an idle object has no timer pending | Unchanged |
| The 64 MiB password check exceeds a Worker's limits | Its own Worker; lighter hashes on sign-in; reset links as a last resort | Works locally; confirm on a real account |
| Unpushed work lost at cutover | Drain mode, a report, rescue branches, a 30-day snapshot of the volume | Unchanged |
| A class migration or a deleted namespace destroys data | The R2 export; a recovery point before each deploy; review of migrations in CI | Unchanged |

## Cost

For a small team — 20 people, 10 repositories, working hours only — about
**$5 a month**, and about $18 if objects are kept awake all the time. The
figure rests on Cloudflare's published prices, not on a bill. What moves it
most is whether objects can sleep, which is why the change stream uses a
WebSocket that allows it.
