// The AI service in the browser (specs/agents/ai-service.feature.md):
// Settings → AI — the default and a row for each use — and the agent and
// model fields of the dialogs that ask a model, which start on what
// Settings keeps and keep a change there. The markup is read statically
// where that is enough; a menu's change needs a DOM, borrowed the way
// tests/agentModelsSettings.test.tsx borrows one.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MutationObserver",
  "FocusEvent",
  "KeyboardEvent",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const saved = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | undefined;
const realFetch = globalThis.fetch;

beforeAll(() => {
  happyWindow = new Window({ url: "http://localhost/" });
  const w = happyWindow as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : (w[key] ?? w.window);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
  saved.clear();
  await happyWindow?.happyDOM.close();
});

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentDescriptor } from "../src/server/agentTypes";
import type { AiDescription, AiEndpointInfo, AiPatch } from "../src/server/aiTypes";
import { AiPicker, connectionLabel } from "../src/frontend/AiPicker";
import { ExtractSpecsDialog, type ExtractAnalysis } from "../src/frontend/ExtractSpecsDialog";
import { ModelSelect } from "../src/frontend/AgentModels";
import { aiStore, keptPick, useAgentPick, useAi } from "../src/frontend/ai";
import { agentChat } from "../src/frontend/agentChat";
import {
  AiServers,
  AiSettings,
  addressNote,
  answeredBy,
  offeredFor,
  hasUseProblem,
  firstThatAnswers,
  followsDefault,
  serverLine,
} from "../src/plugins/builtin/ai/client";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const noop = () => {};

function agent(id: string, label: string): AgentDescriptor {
  return {
    id,
    label,
    description: "",
    available: true,
    missingMessage: `${id} not found`,
    plugin: `agent-${id}`,
    capabilities: {
      permissionModes: ["default"],
      canInterrupt: true,
      canChangeModeMidSession: true,
      hasAccount: false,
      rememberPermissions: "session",
      oneShot: true,
    },
    defaultPermissionMode: "default",
    rank: 10,
  };
}

const TWO = [agent("claude", "Claude"), agent("codex", "Codex")];

const connection = (id: string, label: string, available = true) => ({
  id: `agent:${id}`,
  label,
  kind: "agent" as const,
  agent: id,
  available,
  capabilities: { schema: true, tools: false, anthropic: false },
});

/** What `GET /api/ai` answers on a machine with two agents. */
function described(over: Partial<AiDescription> = {}): AiDescription {
  return {
    connections: [connection("claude", "Claude"), connection("codex", "Codex")],
    endpoints: [],
    default: null,
    uses: [
      { id: "tasks.estimate", label: "Estimate a task", needs: [], override: null, resolved: { connection: "agent:claude", label: "Claude" } },
      { id: "import.propose", label: "Import from Jira/Wiki", needs: [], override: null, resolved: { connection: "agent:claude", label: "Claude" } },
    ],
    ...over,
  };
}

afterEach(() => {
  aiStore.set(null);
  agentChat.setChoices("claude", undefined);
  agentChat.setChoices("codex", undefined);
  globalThis.fetch = realFetch;
});

describe("Settings → AI", () => {
  test("the section lists the default and a row for each use with what answers it", () => {
    aiStore.set(
      described({
        default: { connection: "agent:codex" },
        uses: [
          {
            id: "tasks.estimate",
            label: "Estimate a task",
            needs: [],
            override: null,
            resolved: { connection: "agent:codex", label: "Codex" },
          },
          {
            id: "import.propose",
            label: "Import from Jira/Wiki",
            needs: [],
            override: { connection: "agent:claude", model: "claude-sonnet-5-5" },
            resolved: { connection: "agent:claude", label: "Claude", model: "claude-sonnet-5-5" },
          },
          {
            id: "jira.chat",
            label: "Jira chat",
            needs: ["tools"],
            override: null,
            resolved: null,
            problem: "No model set up here takes tools — Jira chat needs one that does",
          },
        ],
      }),
    );
    const markup = html(<AiSettings settings={{}} />);
    // The default's menu: nothing picked would be the first that answers.
    expect(markup).toContain('aria-label="Default — answered by"');
    expect(markup).toContain('<option value="">First that answers (Claude)</option>');
    expect(markup).toContain('<option value="agent:codex" selected="">Codex</option>');
    // A use that follows the default says who that is, in its menu and under its name.
    expect(markup).toContain('data-use="tasks.estimate"');
    expect(markup).toContain('<option value="" selected="">Default (Codex)</option>');
    expect(markup).toContain("Answered by Codex");
    // A use with a pick of its own shows it, with its model.
    expect(markup).toContain('aria-label="Import from Jira/Wiki — answered by"');
    expect(markup).toContain("Answered by Claude · claude-sonnet-5-5");
    expect(markup).toContain('aria-label="Import from Jira/Wiki — model"');
    expect(markup).toContain('<option value="claude-sonnet-5-5" selected="">claude-sonnet-5-5</option>');
    // A use nothing answers says why, marked as a problem.
    expect(markup).toContain('<span class="settings-row-hint ai-use-problem">No model set up here takes tools — Jira chat needs one that does</span>');
  });

  test("the section says so where nothing answers, where the service is off, and while it loads", () => {
    expect(html(<AiSettings settings={{}} />)).toContain("Loading…");
    aiStore.set(described({ connections: [], uses: [] }));
    expect(html(<AiSettings settings={{}} />)).toContain("install an agent plugin such as Claude or Codex");
    aiStore.set(described({ off: "This is not available in the hosted app" }));
    const off = html(<AiSettings settings={{}} />);
    expect(off).toContain("This is not available in the hosted app.");
    expect(off).not.toContain("<select");
  });

  test("a row's words name who answers, the default and the first that answers", () => {
    expect(answeredBy({ resolved: { connection: "agent:claude", label: "Claude" } })).toBe("Answered by Claude");
    expect(answeredBy({ resolved: null, problem: "Claude takes no tools" })).toBe("Claude takes no tools");
    expect(answeredBy({ resolved: null })).toBe("No model answers this");
    const none = described({ connections: [connection("claude", "Claude", false)] });
    expect(firstThatAnswers(none)).toBe("First that answers");
    expect(followsDefault(none)).toBe("Default");
    expect(followsDefault(described())).toBe("Default (Claude)");
    expect(followsDefault(described({ default: { connection: "agent:codex" } }))).toBe("Default (Codex)");
    expect(connectionLabel(connection("codex", "Codex", false))).toBe("Codex — not available");
  });

  test("a use answered only by its own pick says what is done without one, and offers only what can answer it", () => {
    const unset = { resolved: null, unpicked: "Claude Code's own sign-in" };
    expect(answeredBy(unset)).toBe("Not set — Claude Code's own sign-in");
    expect(hasUseProblem(unset)).toBe(false);
    expect(hasUseProblem({ resolved: null, problem: "Codex is no Anthropic API server" })).toBe(true);
    const proxy = { id: "endpoint:proxy", label: "Proxy", kind: "endpoint" as const, available: true, capabilities: { schema: true, tools: true, anthropic: true } };
    const all = [connection("claude", "Claude", true), connection("codex", "Codex", true), proxy];
    const code = { needs: ["anthropic" as const], unpicked: "Claude Code's own sign-in", override: null };
    expect(offeredFor(code, all).map((c) => c.id)).toEqual(["endpoint:proxy"]);
    // The pick kept stays on offer, whatever it is, so the menu shows it.
    expect(offeredFor({ ...code, override: { connection: "agent:codex" } }, all).map((c) => c.id)).toEqual(["agent:codex", "endpoint:proxy"]);
    // A use that follows the default offers every connection, as before.
    expect(offeredFor({ needs: ["tools"], override: null }, all)).toHaveLength(3);
  });

  test("a pick whose connection is gone stays on show, and a model is offered for an agent only once it is picked", () => {
    const one = [connection("claude", "Claude")];
    const gone = html(
      <AiPicker connections={one} value={{ connection: "agent:pi" }} inherit="Default" label="Jira chat" onChange={noop} />,
    );
    expect(gone).toContain('<option value="agent:pi" selected="">agent:pi — not installed</option>');
    expect(gone).not.toContain("Jira chat — model");
    const unpicked = html(<AiPicker connections={one} value={null} inherit="Default (Claude)" label="Jira chat" onChange={noop} />);
    expect(unpicked).toContain('<option value="" selected="">Default (Claude)</option>');
    expect(unpicked).not.toContain("Jira chat — model");
    // The agent's own list in the specifications folder, where its plugin offers none.
    const listed = html(
      <AiPicker
        connections={one}
        value={{ connection: "agent:claude" }}
        inherit="Default"
        label="Jira chat"
        agentModels={{ claude: ["opus", "sonnet"] }}
        onChange={noop}
      />,
    );
    expect(listed).toContain('aria-label="Jira chat — model"');
    expect(listed).toContain('<option value="opus" selected="">opus</option>');
  });
});

const LM: AiEndpointInfo = {
  id: "endpoint:ab12cd34",
  kind: "openai",
  baseUrl: "http://localhost:1234/v1",
  model: "qwen3",
  label: "qwen3 (localhost:1234)",
  hasKey: false,
  remote: false,
};
const OPUS: AiEndpointInfo = {
  id: "endpoint:ef56ab78",
  kind: "anthropic",
  baseUrl: "https://api.anthropic.com",
  model: "claude-opus-5-5",
  label: "Opus",
  hasKey: true,
  remote: true,
};

describe("the models' own servers in Settings → AI", () => {
  test("a kept server says what it speaks, where it is and whether a key is held, never the key", () => {
    expect(serverLine(LM)).toBe("OpenAI-compatible · http://localhost:1234/v1 · qwen3 · no key · on this device");
    expect(serverLine(OPUS)).toBe(
      "Anthropic API · https://api.anthropic.com · claude-opus-5-5 · key kept on this device · outside this device",
    );
    const page = html(<AiServers endpoints={[LM, OPUS]} />);
    expect(page).toContain('aria-label="Check qwen3 (localhost:1234)"');
    expect(page).toContain('aria-label="Remove Opus"');
    // The key field is a password field and starts empty.
    expect(page).toMatch(/<input type="password" aria-label="Server key" autoComplete="off" value=""\/>/);
  });

  test("the form says whether what a use asks would leave this device", () => {
    expect(addressNote("openai", "http://localhost:1234/v1")).toBe("This server is on this device: nothing a use asks leaves it.");
    expect(addressNote("openai", "https://llm.example.com/v1")).toBe(
      "This server is outside this device: what a use asks is sent to it.",
    );
    expect(addressNote("anthropic", "")).toBe("This server is outside this device: what a use asks is sent to it.");
    expect(addressNote("openai", "localhost:1234")).toBe("An http or https address is needed.");
    // With nothing typed the form shows LM Studio's own address.
    expect(html(<AiServers endpoints={[]} />)).toContain('placeholder="http://localhost:1234/v1"');
  });

  test("with no agent installed the section still offers to add a server", () => {
    const page = html(<AiSettingsWith now={described({ connections: [], uses: [] })} />);
    expect(page).toContain("or add a model&#x27;s own server below");
    expect(page).toContain('aria-label="Add a server"');
  });
});

/** Settings → AI over a description already held, for the static renders. */
function AiSettingsWith({ now }: { now: AiDescription }) {
  aiStore.set(now);
  return <AiSettings settings={{}} />;
}

/**
 * The two fields a dialog that asks a model shows, as a plugin's dialog
 * builds them from what the SDK gives it — the import-specs plugin's import.
 */
function AskFields() {
  const { choices, chosen, offered, menu, model, chooseAgent, chooseModel } = useAgentPick("import.propose", TWO);
  return (
    <>
      <select aria-label="Analyze with" value={chosen?.id ?? ""} onChange={(e) => chooseAgent(e.target.value)}>
        {choices.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </select>
      <ModelSelect ariaLabel="Model" models={menu} value={model} fallback={offered?.model ?? null} onChange={chooseModel} />
    </>
  );
}

describe("a dialog that asks a model", () => {
  const importDialog = () => html(<AskFields />);

  test("the dialog starts on the agent and model Settings → AI keeps for its use", () => {
    aiStore.set(
      described({
        default: { connection: "agent:claude" },
        uses: [
          {
            id: "import.propose",
            label: "Import from Jira/Wiki",
            needs: [],
            override: { connection: "agent:codex", model: "gpt-5.5" },
            resolved: { connection: "agent:codex", label: "Codex", model: "gpt-5.5" },
          },
        ],
      }),
    );
    const markup = importDialog();
    expect(markup).toContain('<option value="codex" selected="">Codex</option>');
    expect(markup).toContain('<option value="gpt-5.5" selected="">gpt-5.5</option>');
  });

  test("a dialog whose use has no pick of its own starts on the default", () => {
    aiStore.set(described({ default: { connection: "agent:codex", model: "gpt-5.5" } }));
    expect(importDialog()).toContain('<option value="codex" selected="">Codex</option>');
    expect(keptPick(aiStore.get(), "import.propose")).toEqual({ connection: "agent:codex", model: "gpt-5.5" });
    // Nothing kept, or an agent that is not offered here any more: the first.
    aiStore.set(described());
    expect(importDialog()).toContain('<option value="claude" selected="">Claude</option>');
    expect(keptPick(aiStore.get(), "import.propose")).toBeNull();
    aiStore.set(described({ default: { connection: "agent:pi" } }));
    expect(importDialog()).toContain('<option value="claude" selected="">Claude</option>');
  });
});

// --- With a DOM: a menu's change goes to the service's route ---------------------

/** The requests the page made of the service, and what the route would answer. */
function serve(now: AiDescription): { puts: AiPatch[]; gets: number } {
  const seen = { puts: [] as AiPatch[], gets: 0 };
  let current = now;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith("/api/ai")) return Response.json({ error: "not here" }, { status: 404 });
    if ((init?.method ?? "GET") === "GET") {
      seen.gets += 1;
      return Response.json(current);
    }
    const patch = JSON.parse(String(init!.body)) as AiPatch;
    seen.puts.push(patch);
    current = {
      ...current,
      ...(patch.default !== undefined ? { default: patch.default } : {}),
      uses: current.uses.map((u) => (patch.uses && u.id in patch.uses ? { ...u, override: patch.uses[u.id] ?? null } : u)),
    };
    return Response.json(current);
  }) as unknown as typeof fetch;
  return seen;
}

async function mount(el: React.ReactElement): Promise<{ host: HTMLElement; unmount: () => Promise<void> }> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  return {
    host,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

// React's onChange under happy-dom: focus, the prototype setter, then keyup.
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    el.focus();
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new window.KeyboardEvent("keyup", { key: "a", bubbles: true }) as unknown as Event);
  });

async function choose(host: HTMLElement, label: string, value: string): Promise<void> {
  const select = host.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement | null;
  if (!select) throw new Error(`no menu named ${label}`);
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
  });
}

const selected = (host: HTMLElement, label: string) =>
  (host.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement | null)?.value;

describe("with a DOM", () => {
  test("a menu in Settings → AI keeps its pick through the route, and null goes back to the default", async () => {
    const seen = serve(described());
    const page = await mount(<AiSettings settings={{}} />);
    try {
      expect(seen.gets).toBe(1);
      await choose(page.host, "Default — answered by", "agent:codex");
      await choose(page.host, "Import from Jira/Wiki — answered by", "agent:claude");
      await choose(page.host, "Import from Jira/Wiki — answered by", "");
      expect(seen.puts).toEqual([
        { default: { connection: "agent:codex" } },
        { uses: { "import.propose": { connection: "agent:claude" } } },
        { uses: { "import.propose": null } },
      ]);
      // The page shows what the route answered.
      expect(selected(page.host, "Default — answered by")).toBe("agent:codex");
      expect(aiStore.get()?.default).toEqual({ connection: "agent:codex" });
    } finally {
      await page.unmount();
    }
  });

  test("a plugin's own field asks the service once as it mounts and follows a change made elsewhere", async () => {
    // What a plugin shows through `useAi` (@specdriven/client): who answers its use right now.
    const Shown = () => {
      const now = useAi();
      const use = now?.uses.find((u) => u.id === "import.propose");
      return <p>{now ? (use?.resolved?.label ?? use?.problem ?? "no such use") : "asking"}</p>;
    };
    const seen = serve(described());
    const before = html(<Shown />);
    const page = await mount(<Shown />);
    try {
      expect(before).toBe("<p>asking</p>");
      expect(seen.gets).toBe(1);
      expect(page.host.textContent).toBe("Claude");
      // Settings → AI, open beside it, keeps another pick: the field says so with no reload.
      const codex = { connection: "agent:codex", label: "Codex" };
      await act(async () => aiStore.set(described({ uses: described().uses.map((u) => ({ ...u, resolved: codex })) })));
      expect(page.host.textContent).toBe("Codex");
      expect(seen.gets).toBe(1);
    } finally {
      await page.unmount();
    }
  });

  test("a server is added with its key from the form, checked and removed through the routes", async () => {
    const calls: { method: string; url: string; body: unknown }[] = [];
    let endpoints: AiEndpointInfo[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      if (method !== "GET") calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url === "/api/ai/models") return Response.json({ models: ["qwen3", "gemma"] });
      if (url.endsWith("/check")) return Response.json({ ok: false, message: "qwen3 answered in words where it was to call a tool" });
      if (url === "/api/ai/endpoints") endpoints = [LM];
      if (method === "DELETE") endpoints = [];
      return Response.json(described({ endpoints }));
    }) as unknown as typeof fetch;
    const page = await mount(<AiSettings settings={{}} />);
    const field = (label: string) => page.host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
    const press = async (label: string) => {
      const button = [...page.host.querySelectorAll("button")].find(
        (b) => b.textContent === label || b.getAttribute("aria-label") === label,
      );
      if (!button) throw new Error(`no button ${label}`);
      await act(async () => button.click());
      await act(async () => {});
    };
    try {
      // The server lists its models; the first becomes the model's name.
      await type(field("Server key"), "sk-local");
      await press("List models");
      expect(calls[0]).toEqual({ method: "POST", url: "/api/ai/models", body: { kind: "openai", baseUrl: "http://localhost:1234/v1", key: "sk-local" } });
      expect(field("Model name").value).toBe("qwen3");
      expect(page.host.textContent).toContain("The server lists 2 models.");

      await press("Add");
      expect(calls[1]).toEqual({
        method: "POST",
        url: "/api/ai/endpoints",
        body: { kind: "openai", baseUrl: "http://localhost:1234/v1", model: "qwen3", key: "sk-local" },
      });
      // Kept: listed, the key field emptied, and offered in the menus above.
      expect(page.host.querySelector('[data-endpoint="endpoint:ab12cd34"]')?.textContent).toContain("qwen3 (localhost:1234)");
      expect(field("Server key").value).toBe("");
      expect(page.host.textContent).not.toContain("sk-local");

      await press("Check qwen3 (localhost:1234)");
      expect(calls[2]).toMatchObject({ method: "POST", url: "/api/ai/endpoints/endpoint%3Aab12cd34/check" });
      expect(page.host.querySelector(".ai-use-problem")?.textContent).toBe("qwen3 answered in words where it was to call a tool");

      await press("Remove qwen3 (localhost:1234)");
      expect(calls[3]).toMatchObject({ method: "DELETE", url: "/api/ai/endpoints/endpoint%3Aab12cd34" });
      expect(page.host.querySelector("[data-endpoint]")).toBeNull();
    } finally {
      await page.unmount();
    }
  });

  test("a refused pick is said under the rows in the route's words", async () => {
    aiStore.set(described());
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
      (init?.method ?? "GET") === "GET"
        ? Response.json(described())
        : Response.json({ error: "No such connection: agent:codex" }, { status: 400 })) as unknown as typeof fetch;
    const page = await mount(<AiSettings settings={{}} />);
    try {
      await choose(page.host, "Default — answered by", "agent:codex");
      expect(page.host.querySelector(".error")?.textContent).toBe("No such connection: agent:codex");
    } finally {
      await page.unmount();
    }
  });

  test("an agent picked in a dialog is kept for the dialog's use, not in the browser", async () => {
    const seen = serve(described());
    const page = await mount(<AskFields />);
    try {
      await choose(page.host, "Analyze with", "codex");
      expect(seen.puts).toEqual([{ uses: { "import.propose": { connection: "agent:codex" } } }]);
      expect(selected(page.host, "Analyze with")).toBe("codex");
      expect(window.localStorage.getItem("specdriven.importAgent")).toBeNull();
    } finally {
      await page.unmount();
    }
  });

  test("the extract dialog's agent answers the drafting, the regrouping and the linking", async () => {
    const seen = serve(described());
    const analysis: ExtractAnalysis = {
      codeDir: "/work/shop",
      proposal: {
        project: "shop",
        languages: ["TypeScript"],
        folders: [
          { id: "web", folder: "web", name: "Web", description: "", languages: ["TypeScript"], modules: ["web"], files: 3, tests: 0, children: [] },
        ],
        sourceFiles: 3,
        skipped: [],
        truncated: false,
      } as unknown as ExtractAnalysis["proposal"],
      name: "specs-shop",
      target: "/work/specs-shop",
      targetState: "free",
      specsLink: "missing",
    };
    const page = await mount(
      <ExtractSpecsDialog agents={TWO} initialAnalysis={analysis} initialStep="repo" onCreated={noop} onClose={noop} />,
    );
    try {
      await choose(page.host, "Draft specs with", "codex");
      const pick = { connection: "agent:codex" };
      expect(seen.puts).toEqual([{ uses: { "extract.draft": pick, "extract.refine": pick, "extract.link": pick } }]);
    } finally {
      await page.unmount();
    }
  });

  test("an agent the browser remembered becomes the default once, and is forgotten there", async () => {
    window.localStorage.setItem("specdriven.importAgent", "codex");
    Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
    const seen = serve(described());
    function Fields() {
      const pick = useAgentPick("import.propose", TWO);
      return <output>{pick.chosen?.id}</output>;
    }
    const page = await mount(<Fields />);
    try {
      expect(seen.puts).toEqual([{ default: { connection: "agent:codex" } }]);
      expect(window.localStorage.getItem("specdriven.importAgent")).toBeNull();
      expect(page.host.textContent).toBe("codex");
    } finally {
      await page.unmount();
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
    // With a default already set the old memory is dropped, and changes nothing.
    window.localStorage.setItem("specdriven.importAgent", "codex");
    Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
    const again = serve(described({ default: { connection: "agent:claude" } }));
    const second = await mount(<Fields />);
    try {
      expect(again.puts).toEqual([]);
      expect(window.localStorage.getItem("specdriven.importAgent")).toBeNull();
      expect(second.host.textContent).toBe("claude");
    } finally {
      await second.unmount();
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
