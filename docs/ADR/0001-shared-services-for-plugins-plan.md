# Plan: shared services for plugins, starting with AI

**Status:** 2026-12-17. Step 1 is built; steps 2 to 6 are not. It carries out
[ADR 0001](0001-shared-services-for-plugins.md), which holds the decisions
and the reasons. Written by Claude with David Vydra.

## The goal

One AI service, set up once in Settings → AI, that the app's own features
and the plugins ask for a model. After it, a thin way for a plugin to say
which services it needs and provides.

Today the same thing is set up three times:

| Where | What it asks for | How it is configured |
| --- | --- | --- |
| Import from Jira/Wiki, Extract specs, Refine, Estimate (the app) | One answer held to a JSON schema, through an agent plugin's `oneShot` | Agent and model per dialog, the agent kept in the browser; Estimate hard-wired to Claude |
| The Jira plugin's chat | A streamed turn with tool calls | Its own models, keys and clients |
| The time-tracking plugin | One JSON answer from LM Studio | Its own address and model |

## How the work is cut

Six steps, each one pull request, opened one at a time: a stacked pull
request breaks when its parent is squash-merged. Each step starts with its
scenarios in the spec repository — `specs/app/plugins.feature.md` for the
dependency layer, a new `specs/agents/ai-service.feature.md` for the
service — and links its tests from them.

Steps 1 and 2 are in this repository. Step 3 is too. Step 4 is in the
plugins repository and needs the app release that follows step 2. Steps 5
and 6 wait for a reason to build them.

## Step 1 — The AI service in the app

No kernel change. Afterwards the app's own features ask the service, and a
user sees one default in Settings → AI.

**The contract.** `AiService`, `AiHandle`, `AiUseSpec`, `AiBackend` and the
message types in a new `src/plugins/host/ai.ts`, with
`declare module "../kernel"` adding `ai` to `Services`, the way
[agents.ts](../../src/plugins/host/agents.ts) adds `agents`. Exported from
[sdk/host.ts](../../src/plugins/sdk/host.ts) so a plugin types against it.

**The built-in plugin.** `src/plugins/builtin/ai/` with `manifest.ts`,
`host.ts` and `client.tsx`. It has no tab and is in every folder.

As built, it is not in the built-in lists
([builtin/manifests.ts](../../src/plugins/builtin/manifests.ts) and its
two neighbours). [host/loader.ts](../../src/plugins/host/loader.ts) and
[client/loader.ts](../../src/plugins/client/loader.ts) mount it for good,
beside the registries. Listed with `autoEnable`, it put an `ai` row on
every folder's plugin list and a switch in Settings → Plugins that could
turn the model off under Import, Extract specs and Estimate. The service
object itself is a singleton of the app, like `agents`, so the app's
callers reach it without a plugin context.

**The agent adapter.** Every provider in the `agents` registry that has
`oneShot` and is available becomes a connection. The adapter listens to
`agents.subscribe`, so an agent plugin that is installed, removed or signed
in changes the list without a restart. An agent connection answers
`complete` with a schema and takes no tools.

**Settings.** The default connection and model, and the overrides by use
id, in the plugin's own section of `settings.yaml` through
`HostConfig.settings`
([pluginSettings.ts](../../src/plugins/host/pluginSettings.ts)). Routes
`GET /api/ai` and `PUT /api/ai` registered through `ctx.need("routes")`.
The Settings section is registered with the browser's `settings` registry
([client/settings.ts](../../src/plugins/client/settings.ts)), placed
right before the agents' sections (order 940).

**The shared picker.** One model field for the browser, exported from
[sdk/client.ts](../../src/plugins/sdk/client.ts). It reuses
`useAgentChoices` ([agentChat.ts](../../src/frontend/agentChat.ts)), so the
models an agent's sign-in offers, narrowed by the data repository's
per-agent list, are what it shows for an agent connection.

As built, the picker (`AiPicker`) is what Settings → AI shows on every row
and what a plugin gets from the SDK. The app's three dialogs keep their own
agent and model fields, now fed by one hook, `useAgentPick` in
[frontend/ai.ts](../../src/frontend/ai.ts): the fields start on the pick
Settings → AI keeps, and a change is kept there.

**The callers move.** Each declares a use and asks its handle:

| File | Use |
| --- | --- |
| [jiraWikiImport.ts](../../src/server/jiraWikiImport.ts) | `import.propose` |
| [intentExtraction.ts](../../src/server/intentExtraction.ts) | `extract.draft`, and `extract.link` for linking the tests |
| [intentRefine.ts](../../src/server/intentRefine.ts) | `extract.refine` |
| [estimate.ts](../../src/server/estimate.ts) | `tasks.estimate`, no longer Claude only |

`canEstimate` in [api.ts](../../src/server/api.ts) asks the service. The
dialogs [ImportFromJiraWikiDialog.tsx](../../src/frontend/ImportFromJiraWikiDialog.tsx)
and [ExtractSpecsDialog.tsx](../../src/frontend/ExtractSpecsDialog.tsx),
and [LinkTestsDialog.tsx](../../src/frontend/LinkTestsDialog.tsx), start on
the kept pick. An agent a browser still keeps under `specdriven.importAgent`
becomes the default once, where no default is set: that memory was one for
all the dialogs, so it is a default and not one use's override.

**Things to keep right.**

- A file under `src/frontend` may import a module under `src/server` only
  when that module is pure. The contract's types and anything the picker
  shares stay free of the agents registry and telemetry, or the browser
  bundle fails to build.
- An extract job already running names an agent in its saved record
  (`job.agent`). It keeps running on that agent.
- In the demo, the hosted app and the read-only site, `status()` answers
  not ready with the reason and `PUT /api/ai` is refused.

**Tests.** The service with a fake provider
([fakeAgent.ts](../../tests/helpers/fakeAgent.ts)): default, override,
capability refused, an agent removed while a use points at it, settings
read and patched. The four callers keep their existing tests, now through
the service.

**Left for step 2.** `turn` (a chat turn with tools) is not in the step 1
contract: no connection could answer it yet. A use can already say it needs
tools, and is refused on an agent connection with the reason. The callers
also keep their own words for "no agent here".

## Step 2 — Model endpoints

Afterwards a user can add LM Studio or an Anthropic key in Settings → AI,
and a use that needs tools can be given a model.

- The OpenAI-compatible and Anthropic clients go into the built-in, taken
  from the Jira plugin's `plugins/jira/src/server/llm/` (`types.ts`,
  `openai.ts`, `anthropic.ts`, `models.ts`, `check.ts`): `turn` with
  streamed words and tool calls, `models`, and whether an address is
  outside this device.
- `complete` on an endpoint: the schema goes as the server's own structured
  output (`response_format` for an OpenAI-compatible server, as
  time-tracking's `lmstudio.ts` does).
- Connections are added, checked and removed in Settings → AI. A key is
  kept in `config.secrets("keys")`: never in `settings.yaml`, never sent to
  the browser. The list tells the browser only whether a key is held.
- Then an app release, which David cuts. Its version is the
  `minAppVersion` of step 4.

**Tests.** The two clients against a `Bun.serve` stub: a plain turn, a turn
with a tool call, a refused key, a model the server does not list.

## Step 3 — The thin dependency layer

Afterwards a plugin states what it needs, and a plugin that waits says why.

- `provides` and `requires` on `PluginManifest`, read and checked in
  `parsePackageManifest` ([manifest.ts](../../src/plugins/manifest.ts)).
  The `ai` built-in gets `provides: { ai: "1" }`.
- The loader ([loader.ts](../../src/plugins/host/loader.ts)) adds the
  required keys to the plugin's `inject` and refuses a major that does not
  match what is provided.
- `PluginState` says what a waiting plugin waits for (`builtinState`,
  `externalState`); Settings → Plugins shows the sentence
  ([PluginsPage.tsx](../../src/frontend/PluginsPage.tsx)).
- Turning a plugin on turns on the providers it requires in that folder;
  turning a provider off with a dependent on asks first
  ([profile.ts](../../src/plugins/profile.ts)).

**Tests.** Beside [plugins.test.ts](../../tests/plugins.test.ts) and
[pluginProfile.test.ts](../../tests/pluginProfile.test.ts): a consumer
waits and says why, mounts when the provider comes, unwinds when it goes, a
wrong major is refused, the switch cascade.

## Step 4 — Jira and time tracking use the service

In the plugins repository, each plugin its own pull request and its own
versioned release.

**Jira.** `requires: { ai: "1" }` and the raised `minAppVersion`. On its
first mount it hands its saved models (`assistantModels`) and their keys
(its `llm` secret store) to the AI service as endpoint connections, once,
and makes the model picked last the override of its use. The chat declares
`jira.chat` needing `tools`. `server/llm/` and `ui/JiraModels.tsx` go; the
chat's model field becomes the shared picker.

**Time tracking.** Its `lmStudioUrl` and `model` become a connection and
the override of its use, once. `server/lmstudio.ts` goes.

For both: the old keys stay in the settings file for one release, as
`PluginSettings.adopt` does elsewhere. A marketplace install runs `dist/`,
so each is rebuilt and released as a zip.

## Step 5 — When a marketplace plugin first provides a service

Not before.

- The marketplace index carries `requires`; an install stages the
  providers too, under one consent that names them; Remove warns about
  dependents ([marketplace.ts](../../src/plugins/marketplace.ts),
  [host/marketplace.ts](../../src/plugins/host/marketplace.ts)).
- A service remembers the plugin that provided it, so the per-folder gate
  applies, the way `createImportReaders` keeps each reader's plugin in
  [services.ts](../../src/plugins/host/services.ts).

## Step 6 — Confluence

Its first AI feature declares a use. Nothing else is needed.

## Checking each step

- `bun test`, and the type check.
- A live check in a sandbox server: `SPECDRIVEN_ROOT` and `SPECDRIVEN_HOME`
  pointing at scratch folders, never the real settings, on its own port.
  The fake agent stands in for Claude and Codex, and a `Bun.serve` stub for
  an OpenAI-compatible server; no live model is called. The sandbox is
  stopped by its port.
- Step 1 in the sandbox: pick a default in Settings → AI, run an import and
  an estimate, see both use it; set an override for one, see only that one
  change; remove the agent plugin, see the uses say why they are not ready.
- Step 4 in the sandbox: start with a settings file and secret store from
  before the change, see the models and keys arrive in Settings → AI and
  the chat answer.
- `bun run test:desktop` before a release whose changes touch
  `src/electron`.

## Open points

- Whether a use's override is offered inside the consumer's own dialog (the
  shared picker) as well as in Settings → AI, or in Settings only. Step 1
  assumes both.
- What an agent connection does for a use that needs tools: today it is
  refused. An agent could run tools as MCP servers, which is a different
  design and not part of this plan.
- The exact use ids are placeholders until the scenarios are written.
