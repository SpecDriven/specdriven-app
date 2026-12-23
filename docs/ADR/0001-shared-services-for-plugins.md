# ADR 0001: Shared services for plugins, starting with AI

**Status:** Accepted, 2026-12-17. Shipped, 2026-12-18. The app's side is in
SpecDriven 0.1.332: the AI service over the agent plugins and over a
model's own server, with Settings → AI (steps 1 and 2), `provides` and
`requires` in the manifest with a waiting plugin saying why (step 3), and
the marketplace and per-folder parts (step 5). The Jira plugin's move onto
the service (step 4) is jira 3.0.0 in the marketplace, which needs that app
release. Step 6 has nothing to build yet. Amended, 2026-12-18: an Anthropic server
picked for an agent's own use is handed to that agent (see "An Anthropic
server for an agent" in section 6). The rollout is in
[0001-shared-services-for-plugins-plan.md](0001-shared-services-for-plugins-plan.md).

A **shared service** is a component that is configured once and that
several plugins, and the app's own features, depend on. This record decides
how such a service is declared, provided and consumed, and decides the
first one: the **AI service**, one place where the models the app may ask
are set up.

## Context

### AI is configured in three places

| Where | What it asks for | How it is configured |
| --- | --- | --- |
| Import from Jira/Wiki, Extract specs, Refine, Estimate (the app) | One answer held to a JSON schema, through an agent plugin's `oneShot` | The agent and model are picked per dialog and the agent is kept in the browser (`specdriven.importAgent`). Estimate is hard-wired to Claude ([estimate.ts](../../src/plugins/builtin/tasks/server/estimate.ts)). |
| The Jira plugin's chat | A streamed turn with tool calls | Its own list of models, its own keys, and its own OpenAI-compatible and Anthropic clients (`plugins/jira/src/server/llm/` in the plugins repository) |
| The time-tracking plugin (since removed from the marketplace) | One JSON answer from LM Studio | Its own address and model in its plugin settings |

The same address, model and key are entered more than once. Each consumer
fails in its own words when no model answers. A new consumer (Confluence
has none yet) would add a fourth copy.

### What the plugin kernel already does

The kernel ([kernel.ts](../../src/plugins/kernel.ts)) has the runtime half
of a dependency:

- `ctx.provide(key, value)` claims a service and is reversible.
- A plugin that lists a key under `inject` waits, unmounted, until the
  service exists.
- When a provider is disposed, every active dependent is unwound and goes
  back to waiting; it mounts again by itself when the service returns.
- A second `provide` for the same key throws.

The app already shares services this way. `agents`
([agents.ts](../../src/plugins/host/agents.ts)) and `importReaders`
([services.ts](../../src/plugins/host/services.ts)) are registries the app
provides and plugins add to.

### What is missing

- A plugin cannot **declare** that it needs or provides a service. The
  manifest ([manifest.ts](../../src/plugins/manifest.ts)) has no such field,
  so nothing can be checked, shown or installed from it.
- A service has **no version**. A consumer written against an older
  contract mounts and fails at its first call.
- A plugin that waits for a missing service shows as inactive with **no
  reason** (`pluginStates` in [loader.ts](../../src/plugins/host/loader.ts)
  reports an error only when `apply` threw).
- Services carry **no owner**. Routes and sync hooks remember the plugin
  that registered them, so the per-folder gate (`PluginGate`) can leave out
  a plugin a folder has switched off. A service cannot be gated that way.
- The marketplace index knows **no dependencies**: installing a consumer
  does not bring its provider, and removing a provider warns nobody.
- There is no AI service to share.

## Decision

### 1. A shared service is a kernel service with a contract

A shared service is provided with `ctx.provide` and consumed with
`inject` and `ctx.need`, as today. Nothing new is added to the kernel for
this.

The service's **contract**, its TypeScript interface, lives in the app's
SDK ([sdk/host.ts](../../src/plugins/sdk/host.ts) for the host half,
[sdk/client.ts](../../src/plugins/sdk/client.ts) for the browser half), the
way `AgentRegistry` does now. Whoever provides the service implements the
contract. A consumer imports the types from `@specdriven/host` and never
imports another plugin's code.

### 2. One provider per service; variety goes inside it

A service key has one provider. Where several plugins contribute (several
agents, several model endpoints), the service is a **registry** that they
add to, like `agents` and `importReaders`. Consumers see one service
whatever is behind it.

### 3. Dependencies are declared in the manifest

A manifest gains two optional maps from a service key to the major version
of its contract:

```json
{
  "specdriven": {
    "id": "jira",
    "requires": { "ai": "1" }
  }
}
```

```json
{
  "specdriven": {
    "id": "ai",
    "provides": { "ai": "1" }
  }
}
```

The loader derives the kernel's `inject` list from `requires`, so an author
states the dependency once. A consumer whose required major differs from
the provided one is refused with the reason shown in Settings → Plugins.

### 4. A waiting plugin says what it waits for

A plugin that is on and not mounted because a required service is missing
reports that: "Waiting for the AI service — turn on or install *X*".

Turning a plugin on turns on what it requires, in that folder. Turning a
provider off while a dependent is on asks first; the dependent then waits.

As built ([requirements.ts](../../src/plugins/requirements.ts)), the row
says one of three things: "Waiting for the greeter service — switch on
Greeter", "… — install a plugin that provides it", or "… — Greeter is on
but has not started". A service at another major is not a wait but a
refusal, shown as the row's error: "Needs the ai service 2; this app
provides 1 — update the app". The loader mounts a provider before what
requires it whatever the tab order says, never mounts a refused plugin, and
leaves the rest to the kernel: a waiting plugin starts when its service
appears and unwinds when it goes, a provider's rebuild included.

### 5. Marketplace installs and per-folder gating come with the first plugin-provided service

Two parts are only needed once a marketplace plugin provides a service:

- The marketplace index carries `requires`; an install brings the providers
  under one consent; Remove warns about dependents.
- Services remember the plugin that provided them, so a service from a
  plugin a folder has switched off is not reachable from that folder's
  requests.

The AI service is built in and always on, so neither is needed for it.
They are decided here and built later.

As built, the index rows carry `provides` as well as `requires`, which is
how an install finds the row to bring. The per-folder part is done by the
gate rather than by the service: a plugin whose required service no plugin
on the folder's own list provides counts as waiting in that folder — its
row says so and its routes do not answer that folder's window — though the
provider runs for another open folder.

### 6. The AI service

**Where it lives.** A built-in plugin named `ai`, always on, with no tab.
The app's own Import, Extract specs and Estimate use it without anything
being installed.

As built, "always on" means it has no switch: both loaders mount it for
good, it is on no folder's plugin list and Settings → Plugins has no row
for it. A switch would let a folder take the model away from Import,
Extract specs and Estimate, and every folder's plugin list would gain a
row nobody asked for. Its code still sits with the built-ins, in
`src/plugins/builtin/ai/`.

**What it covers.** Model access only: one answer, optionally held to a
JSON schema, and a streamed chat turn with tool calls. Coding sessions in
the agent pane stay on the `agents` registry.

**Connections.** What can answer, of two kinds:

- An **agent** connection for every agent plugin that answers one-shot
  turns (Claude, Codex, …), through an adapter over the plugin's existing
  `oneShot`. The agent plugins do not change. It answers `complete`, with a
  schema, and takes no tools.
- An **endpoint** connection the user adds: an OpenAI-compatible server
  (LM Studio above all) or the Anthropic Messages API, with an address, a
  model and, where the server wants one, a key. It answers `complete` and
  `turn` with tools.

**Uses.** A consumer declares what it asks the model for. Settings → AI
lists every declared use.

**One default plus overrides.** Settings → AI holds one default connection
and model. Each use follows the default unless the user picks another for
it. Jira's chat needs a model that takes tools; time tracking may be kept
on a model on this machine.

**Resolved at call time.** A use is resolved to a connection when it is
called, so a change in Settings takes effect without remounting a plugin.

**Capability check.** A use names what it needs (`schema`, `tools`). When
the connection it resolves to cannot do that, the use is flagged in
Settings and its `status()` says why.

**Keys.** A key is kept in a secret store of the `ai` plugin on this
device. It is never written to `settings.yaml`, never sent to the browser
and never handed to a consumer. A consumer can ask whether the model is
outside this device, to say so before sending. A key is kept under its
server's id together with what the server speaks and its address, and is
sent only there: the settings file can be written by other routes
(`PUT /api/state` patches any plugin's section), and a kept server
pointed at another address that way is asked without the key.

**An Anthropic server for an agent** (amended 2026-12-18). Claude Code
makes its own API calls, so it cannot be answered through `complete` and
`turn`; before this, the Claude plugin kept its own proxy address and token
beside Settings → AI. One exception to "never handed to a consumer" ends
that. A use may say what is done without a pick (`unpicked`): such a use
never follows the default or a fallback, only a connection picked for it,
and Settings → AI offers it only connections that meet its needs. For such
a use `access()` returns the picked endpoint's address, model and key; for
any other use, or with nothing picked, it returns null. The `anthropic`
need limits the pick to Anthropic API servers. So a key reaches a plugin
only when the user picked that server for that plugin's own use by name.
The Claude plugin declares `agent-claude.api` this way ("Claude Code's own
sign-in" without a pick) and passes the server to Claude Code at launch.

**Where it is off.** In the demo, the hosted app and the read-only site,
`status()` answers not ready with the reason, and no route writes.

**The contract**, as a sketch:

```ts
/** What a consumer asks the model for; listed in Settings → AI. */
interface AiUseSpec {
  /** `<plugin>.<use>`: "jira.chat", "import.propose". */
  id: string;
  /** The row's name in Settings → AI. */
  label: string;
  needs?: ("schema" | "tools" | "anthropic")[];
  /** Answered only by its own pick; this says what is done without one. */
  unpicked?: string;
}

interface AiService {
  /** Declare a use; disposing it takes the row out of Settings. */
  use(spec: AiUseSpec): AiHandle;
  /** What can answer: the agent adapter and the endpoint kinds add here. */
  connections: { add(backend: AiBackend): Disposer };
}

interface AiHandle {
  /** Whether a model answers this use now, which, and whether it is off this device. */
  status(): Promise<{ ready: boolean; reason?: string; label?: string; remote?: boolean }>;
  /** One answer, held to `schema` when one is given. */
  complete(req: {
    system: string;
    prompt: string;
    schema?: Record<string, unknown>;
    cwd?: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<{ text: string; structured?: unknown; isError: boolean }>;
  /** One chat turn: the words as they arrive, then the turn with the tools asked for. */
  turn(req: {
    system: string;
    messages: AiMessage[];
    tools: AiTool[];
    signal?: AbortSignal;
  }): AsyncGenerator<AiEvent>;
  /** For an `unpicked` use only: the server picked for it, with its key. */
  access(): Promise<{ baseUrl: string; model: string; key?: string; label: string } | null>;
  dispose(): void;
}
```

`AiMessage`, `AiTool` and `AiEvent` are the Jira plugin's `LlmMessage`,
`LlmTool` and `LlmEvent` under the service's name.

A consumer:

```ts
const chat = ctx.need("ai").use({ id: "jira.chat", label: "Jira chat", needs: ["tools"] });
ctx.effect(() => () => chat.dispose());
```

The browser half shares one model picker, so a dialog that lets the user
pick a model for its use shows the same field everywhere.

### 7. Order

The AI service is built first: it needs no kernel change and it removes
the duplication at once. The manifest fields and the waiting status follow.
The marketplace and gating parts wait for a plugin-provided service.

## Consequences

- Models, addresses and keys are set up once, in Settings → AI. The Jira
  and time-tracking plugins take over what they had saved, once, and then
  drop their own model settings and clients.
- Estimate stops being Claude-only: it follows the default like every other
  use.
- A model picked in a dialog is kept in the device's settings as that use's
  override, no longer in the browser's storage. The agent a browser still
  remembered becomes the default, once.
- The service gives one reason for "no model answers", shown in Settings →
  AI. The app's own callers still word their refusal themselves (the
  import's, the estimate's), as they did before step 1; a plugin can pass
  the service's reason on as it is.
- A new shared service, or a change to a contract's major, needs an app
  release, and consumers name it in `minAppVersion`. This is the cost of
  keeping contracts in the SDK.
- A value added to the SDK's exports reaches every plugin's bundle: a
  bundle names each export in a line at its top, and a name that is also a
  local in bundled code makes the build rename the local. `ai` did that to
  agent-claude, which had to be rebuilt and released again with no change
  of its own (see the plan, step 4). A new export gets a long name.
- The `ai` plugin becomes a single point: a fault in it reaches Import,
  Extract specs, Estimate, the Jira chat and time tracking together. Its
  tests carry that weight.
- A plugin's manifest can name a service no installed plugin provides. Until
  the marketplace part is built, the waiting status is the only help.

## Alternatives considered

**The AI service as a marketplace plugin.** It would be installed and
updated like Jira. The app's own Import and Extract specs would then depend
on an install, and dependency install in the marketplace would have to be
built before anything could rely on it. Rejected for the first service; the
design allows it for later ones.

**Agent sessions behind the same service.** The agent pane's sessions,
permissions and event log are a contract about twice the size of model
access, and no consumer needs both through one door. Rejected.

**One model for everything.** The simplest Settings page. Jira's chat needs
tool calls, which an agent's one-shot does not take, so either the chat or
the default would be wrong for some users. Rejected.

**Contracts shipped by the providing plugin.** A plugin could define a new
service without an app release. Consumers would then need the provider's
types as a package, and two plugins could disagree on a version with nobody
to settle it. Rejected while every shared service is one the app's own
features use too.

**The dependency layer first.** Manifest fields, switches and marketplace
installs before the AI service. Nothing would use them until a plugin
provides a service. Rejected in favour of the order above.
