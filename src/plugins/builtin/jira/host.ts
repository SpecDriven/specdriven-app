// Jira's host half (specs/jira-integration/jira-plugin.feature.md): the
// token routes behind Settings → Jira, and the reader the app's Import from
// Jira/Wiki asks for an issue. Both exist only while the plugin is mounted
// — switched off, the routes answer 404 and the import takes no Jira url —
// and neither in the hosted app nor the demo, which keep no device tokens.

import {
  HOSTED_REFUSAL,
  isDemoMode,
  isHostedMode,
  json,
  normalizeJiraBase,
  type Context,
  type Handler,
  type ImportReader,
  type Plugin,
} from "../../sdk/host";
import { issueText } from "./server/issueText";
import { JiraError, getJiraIssue, validateJiraToken } from "./server/jira";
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

const plugin: Plugin<Context> = {
  name: "jira",
  inject: ["routes", "importReaders"],
  apply(ctx) {
    const routes = ctx.need("routes");
    for (const [method, pattern, handler] of [
      ["GET", "/api/jira/tokens", getTokens],
      ["POST", "/api/jira/tokens", postToken],
      ["DELETE", "/api/jira/tokens", deleteToken],
    ] as const) {
      ctx.effect(() => routes.add(method, pattern, unlessHosted(handler)));
    }
    // "Not in the demo or the hosted app": no reader there, so no Jira import.
    if (!isHostedMode() && !isDemoMode()) {
      ctx.effect(() => ctx.need("importReaders").add("jira", jiraReader));
    }
  },
};

export default plugin;
