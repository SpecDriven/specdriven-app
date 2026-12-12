// Jira's host half (specs/jira-integration/jira-plugin.feature.md): the
// token routes behind Settings → Jira, and the reader the app's Import from
// Jira/Wiki asks for an issue. Both exist only while the plugin is mounted
// — switched off, the routes answer 404 and the import takes no Jira url —
// and neither in the hosted app nor the demo, which keep no device tokens.
// The pause the plugin keeps between its calls to a site is its own
// setting, read and saved through two more routes.

import {
  HOSTED_REFUSAL,
  MAX_PAUSE_SECONDS,
  isDemoMode,
  isHostedMode,
  isPauseSeconds,
  json,
  normalizeJiraBase,
  type Context,
  type Handler,
  type HostConfig,
  type ImportReader,
  type Plugin,
  type PluginSettings,
} from "../../sdk/host";
import { issueText } from "./server/issueText";
import { JiraError, getJiraIssue, validateJiraToken } from "./server/jira";
import { PAUSE_KEY, jiraPauseSeconds, setJiraPause } from "./server/pace";
import { clearJiraToken, jiraToken, listJiraTokens, saveJiraToken } from "./server/tokens";

/** No route of the plugin's in the hosted app. */
const unlessHosted =
  (handler: Handler): Handler =>
  (req, params) =>
    isHostedMode() ? json({ error: HOSTED_REFUSAL }, 403) : handler(req, params);

// "Saved sites are listed, never their tokens": the list never carries a token.
const getTokens: Handler = async () => json({ tokens: await listJiraTokens() });

// "A Jira token is checked before it is kept": Jira says who the token
// signs in as, and one it refuses — or that names nobody — is not kept.
const postToken: Handler = async (req) => {
  const body = (await req.json().catch(() => ({}))) as { base?: unknown; token?: unknown };
  if (typeof body.token !== "string" || !body.token.trim() || body.token.length > 1024) {
    return json({ error: "Paste a Jira personal access token" }, 400);
  }
  const base = typeof body.base === "string" ? normalizeJiraBase(body.base) : null;
  if (!base) {
    return json({ error: "Enter the Jira site's url, like https://jira.acme.com or https://acme.com/jira" }, 400);
  }
  try {
    const { user } = await validateJiraToken(base, body.token.trim());
    await saveJiraToken({ base, token: body.token.trim(), user });
    return json({ base, user });
  } catch (e) {
    // What Jira answered goes along, for the error's detail box.
    const details = e instanceof JiraError ? e.details : undefined;
    return json({ error: (e as Error).message, ...(details ? { details } : {}) }, 400);
  }
};

const deleteToken: Handler = async (req) => {
  const body = (await req.json().catch(() => ({}))) as { base?: unknown };
  if (typeof body.base !== "string" || !body.base.trim()) return json({ error: "base is required" }, 400);
  await clearJiraToken(body.base);
  return json({ tokens: await listJiraTokens() });
};

// "The plugin pauses between its calls to Jira": the pause is the plugin's
// own setting, 1.5 seconds until one is saved.
const readPause = async (settings: PluginSettings) => jiraPauseSeconds((await settings.read())[PAUSE_KEY]);

const getPause =
  (settings: PluginSettings): Handler =>
  async () =>
    json({ pauseSeconds: await readPause(settings) });

const putPause =
  (settings: PluginSettings): Handler =>
  async (req) => {
    const body = (await req.json().catch(() => ({}))) as { pauseSeconds?: unknown };
    if (!isPauseSeconds(body.pauseSeconds)) {
      return json({ error: `The pause is a number of seconds from 0 to ${MAX_PAUSE_SECONDS}` }, 400);
    }
    await settings.write({ [PAUSE_KEY]: Math.round(body.pauseSeconds * 1000) / 1000 });
    return json({ pauseSeconds: await readPause(settings) });
  };

/**
 * "The plugin reads issues for the app's import": the issue a url names,
 * read with its site's token, as markdown. A site without a token, and
 * whatever Jira refuses, is a JiraError — its status is the import's answer.
 */
const jiraReader: ImportReader = {
  sites: async () => (await listJiraTokens()).map(({ base }) => ({ base })),
  async read({ base, key }) {
    const record = await jiraToken(base);
    if (!record) throw new JiraError(`No Jira token for ${base} — add one in Settings → Jira.`, 401);
    const issue = await getJiraIssue(base, record.token, key);
    return { url: issue.url, title: issue.key, text: issueText(issue) };
  },
};

const plugin: Plugin<Context, HostConfig> = {
  name: "jira",
  inject: ["routes", "importReaders"],
  apply(ctx, config) {
    const routes = ctx.need("routes");
    for (const [method, pattern, handler] of [
      ["GET", "/api/jira/tokens", getTokens],
      ["POST", "/api/jira/tokens", postToken],
      ["DELETE", "/api/jira/tokens", deleteToken],
      ["GET", "/api/jira/pause", getPause(config.settings)],
      ["PUT", "/api/jira/pause", putPause(config.settings)],
    ] as const) {
      ctx.effect(() => routes.add(method, pattern, unlessHosted(handler)));
    }
    // Every call to Jira reads the pause as it is saved now.
    ctx.effect(() => {
      setJiraPause(() => readPause(config.settings));
      return () => setJiraPause(null);
    });
    // "Not in the demo or the hosted app": no reader there, so no Jira import.
    if (!isHostedMode() && !isDemoMode()) {
      ctx.effect(() => ctx.need("importReaders").add("jira", jiraReader));
    }
  },
};

export default plugin;
