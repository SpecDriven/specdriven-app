# Running the app from source

How to run, configure and debug a checkout of SpecDriven. Installing a
release is covered in [installation.md](installation.md); building binaries
and desktop installers in [building.md](building.md).

## Prerequisites

- [Bun](https://bun.sh) 1.3 or later (the only build tool).
- `git` on PATH: the data repo is a git repository, and every save is a
  commit. By default the app runs git with the credentials it already has
  on this computer (a credential helper, an SSH key). The GitHub CLI (`gh`)
  is optional: Settings → Git & GitHub offers it, and a personal access
  token, as other ways to sign in.

```sh
bun install
```

## Scripts

```sh
bun run dev            # bun --hot src/index.ts — HMR on, restarts on change
bun run dev:debug      # under Bun's inspector, no --hot (see "Debugging")
bun run start          # no hot reload
bun run dev:electron   # desktop shell; expects `bun run dev` in another terminal
bun run demo           # public self-resetting demo, see deployment-modes.md
bun run dev:hosted     # multi-user gateway, see deployment-modes.md
bun run test           # the test suite, on half the cores
bun run typecheck      # tsc --noEmit
bun run lint           # ESLint: lost promises, stale React effects, unused names
```

The server listens on <http://localhost:3000>, loopback only; set `PORT` to
move it. The API has no login, so it refuses requests from other machines,
from other websites open in your browser, and for host names that are not
this machine — see "Local trust boundary" in [ARCHITECTURE.md](ARCHITECTURE.md)
for `SPECDRIVEN_HOST` and `SPECDRIVEN_ALLOWED_HOSTS`, which open it up for a
deployment. Setting `NODE_ENV=production` disables HMR and serves the
pre-bundled frontend, which is what the compiled binary does. `dev:electron`
points the desktop window at the running dev server, so edits hot-reload
inside the desktop shell too.

## First start and the data repo

On first start the app asks for a data repo, because no settings file names
one yet. Give it a GitHub url like
`https://github.com/SpecDriven/data-insurance`; it is cloned into a sibling
directory of this repo (`../data-insurance`). A plain relative path to an
existing local clone works too.

## Settings

Settings are read from `./.specdriven/settings.yaml` (git-ignored,
per-checkout) and fall back to `~/.specdriven/settings.yaml`, so one settings
file can serve every checkout; `SPECDRIVEN_HOME` overrides that home
directory. Settings are saved back to whichever file was read.

The file is YAML. A `settings.json` from an older version of the app is
converted to `settings.yaml` when the app starts, and kept beside it as
`settings.json.bak`.

Besides the data repo, the file holds the reload interval, the editor
autosave interval, the scenario preview length, the git engine, the
test-links toggle and the external-links toggle (whether Jira/Linear ticket
links are written into the `.feature.md` files). All of them are editable
from the Settings page, whose Git access picks where git's GitHub credentials
come from: git on this computer (the default), the GitHub CLI — it reports
what `gh` is signed in as — or a personal access token pasted into the app.

### A throwaway profile

To try the app on a clean slate — the first-run screen, cloning with a
personal access token — without touching your real settings, GitHub token or
clones, give it a folder of its own:

```sh
PORT=3100 bun run dev --profile /tmp/specdriven-try
```

`--profile <dir>` keeps settings in `<dir>/.specdriven/`, the home folder
(GitHub token, logs) in `<dir>/home` and GitHub clones in `<dir>/repos`; it
creates the folders, and `SPECDRIVEN_ROOT`, `SPECDRIVEN_HOME` or
`SPECDRIVEN_REPOS_DIR` set explicitly still win. Delete the folder to start
over.

## Run in Podman

[Dockerfile.local](../Dockerfile.local) packages the ordinary single-user app
for a container with no host folder mounted. Everything it writes — settings,
the GitHub token, cloned data repos, plugins, logs — lives under `/data`, kept
in a named volume inside the Podman machine:

```sh
podman machine start          # add the machine's name if it is not the default
podman build -f Dockerfile.local -t specdriven-local .
podman run -d --name specdriven -p 127.0.0.1:3100:3000 \
  -v specdriven-data:/data specdriven-local
```

Open <http://localhost:3100> and pick **Clone from GitHub** with a personal
access token; the image has no `git` or `gh`, so the built-in JavaScript git
engine does the clone and the pushes. To update, rebuild the image and replace
the container (`podman rm -f specdriven`, then `podman run` again): the volume
keeps the data. `podman volume rm specdriven-data` deletes it.

- The app has no login, so keep the `127.0.0.1:` in `-p`. Use `localhost` in
  the browser: the server rejects API requests under any other host name
  unless `SPECDRIVEN_ALLOWED_HOSTS` lists it.
- A cloned data repo is pulled and pushed on the usual schedule, like any other
  running copy of the app.
- **Open a folder on this computer** means a folder inside the container, under
  `/data`. There is no folder picker, and no coding agents, Ghostty or IDE
  launchers in the image.
- Docker works the same way with `docker` in place of `podman`.

## Debugging

The server code runs on two runtimes, each with its own debugger:

- **Web app (Bun):** `bun run dev:debug` starts the server under Bun's
  inspector (no `--hot`, which fights with breakpoints) and prints a
  `https://debug.bun.sh/#…` link to debug it from the browser. The VS Code
  Bun extension (`oven.bun-vscode`) can launch or attach too. Bun speaks the
  WebKit inspector protocol, so Chrome DevTools and `chrome://inspect` cannot
  attach.
- **Desktop app (Electron main process, Node):** in an unpackaged run
  (`bun run dev:electron`), the **Debug → Main-Process Debugger…** menu opens
  Node's inspector on `127.0.0.1:9229` (or a free port if that one is taken)
  and offers its urls to copy. Attach from `chrome://inspect`, a VS Code
  `"type": "node"` attach configuration, or paste the DevTools url into
  Chrome. A paused breakpoint freezes the window until you resume. Packaged
  builds have no Debug menu.
- **Frontend:** the browser's DevTools, or **Debug → Toggle Window DevTools**
  in the desktop app.

Logs, tracing and the in-app log viewer are described in
[observability.md](observability.md).

## Tests

```sh
bun run test                  # whole suite, the files spread over half the cores
bun test tests/parser.test.ts # one file
bun test                      # whole suite in one process, one file after another
```

`bun run test` ([scripts/test.ts](../scripts/test.ts)) is
`bun test --parallel=<half the cores> --timeout=20000`: the test files go to
worker processes, and every file runs in a fresh global, so a file never sees
what an earlier one left behind. Arguments go through to `bun test`
(`bun run test tests/sync --bail`). On a 12-core Mac the suite takes about a
minute and a half that way and close to five in one process.

- Half the cores, so that two suites can run at once, as two sessions in two
  worktrees do: on every core each, a few tests that wait on the clock ran
  out of time. On CI (`CI` set) every core is used.
- 20 s a test: beside the others a test that works outside the process (git,
  a spawned server) takes about three times as long as alone, and which ones
  pass Bun's 5 s limit changes from run to run. A timeout written on a test
  still wins, and `bun test <file>` keeps 5 s.

A server a test starts listens on 127.0.0.1
([tests/helpers/preload.ts](../tests/helpers/preload.ts)): one that listens on
every address can be given a port another worker's server holds.

Tests live under [tests/](../tests) and run against the server and frontend
modules directly — no browser. The git tests do start a server: a loopback
git smart-HTTP fixture ([tests/helpers/gitHttpServer.ts](../tests/helpers/gitHttpServer.ts))
serves bare origin repos, so pushes and pulls go over the transport a real
remote uses. Every test process runs on a pinned PATH holding git and no `gh`
([tests/helpers/binPath.ts](../tests/helpers/binPath.ts), preloaded via
[bunfig.toml](../bunfig.toml)), so your own GitHub CLI can never decide which
engine the suite exercises or authenticate anything; the gh-engine tests put
a stub `gh` on PATH themselves.

The desktop restart crash test (`bun run test:desktop`) is described in
[building.md](building.md#checking-that-a-build-starts).
