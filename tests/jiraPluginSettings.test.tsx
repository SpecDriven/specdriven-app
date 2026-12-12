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
