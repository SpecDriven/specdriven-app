
| For users | |
| --- | --- |
| [Features and specs](docs/user-guide/specs.md) | The Specs tab, the draft → proposed → published lifecycle, syncing, links to tests, specs as a submodule of a code repo |
| [AI sessions](docs/user-guide/ai-sessions.md) | Handing specs to Claude Code, Codex or Pi |
| [Set up AI](docs/site/ai/index.html) | Which model answers the app and its plugins, set in Settings → AI; with [Use Claude with your AI setup](docs/site/ai/claude.html). HTML pages published at [docs.specdriven.app](https://docs.specdriven.app), whose web root is `docs/site/` |
| [Opening a code repository](docs/user-guide/code-repository.md) | The coding agent, a file tree and IntelliJ on a code repository, with no specs and no sync |
| [Extracting specs from a code project](docs/user-guide/extract-specs.md) | A `specs-<project>` folder for a project that has code and no specs: folders from its modules, first features drafted by an agent |
| [Engineering notebook](docs/user-guide/engineering-notebook.md) | The shared, dated log of observations and decisions |
| [Pomodoro](https://github.com/SpecDriven/plugins/blob/main/plugins/pomodoro/README.md) | Timing your own work — a plugin from Settings → Plugins → Browse |

| For developers and operators | |
| --- | --- |
| [Running from source](docs/running.md) | Scripts, settings, profiles, debugging, tests |
| [Architecture](docs/ARCHITECTURE.md) | Storage model, the Automerge store, the local trust boundary |
| [Development](docs/DEVELOPMENT.md) | The spec-first workflow, repository layout, writing a plugin |
| [Building](docs/building.md) | Standalone binaries and the Electron desktop app |
| [Installation](docs/installation.md) | What `install.sh` and `install.ps1` do |
| [Releasing](docs/releasing.md) | Versioning, tagging and the release workflow |
| [Publishing the docs site](cloudflare/docs-site/README.md) | How `docs/site/` gets to docs.specdriven.app, on Cloudflare |
| [Deployment modes](docs/deployment-modes.md) | Demo mode, hosted multi-user |
| [Hosted on Railway](docs/deployment-railway.md) | The multi-user gateway deployment |
| [Hosted tenant isolation](docs/hosted-tenant-isolation.md) | Firmer walls between people in the hosted app: the three steps built, and what each closes |
| [Cloud mode on Cloudflare](docs/cloudflare-migration.md) | A plan to run the hosted app on Workers and Durable Objects, and what four experiments found |
| [Observability](docs/observability.md) | OpenTelemetry export, log files, the in-app log viewer |
| [ADR 0001: Shared services for plugins](docs/ADR/0001-shared-services-for-plugins.md) | One AI service set up once and used by the app and its plugins; how a plugin declares the services it needs. With its [plan](docs/ADR/0001-shared-services-for-plugins-plan.md) |
