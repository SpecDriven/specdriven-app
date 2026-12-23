# Plan: shared services for plugins, starting with AI

**Status:** 2026-12-18. Steps 1, 2, 3 and 5 are built, in this repository,
and released in SpecDriven 0.1.332. Step 4 is the Jira plugin's and is
released from the plugins repository as jira 3.0.0, which needs that app
release. Step 6 has nothing to build until Confluence gains an AI feature.
It carries out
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

Steps 1, 2, 3 and 5 are in this repository. Step 4 is in the plugins
repository and needs the app release that carries the service, which was
0.1.332. Step 6 waits for a reason to build it.

As carried out, steps 1, 2, 3 and 5 went into one pull request, at David's
word: step 5 was built ahead of its reason so that the whole of the app's
side could be reviewed and released together.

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
| [estimate.ts](../../src/plugins/builtin/tasks/server/estimate.ts) | `tasks.estimate`, no longer Claude only |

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
  `minAppVersion` of step 4: 0.1.332.

**Tests.** The two clients against a `Bun.serve` stub: a plain turn, a turn
with a tool call, a refused key, a model the server does not list.

As built:

- The clients are in
  [src/plugins/host/aiModels/](../../src/plugins/host/aiModels/). The
  Anthropic one uses `@anthropic-ai/sdk`, the app's first dependency on it,
  at the version the Jira plugin uses; the OpenAI-compatible one is plain
  `fetch`. A server that refuses a schema is asked once more with the
  schema said in words.
- A connection is one server and one of its models (`endpoint:<id>`): the
  same server with another model is added again. At most twenty are kept.
- `AiHandle.turn` is the chat turn. An agent's connection takes none and
  says so; a model's own server takes tools and holds an answer to a
  schema.
- The servers are kept in the `ai` section of the settings file and the
  keys in the secret store `ai.keys`, each under its server's id, kind and
  address (`keyName` in `src/plugins/host/aiModels/endpoints.ts`), so a
  key goes only to the address it was typed with. Removing a server
  deletes its key and takes away the default or the use's pick that named
  it.
- The routes are `POST /api/ai/endpoints`, `DELETE /api/ai/endpoints/:id`,
  `POST /api/ai/endpoints/:id/check` and `POST /api/ai/models`
  ([host.ts](../../src/plugins/builtin/ai/host.ts)). Check asks the model
  to call one tool that does nothing and says whether it did.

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

As built:

- The rules are one pure module,
  [requirements.ts](../../src/plugins/requirements.ts), read by the loader,
  the marketplace and the Plugins page: what is unmet and the sentence for
  it, which providers to switch on, who depends on a plugin, the mount
  order.
- What the app provides itself is `appServices` in
  [manifests.ts](../../src/plugins/builtin/manifests.ts), taken from the
  `ai` manifest's `provides`.
- A plugin that waits is mounted and left pending — the kernel starts it
  when the service appears — and the loader does not wait for it. One whose
  service is at another major is not mounted at all.
- The switch-on cascade is `withPluginAndProviders` in `profile.ts`; the
  question before a provider is switched off is asked by the Plugins page.
- The tests are in
  [pluginRequirements.test.ts](../../tests/pluginRequirements.test.ts) and
  [pluginRequirementsPage.test.tsx](../../tests/pluginRequirementsPage.test.tsx).

## Step 4 — Jira and time tracking use the service

In the plugins repository, each plugin its own pull request and its own
versioned release.

The time-tracking plugin has since been removed from the marketplace, so
this step is the Jira plugin alone.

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

As built (jira 3.0.0, released on 2026-12-18):

- The host half injects `ai`, declares the use `jira.chat` ("Jira chat",
  needing `tools`) and hands its handle to the chat, which asks
  `AiHandle.turn`. `src/server/llm/`, `src/ui/JiraModels.tsx`, the
  `/api/jira/models…` routes and the `@anthropic-ai/sdk` dependency are
  gone; the host bundle went from 1.8 MB to 0.7 MB.
- The handover is `handOverModels` in `src/server/chatModel.ts`, awaited at
  the end of `apply` so the first look at the chat finds the servers. It
  saves each old model through `ai.endpoints.save` with the key from the
  plugin's `llm` secret store, makes the one picked last the override of
  `jira.chat` unless the use has one, and notes
  `assistantModelsHandedOver` in the plugin's settings. The old settings
  keys and the `llm` secret store are left as they were for one release.
- The chat field shows the shared `AiPicker` over the connections that
  take tools; a pick is kept through `PUT /api/ai` for `jira.chat`.
  `GET /api/jira/pane` answers the sites only, and a message is posted
  without a model.
- The manifest names `"requires": { "ai": "1" }` and `minAppVersion`
  0.1.332, the release that carries the service; an older app keeps
  offering jira 2.2.0. The release zip and the row in `marketplace.json`
  were written after that app release, because the app's `plugin build`
  and `plugin release` refuse a plugin that needs a newer app than the
  checkout.
- Its 151 tests ran against the app at v0.1.332 with a tsconfig that
  points `@specdriven/*` at it (`bun test --tsconfig-override`).
- Not tried: a real model server, a real Jira, or an update from an
  installed 2.2.0 through the marketplace.

What the app release did to another plugin. The service is exported from
the SDK's host module as the value `ai`. A plugin bundle starts with one
`var <name> = m.<name>;` line for every value the building app's SDK
exports, and the Agent SDK bundled in agent-claude has a local of the
same name, so a build against 0.1.332 writes that local as `ai2`. The
plugins repository checks that a committed `dist/` is what `src/` builds
to with the newest app release, so that check failed on every pull
request there until agent-claude was rebuilt and released as 1.23.4, with
no change to its own code. Nothing was wrong for an installed plugin: a
bundle keeps the lines it was built with. A value added to the SDK is
given a long name from here on, never two or three letters.

## Step 5 — When a marketplace plugin first provides a service

Not before.

- The marketplace index carries `requires`; an install stages the
  providers too, under one consent that names them; Remove warns about
  dependents ([marketplace.ts](../../src/plugins/marketplace.ts),
  [host/marketplace.ts](../../src/plugins/host/marketplace.ts)).
- A service remembers the plugin that provided it, so the per-folder gate
  applies, the way `createImportReaders` keeps each reader's plugin in
  [services.ts](../../src/plugins/host/services.ts).

As built:

- An index row carries `provides` and `requires`. Staging a plugin stages
  the rows that provide what its manifest requires and nothing installed
  does — and theirs, by the index — and the preview names them
  (`providers`) and the services nothing provides (`unprovided`). The
  confirmation installs the providers first and switches them on in the
  open folder with the plugin. A service of the app's own at another major
  refuses the install.
- Remove names every installed plugin that requires what the removed one
  provides.
- The per-folder gate is the loader's (`gateOf`): a plugin whose required
  service no plugin on the folder's list provides is waiting in that
  folder, whoever runs the provider.
- The tests are in
  [pluginMarketplaceRequires.test.ts](../../tests/pluginMarketplaceRequires.test.ts).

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
- Steps 2, 3 and 5 in the sandbox, as run on 2026-12-17: add the stub
  server in Settings → AI with a key, list its models, check it, give the
  task estimate to it and see the estimate come from the stub; with two
  fixture plugins in the sandbox home, switch on the one that requires a
  service and see its provider come on, switch the provider off and see the
  question and then the waiting row.
- Step 4 in the sandbox, as run on 2026-12-17 with the plugin's build in
  the sandbox home: start with a settings file and secret store from
  before the change, see the model and its key arrive in Settings → AI as
  the pick of "Jira chat", and the chat answer through the stub with its
  tools; a second start adds nothing; "As in Settings → AI" over a default
  that takes no tools disables the field and says why.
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
