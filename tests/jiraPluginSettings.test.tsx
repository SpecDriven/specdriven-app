// The Jira plugin's browser half (specs/jira-integration/jira-plugin
// .feature.md "Jira is on while the plugin is on", "Saved sites are listed,
// never their tokens"): Settings → Jira is the plugin's section, there while
// the plugin is on and never in the demo or the hosted app; the token form
// as static markup.

import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { builtinClientPlugins } from "../src/plugins/builtin/client";
import jiraClient from "../src/plugins/builtin/jira/client";
import { syncClientPlugins } from "../src/plugins/client/loader";
import { CORE_SETTINGS_ORDER, sectionsAfter, settingsSections, visibleSettingsSections } from "../src/plugins/client/settings";
import { DEFAULT_JIRA_PAUSE_SECONDS, JiraPause, fetchJiraPause, saveJiraPause } from "../src/plugins/builtin/jira/ui/JiraPause";
import { DEFAULT_JIRA_PAUSE_SECONDS as SERVER_DEFAULT } from "../src/plugins/builtin/jira/server/pace";
import { JiraSettings } from "../src/plugins/builtin/jira/ui/JiraSettings";
import { JiraTokens } from "../src/plugins/builtin/jira/ui/JiraToken";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const noop = () => {};
const JIRA = { base: "https://jira.acme.com", user: "David V" };
const ON = [{ id: "jira", enabled: true }];

afterEach(async () => {
  await syncClientPlugins([]);
});

describe("Settings → Jira is the plugin's section", () => {
  const section = () => settingsSections.list().find((s) => s.id === "jira");

  test("the browser half the app loads is the plugin's, under the manifest's id", () => {
    const row = builtinClientPlugins.find((p) => p.manifest.id === "jira")!;
    expect(row.plugin).toBe(jiraClient);
    expect(jiraClient.name).toBe(row.manifest.id);
    expect(row.manifest.legacyKey).toBe("jiraEnabled");
  });

  test("there while the plugin is on, after qTest and before Confluence, and gone with it", async () => {
    expect(section()).toBeUndefined();
    await syncClientPlugins(ON, { demo: false });
    expect(section()?.title).toBe("Jira");
    expect(sectionsAfter(settingsSections.list(), "qtest").map((s) => s.id)).toContain("jira");
    expect(section()!.order).toBeLessThan(CORE_SETTINGS_ORDER.confluence);
    await syncClientPlugins([]);
    expect(section()).toBeUndefined();
  });

  test("not in the demo or the hosted app", async () => {
    await syncClientPlugins(ON, { demo: false });
    const shown = (ctx: { demo: boolean; hosted: boolean }) =>
      visibleSettingsSections(settingsSections.list(), ctx).some((s) => s.id === "jira");
    expect(shown({ demo: false, hosted: false })).toBe(true);
    expect(shown({ demo: true, hosted: false })).toBe(false);
    expect(shown({ demo: false, hosted: true })).toBe(false);
  });
});

describe("the token form", () => {
  test("the section holds the token form and says what a token is for", () => {
    const markup = html(<JiraSettings />);
    expect(markup).toContain("Jira personal access tokens");
    expect(markup).toContain("reads Jira issues into a new feature");
    expect(markup).toContain("Add a Jira site");
  });

  test("lists each site with who its token signs in as, never the token, each with Remove", () => {
    const markup = html(<JiraTokens sites={[JIRA, { base: "https://acme.com/jira", user: "" }]} onChange={noop} />);
    expect(markup).toContain("<strong>https://jira.acme.com</strong>");
    expect(markup).toContain(" — as David V");
    expect(markup).toContain('aria-label="Remove the token for https://jira.acme.com"');
    expect(markup).toContain('aria-label="Remove the token for https://acme.com/jira"');
    expect(markup).toContain("Add another Jira site");
  });

  test("offers the url and token fields, the token as a password, and says where to make a token", () => {
    const markup = html(<JiraTokens sites={[]} onChange={noop} />);
    expect(markup).toContain("Add a Jira site");
    expect(markup).toContain('aria-label="Jira url"');
    expect(markup).toContain('aria-label="Jira personal access token" type="password"');
    expect(markup).toMatch(/<button class="secondary" disabled="">Save token<\/button>/);
    expect(markup).toContain("under your profile → Personal Access Tokens");
    expect(markup).toContain("nothing is ever written to Jira");
  });
});

// "The plugin pauses between its calls to Jira": the field in Settings →
// Jira, and its two calls to the plugin's route.
describe("the pause field", () => {
  const realFetch = globalThis.fetch;
  let sent: { url: string; method: string; body: unknown }[] = [];
  const answer = (res: () => Response | Error) => {
    sent = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const r = res();
      if (r instanceof Error) throw r;
      return r;
    }) as unknown as typeof fetch;
  };
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("a number field holding the pause in seconds, from 0 to 60, in the section under the tokens", () => {
    const markup = html(<JiraPause seconds={2} onSave={noop} />);
    expect(markup).toContain("Pause between calls (seconds)");
    expect(markup).toMatch(/<input type="number" aria-label="Pause between calls to Jira, in seconds" min="0" max="60" step="0.1" value="2"\/>/);
    expect(markup).toContain("0 is no pause; the default is 1.5.");
    // The default the field names is the one the calls keep.
    expect(DEFAULT_JIRA_PAUSE_SECONDS).toBe(SERVER_DEFAULT);
    const section = html(<JiraSettings />);
    expect(section.indexOf("Pause between calls (seconds)")).toBeGreaterThan(section.indexOf("Add a Jira site"));
    expect(section).toContain('value="1.5"');
  });

  test("the pause shown is the one the plugin keeps, the default when it cannot be read", async () => {
    answer(() => Response.json({ pauseSeconds: 0.5 }));
    expect(await fetchJiraPause()).toBe(0.5);
    expect(sent).toEqual([{ url: "/api/jira/pause", method: "GET", body: undefined }]);
    answer(() => Response.json({ error: "Not found" }, { status: 404 }));
    expect(await fetchJiraPause()).toBe(1.5);
    answer(() => new Error("offline"));
    expect(await fetchJiraPause()).toBe(1.5);
  });

  test("a pause typed is sent to the plugin, and what it refuses is said", async () => {
    answer(() => Response.json({ pauseSeconds: 3 }));
    expect(await saveJiraPause(3)).toBe(3);
    expect(sent).toEqual([{ url: "/api/jira/pause", method: "PUT", body: { pauseSeconds: 3 } }]);
    answer(() => Response.json({ error: "The pause is a number of seconds from 0 to 60" }, { status: 400 }));
    await expect(saveJiraPause(61)).rejects.toThrow("The pause is a number of seconds from 0 to 60");
    answer(() => new Response("gone", { status: 502 }));
    await expect(saveJiraPause(2)).rejects.toThrow("The pause was not saved");
  });
});
