// Automates specs/jira-integration/jira-plugin.feature.md through the Jira
// plugin's host half (src/plugins/builtin/jira): a token per Jira site kept
// on this device after Jira accepts it, the reader the app's Import from
// Jira/Wiki asks for an issue, and the plugin's switch — its routes and its
// reader are there only while it is on. Jira is a loopback stub answering as
// Server / Data Center does; the agent is a fake provider.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agents } from "../src/plugins/host/agents";
import type { OneShotRequest } from "../src/plugins/host/agents";
import { importReaders, syncPlugins } from "../src/plugins/host/loader";
import { issueText } from "../src/plugins/builtin/jira/server/issueText";
import { createJiraFileBackend, jiraToken, setJiraTokenBackend } from "../src/plugins/builtin/jira/server/tokens";
import { handleApi, reloader } from "../src/server/api";
import { createFeature } from "../src/server/features";
import { JIRA_OFF } from "../src/server/jiraWikiImport";
import { readState, writeState } from "../src/server/state";
import { fakeProvider } from "./helpers/fakeAgent";

const GOOD = "pat-good";
const NOBODY = "pat-nobody";

let server: ReturnType<typeof Bun.serve>;
let site: string;
let seen: { method: string; path: string; auth: string | null }[];

const problem = (status: number, message: string) => Response.json({ errorMessages: [message] }, { status });

const issue = (key: string) => ({
  key,
  fields: {
    summary: `${key} summary`,
    issuetype: { name: "Story" },
    status: { name: "Open" },
    labels: ["quotes"],
    subtasks: [{ key: `${key}-sub`, fields: { summary: "Sub-task summary" } }],
    customfield_10100: "raw acceptance",
    comment: { comments: [{ author: { name: "pat", displayName: "Pat Example" }, body: "raw comment" }] },
  },
  renderedFields: {
    description: "<p>The <b>description</b> of the issue.</p>",
    customfield_10100: "<ul><li>Acceptance one</li></ul>",
    customfield_10200: "2026-10-29",
    comment: {
      comments: [{ author: { name: "pat", displayName: "Pat Example" }, body: "<p>A rendered comment.</p>" }],
    },
  },
  names: { customfield_10100: "Acceptance Criteria", customfield_10200: "Target date" },
});

function stub(): string {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization");
      seen.push({ method: req.method, path: url.pathname + url.search, auth });
      if (url.pathname === "/rest/api/2/myself") {
        if (auth === `Bearer ${NOBODY}`) return Response.json({ displayName: "" });
        if (auth !== `Bearer ${GOOD}`) return problem(401, "Unauthorized");
        return Response.json({ name: "dvydra", key: "dvydra", displayName: "David V" });
      }
      if (auth !== `Bearer ${GOOD}`) return problem(401, "Unauthorized");
      const key = url.pathname.match(/^\/rest\/api\/2\/issue\/([A-Z]+-\d+)$/)?.[1];
      if (key) {
        if (key === "ABC-404") return problem(404, "Issue Does Not Exist");
        return Response.json(issue(key));
      }
      return problem(404, "Not found");
    },
  });
  return `http://127.0.0.1:${server.port}`;
}

let root: string;
let home: string;
let data: string;
const realRoot = process.env.SPECDRIVEN_ROOT;
const realHome = process.env.SPECDRIVEN_HOME;
const realHosted = process.env.SPECDRIVEN_HOSTED;
const realDemo = process.env.DEMO_MODE;

/** Jira on or off, the way the settings file's old switch — and so the plugin's — says. */
const jiraOn = (on: boolean) => syncPlugins({ jiraEnabled: on });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "specdriven-jira-plugin-"));
  home = await mkdtemp(join(tmpdir(), "specdriven-jira-plugin-home-"));
  process.env.SPECDRIVEN_ROOT = root;
  process.env.SPECDRIVEN_HOME = home;
  delete process.env.DEMO_MODE;
  delete process.env.SPECDRIVEN_HOSTED;
  setJiraTokenBackend(createJiraFileBackend(join(home, "jira-tokens.json")));
  data = join(root, "data");
  await createFeature(data, "Seed");
  // Jira's routes and reader are its plugin's, mounted while its switch is
  // on: the server mounts it from the settings at startup; a state written
  // behind its back is followed by hand here.
  await writeState({ dataRepo: data, jiraEnabled: true }, root);
  await jiraOn(true);
  seen = [];
  site = stub();
});

afterEach(async () => {
  reloader.stop();
  server.stop(true);
  await jiraOn(false);
  setJiraTokenBackend(createJiraFileBackend());
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  for (const [name, value] of [
    ["SPECDRIVEN_ROOT", realRoot],
    ["SPECDRIVEN_HOME", realHome],
    ["SPECDRIVEN_HOSTED", realHosted],
    ["DEMO_MODE", realDemo],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const request = (method: string, path: string, body?: unknown) =>
  handleApi(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const call = async (method: string, path: string, body?: unknown) => {
  const res = (await request(method, path, body))!;
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const saveToken = (token = GOOD, base = site) => call("POST", "/api/jira/tokens", { base, token });
const issueUrl = (key: string) => `${site}/browse/${key}`;
const refTo = (key: string) => ({ url: issueUrl(key), base: site, key });

/** What a refusal carried: the status the import answers with, and the sentence. */
async function refusal(run: Promise<unknown>): Promise<{ status?: number; message: string }> {
  try {
    await run;
  } catch (e) {
    return { status: (e as { status?: number }).status, message: (e as Error).message };
  }
  throw new Error("nothing was refused");
}

describe("a Jira token", () => {
  test("a token Jira accepts is kept, owner-only, and listed without the token", async () => {
    const res = await saveToken();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ base: site, user: "David V" });
    expect(seen.map((s) => s.path)).toEqual(["/rest/api/2/myself"]);
    expect((await jiraToken(site))?.token).toBe(GOOD);
    const mode = (await stat(join(home, "jira-tokens.json"))).mode & 0o777;
    expect(mode).toBe(0o600);
    const list = await call("GET", "/api/jira/tokens");
    expect(list.body).toEqual({ tokens: [{ base: site, user: "David V" }] });
    expect(JSON.stringify(list.body)).not.toContain(GOOD);
  });

  test("a token Jira refuses, or that names nobody, is not kept", async () => {
    const refused = await saveToken("pat-wrong");
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/did not accept this token/);
    const nobody = await saveToken(NOBODY);
    expect(nobody.status).toBe(400);
    expect(nobody.body.error).toMatch(/did not accept this token/);
    expect(await jiraToken(site)).toBeNull();
  });

  test("a blank token or a url that is no site is refused before Jira is asked", async () => {
    expect((await saveToken("   ")).status).toBe(400);
    expect((await saveToken(GOOD, "not a url")).status).toBe(400);
    expect(seen).toEqual([]);
  });

  test("a site named by one of its issue urls is kept as the site", async () => {
    const res = await saveToken(GOOD, issueUrl("ABC-1"));
    expect(res.body).toEqual({ base: site, user: "David V" });
    expect((await jiraToken(site))?.token).toBe(GOOD);
  });

  test("a saved token replaces the site's last one, and can be removed", async () => {
    await saveToken();
    await saveToken(GOOD);
    expect((await call("GET", "/api/jira/tokens")).body.tokens).toHaveLength(1);
    const gone = await call("DELETE", "/api/jira/tokens", { base: site });
    expect(gone.body).toEqual({ tokens: [] });
    expect(await jiraToken(site)).toBeNull();
  });

  test("a token saved while Jira was built in is still listed", async () => {
    // The file the app kept before the plugin did: same name, same place.
    setJiraTokenBackend(createJiraFileBackend());
    const file = join(home, "jira-tokens.json");
    await writeFile(file, JSON.stringify([{ base: "https://jira.acme.com", token: "pat-earlier", user: "Ada" }]));
    await chmod(file, 0o600);
    const list = await call("GET", "/api/jira/tokens");
    expect(list.body).toEqual({ tokens: [{ base: "https://jira.acme.com", user: "Ada" }] });
    expect((await jiraToken("https://jira.acme.com/browse/ABC-1"))?.token).toBe("pat-earlier");
  });
});

describe("the reader the import asks", () => {
  const reader = () => importReaders.get("jira")!;

  test("an issue with only a summary is one line, and each part it has is named in turn", () => {
    const bare = { key: "ABC-7", url: "u", summary: "Quote a policy", type: "", status: "", labels: [], descriptionHtml: " ", fields: [], comments: [], subtasks: [] };
    expect(issueText(bare)).toBe("Summary: Quote a policy");
    expect(
      issueText({
        ...bare,
        type: "Story",
        labels: ["quotes", "pricing"],
        descriptionHtml: "<p>A <b>price</b> is shown.</p>",
        fields: [{ name: "Acceptance Criteria", html: "<ul><li>One</li></ul>" }],
        subtasks: [{ key: "ABC-8", summary: "" }],
        comments: [{ author: "", html: "<p>No author.</p>" }, { author: "Pat", html: "<p>Agreed.</p>" }],
      }),
    ).toBe(
      [
        "Summary: Quote a policy",
        "Type: Story · Labels: quotes, pricing",
        "Description:\nA **price** is shown.",
        "Acceptance Criteria:\n- One",
        "Sub-tasks:\n- ABC-8",
        "Comments:\nNo author.\n\nPat: Agreed.",
      ].join("\n\n"),
    );
  });

  test("names the sites with a token, and reads an issue as markdown", async () => {
    expect(await reader().sites()).toEqual([]);
    await saveToken();
    expect(await reader().sites()).toEqual([{ base: site }]);
    seen = [];
    const read = await reader().read(refTo("ABC-1"));
    expect(seen.map((s) => s.path)).toEqual(["/rest/api/2/issue/ABC-1?expand=renderedFields,names"]);
    expect(seen[0]!.auth).toBe(`Bearer ${GOOD}`);
    expect(read.url).toBe(issueUrl("ABC-1"));
    expect(read.title).toBe("ABC-1");
    expect(read.text).toContain("Summary: ABC-1 summary");
    expect(read.text).toContain("Type: Story · Status: Open · Labels: quotes");
    expect(read.text).toContain("Description:\nThe **description** of the issue.");
    expect(read.text).toContain("Acceptance Criteria:\n- Acceptance one");
    expect(read.text).not.toContain("Target date");
    expect(read.text).toContain("Sub-tasks:\n- ABC-1-sub Sub-task summary");
    expect(read.text).toContain("Comments:\nPat Example: A rendered comment.");
    expect(read.text).not.toContain("raw comment");
  });

  test("a site without a token, and an issue Jira does not have, say so with the status to answer", async () => {
    const noToken = await refusal(reader().read(refTo("ABC-1")));
    expect(noToken.status).toBe(401);
    expect(noToken.message).toBe(`No Jira token for ${site} — add one in Settings → Jira.`);
    expect(seen).toEqual([]);
    await saveToken();
    const missing = await refusal(reader().read(refTo("ABC-404")));
    expect(missing.status).toBe(404);
    expect(missing.message).toMatch(/no such issue/);
  });

  test("an import reads its Jira issues through the plugin", async () => {
    const asked: OneShotRequest[] = [];
    const answer = { title: "Quote Policy", scenarios: [{ name: "Basic quote", body: "- Then: a quote", sources: ["ABC-1"] }], more: [] };
    const dispose = agents.register(
      fakeProvider({
        id: "claude",
        label: "Claude",
        rank: 10,
        capabilities: { oneShot: true },
        oneShot: async (req) => {
          asked.push(req);
          return { text: JSON.stringify(answer), structured: answer, isError: false };
        },
      }).provider,
    );
    try {
      await saveToken();
      const res = await call("POST", "/api/import/propose", { sources: [issueUrl("ABC-1")] });
      expect(res.status).toBe(200);
      expect(res.body.sources).toEqual([{ kind: "jira", url: issueUrl("ABC-1"), title: "ABC-1" }]);
      expect(asked[0]!.prompt).toContain("### Source 1: Jira issue ABC-1");
      expect(asked[0]!.prompt).toContain("Acceptance Criteria:\n- Acceptance one");
      expect((await call("GET", "/api/import/sites")).body).toEqual({ jira: [{ base: site }] });
    } finally {
      dispose();
    }
  });
});

describe("Jira is on while the plugin is on", () => {
  test("its routes and its reader are there while it is on, and gone while it is off", async () => {
    expect(await request("GET", "/api/jira/tokens")).not.toBeNull();
    expect(importReaders.kinds()).toContain("jira");
    await jiraOn(false);
    for (const method of ["GET", "POST", "DELETE"]) {
      expect(await request(method, "/api/jira/tokens", {})).toBeNull();
    }
    expect(importReaders.get("jira")).toBeNull();
    const refused = await call("POST", "/api/import/propose", { sources: [issueUrl("ABC-1")] });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe(JIRA_OFF);
    expect(JIRA_OFF).toBe("Jira is off; turn on the Jira plugin in Settings → Plugins.");
    expect((await call("GET", "/api/import/sites")).body).toEqual({});
  });

  test("the tokens a site has are kept while it is off", async () => {
    await saveToken();
    await jiraOn(false);
    expect((await jiraToken(site))?.token).toBe(GOOD);
    await jiraOn(true);
    expect((await call("GET", "/api/jira/tokens")).body).toEqual({ tokens: [{ base: site, user: "David V" }] });
  });

  test("the switch Settings → Jira had is the plugin's, on or off, and never a key in the settings file", async () => {
    // A fresh device: no switch, the plugin off.
    await writeState({ dataRepo: data }, root);
    await syncPlugins({});
    expect(importReaders.get("jira")).toBeNull();

    const on = await call("PUT", "/api/state", { jiraEnabled: true });
    expect(on.status).toBe(200);
    expect(on.body.jiraEnabled).toBe(true);
    expect(on.body.importKinds).toEqual(["jira"]);
    expect((on.body.plugins as { id: string; enabled: boolean }[]).find((p) => p.id === "jira")?.enabled).toBe(true);
    expect((await readState(root)).jiraEnabled).toBeUndefined();
    expect(await request("GET", "/api/jira/tokens")).not.toBeNull();

    const off = await call("PUT", "/api/state", { jiraEnabled: false });
    expect(off.body.jiraEnabled).toBe(false);
    expect(off.body.importKinds).toEqual([]);
    expect((await readState(root)).jiraEnabled).toBeUndefined();
    expect(await request("GET", "/api/jira/tokens")).toBeNull();

    expect((await call("PUT", "/api/state", { jiraEnabled: "yes" })).status).toBe(400);
  });

  test("a settings file from before the plugin, with Jira on, has the plugin on", async () => {
    await jiraOn(false);
    await writeState({ dataRepo: data, jiraEnabled: true }, root);
    const state = await call("GET", "/api/state");
    expect(state.body.jiraEnabled).toBe(true);
    expect(state.body.importKinds).toEqual(["jira"]);
    expect(await request("GET", "/api/jira/tokens")).not.toBeNull();
  });
});

describe("where there is no device", () => {
  test("the hosted app refuses the token routes and reads no Jira", async () => {
    await jiraOn(false);
    process.env.SPECDRIVEN_HOSTED = "1";
    await jiraOn(true);
    for (const method of ["GET", "POST", "DELETE"]) {
      expect((await call(method, "/api/jira/tokens", {})).status).toBe(403);
    }
    expect(importReaders.get("jira")).toBeNull();
    expect(seen).toEqual([]);
  });

  test("the demo reads no Jira", async () => {
    await jiraOn(false);
    process.env.DEMO_MODE = "1";
    await jiraOn(true);
    expect(importReaders.get("jira")).toBeNull();
  });
});
