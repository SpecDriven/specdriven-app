// The import's routes (specs/jira-wiki-import.feature.md): Analyze — the
// sources read and handed to a model for a proposed feature — the sites the
// readers hold a token for, and the review step's Create. Each reads the
// readers a window's folder may reach (`pluginGate`): the Jira and the
// Confluence plugins' while they are on there. Mounted by ../host.ts, which
// keeps them out of the hosted app.

import {
  createFeature,
  isDemoMode,
  json,
  pluginGate,
  type Handler,
  type ImportReaders,
} from "../../../sdk/host";
import {
  CONFLUENCE_OFF,
  ImportError,
  JIRA_OFF,
  MAX_JIRA_SOURCES,
  MAX_WIKI_SOURCES,
  classifySource,
  planImportedFeature,
  proposeFeature,
  readSources,
  type SourceLink,
  type SourceRef,
} from "./propose";

// Import from Jira/Wiki (specs/jira-wiki-import.feature.md "A proposed title
// and scenarios, reviewed before the feature is written"): the urls the
// dialog collected — up to five Jira issues and five Confluence pages, read
// by those plugins' import readers with this device's tokens — are handed to
// an agent plugin's one-shot turn, which proposes a title and up to fifteen
// scenarios; `exclude` names the ones already shown when the dialog asks
// for the rest. Nothing is written here: the review step creates the file.
// Not in the demo (no tokens, no agent) nor the hosted app.
export const postImportPropose =
  (readers: ImportReaders) =>
  async (dir: string, req: Request): Promise<Response> => {
    if (isDemoMode()) return json({ error: "Importing from Jira or Confluence is off in demo mode" }, 403);
    const body = (await req.json().catch(() => ({}))) as {
      sources?: unknown;
      agent?: unknown;
      model?: unknown;
      exclude?: unknown;
      only?: unknown;
    };
    // Which import this is (specs/jira-wiki-import.feature.md "Jira and
    // Confluence imports are switched on in Settings"): the Jira-only
    // dialog sends only:"jira" and takes only Jira issues, the Confluence-only
    // one only:"wiki" and only pages; the combined dialog sends neither.
    const only = body.only === "jira" || body.only === "wiki" ? body.only : undefined;
    const urls = Array.isArray(body.sources) ? body.sources.filter((u): u is string => typeof u === "string") : [];
    if (urls.length === 0) return json({ error: "Add at least one Jira issue or Confluence page url" }, 400);
    if (urls.length > MAX_JIRA_SOURCES + MAX_WIKI_SOURCES) {
      return json({ error: `At most ${MAX_JIRA_SOURCES} Jira issues and ${MAX_WIKI_SOURCES} Confluence pages` }, 400);
    }
    const refs: SourceRef[] = [];
    for (const url of urls) {
      const ref = classifySource(url);
      if (!ref) return json({ error: `Not a Jira issue or Confluence page url: ${url}` }, 400);
      if (only && ref.kind !== only) {
        return json(
          { error: only === "jira" ? `This import takes only Jira issues: ${url}` : `This import takes only Confluence pages: ${url}` },
          400,
        );
      }
      refs.push(ref);
    }
    // Each integration must be switched on for its sources to be read
    // (defense-in-depth beside the hidden menu item, like the Aha! 403 above).
    const needsJira = only === "jira" || refs.some((r) => r.kind === "jira");
    const needsWiki = only === "wiki" || refs.some((r) => r.kind === "wiki");
    // Jira and Confluence are on while their plugins are, which is when there
    // is a reader of their sources for this folder (specs/jira-integration/
    // jira-plugin.feature.md "Jira is on while the plugin is on").
    const jira = readers.get("jira", pluginGate());
    if (needsJira && !jira) return json({ error: JIRA_OFF }, 403);
    const wiki = readers.get("wiki", pluginGate());
    if (needsWiki && !wiki) return json({ error: CONFLUENCE_OFF }, 403);
    const exclude = Array.isArray(body.exclude) ? body.exclude.filter((n): n is string => typeof n === "string") : [];
    const agent = typeof body.agent === "string" && body.agent ? body.agent : undefined;
    const model = typeof body.model === "string" ? body.model.trim() : "";
    if (model && !/^(?!-)[\w.:/@[\]-]{1,100}$/.test(model)) {
      return json({ error: `Not a model name: ${model.slice(0, 100)}` }, 400);
    }
    try {
      const sources = await readSources(refs, { jira, wiki });
      const proposal = await proposeFeature(sources, dir, { agent, exclude, ...(model ? { model } : {}) });
      const links: SourceLink[] = sources.map((s) => ({ kind: s.kind, url: s.url, title: s.title }));
      return json({ ...proposal, sources: links });
    } catch (e) {
      if (e instanceof ImportError) return json({ error: e.message }, e.status);
      return json({ error: (e as Error).message }, 502);
    }
  };

// The sites an import can read from, by kind (specs/jira-wiki-import.feature
// .md "The sources: up to five issues and five pages"): what each plugin
// reader holds a token for — `{ jira: [{ base }], wiki: [{ base }] }` while
// the Jira and the Confluence plugins are on — so the dialog says "no token
// for that site" before anything is sent.
export const getImportSites =
  (readers: ImportReaders): Handler =>
  async () => {
    const gate = pluginGate();
    const sites: Record<string, { base: string }[]> = {};
    if (isDemoMode()) return json(sites);
    for (const kind of readers.kinds(gate)) {
      sites[kind] = (await readers.get(kind, gate)!.sites()).map(({ base }) => ({ base }));
    }
    return json(sites);
  };

// The review step's "Create feature": the title and the scenarios the user
// kept become a new feature file in the chosen folder, each scenario
// proposed, the sources named under the title; committed and opened.
export const postImportCreate =
  (readers: ImportReaders) =>
  async (dir: string, req: Request): Promise<Response> => {
    if (isDemoMode()) return json({ error: "Importing from Jira or Confluence is off in demo mode" }, 403);
    const body = (await req.json().catch(() => ({}))) as {
      folder?: unknown;
      title?: unknown;
      scenarios?: unknown;
      sources?: unknown;
    };
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) return json({ error: "Give the feature a title" }, 400);
    const scenarios = Array.isArray(body.scenarios)
      ? (body.scenarios as { name?: unknown; body?: unknown; sources?: unknown }[]).flatMap((s) =>
          s && typeof s.name === "string" && s.name.trim()
            ? [
                {
                  name: s.name,
                  body: typeof s.body === "string" ? s.body : "",
                  sources: Array.isArray(s.sources) ? s.sources.filter((x): x is string => typeof x === "string") : [],
                },
              ]
            : [],
        )
      : [];
    if (scenarios.length === 0) return json({ error: "Keep at least one scenario" }, 400);
    const sources: SourceLink[] = Array.isArray(body.sources)
      ? (body.sources as Partial<SourceLink>[]).flatMap((s) =>
          s && (s.kind === "jira" || s.kind === "wiki") && typeof s.url === "string" && typeof s.title === "string"
            ? [{ kind: s.kind, url: s.url, title: s.title }]
            : [],
        )
      : [];
    // The same switches guard the create step (a side turned off mid-review).
    if (sources.some((s) => s.kind === "jira") && !readers.get("jira", pluginGate())) {
      return json({ error: JIRA_OFF }, 403);
    }
    if (sources.some((s) => s.kind === "wiki") && !readers.get("wiki", pluginGate())) {
      return json({ error: CONFLUENCE_OFF }, 403);
    }
    const folder = typeof body.folder === "string" ? body.folder.trim().replace(/^\/+|\/+$/g, "") : "";
    const plan = planImportedFeature(title, scenarios, sources);
    try {
      const fileName = await createFeature(
        dir,
        folder ? `${folder}/${plan.name}` : plan.name,
        plan.text,
        (n) => `Import feature from Jira/Wiki: ${n}`,
      );
      return json({ fileName, title: plan.name, scenarios: scenarios.length }, 201);
    } catch (e) {
      const message = (e as Error).message;
      const exists = message.match(/^Feature file already exists: (.+)$/);
      if (exists) return json({ error: `Already there as ${exists[1]} — open it instead.`, fileName: exists[1] }, 409);
      return json({ error: message }, 400);
    }
  };
