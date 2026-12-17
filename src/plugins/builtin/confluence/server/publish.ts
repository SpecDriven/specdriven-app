// Publishing to Confluence over the plugin's routes
// (specs/external-links/confluence-wiki.feature.md): a feature as a page of
// the wiki, a feature or a folder's features as files to copy in by hand,
// what a folder's dialog asks of its features, and the page's template. Each
// is there only while the plugin is on (../host.ts).

import {
  CONFLUENCE_PROGRAM,
  currentImageName,
  getLogger,
  imageMime,
  isPublishScope,
  json,
  listFeatures,
  onConfluenceBase,
  parseConfluencePageUrl,
  readFeatureView,
  readImage,
  saveConfluencePage,
  saveFeature,
  scenarioPolarityOn,
  serializeFeature,
  titleFromFileName,
  zipEntries,
  type Feature,
  type Params,
  type PluginSettings,
  type PublishScope,
  type ZipEntry,
} from "../../../sdk/host";
import {
  ConfluenceConflict,
  ConfluenceError,
  attachFiles,
  forgetResolvedParent,
  publishFeaturePage,
  resolveParentOnce,
  withCallPause,
  type PublishedPage,
} from "./confluence";
import { PUBLISH_WARNING_HEADER, dataUrl, featureHtmlFile, publishFileName, storageToHtml, type PublishedFile } from "./pageFile";
import { readPause } from "./pauseSetting";
import { attachmentNames, renameAttachments, renderFeatureStorage } from "./storage";
import { publishTemplate, readConfluenceTemplate, writeConfluenceTemplate } from "./templateFile";
import { confluenceToken } from "./tokens";

const log = getLogger("confluence");

/** A route that runs against the open data folder. */
export type DirHandler = (dir: string, req: Request, params: Params) => Promise<Response>;

// Publish a feature as a Confluence page under a parent page: created the
// first time, a new version after that. The page is then linked from the
// feature — a `[Confluence:<id>](url)` line under its heading, saved the way
// the editor saves the qTest link. The page's version, and the parent it
// went under, are recorded in the feature's document — each feature its
// own parent, offered again next time, never in the markdown — so a page
// changed in Confluence since (its version past the record) is not replaced
// unless `force` says the user chose to: the conflict is answered as a 409
// the dialog turns into a question.
export const postPublish =
  (settings: PluginSettings): DirHandler =>
  async (dir, req, params) => {
    const body = (await req.json().catch(() => ({}))) as { parentUrl?: unknown; scope?: unknown; force?: unknown };
    const scope = body.scope ?? "all";
    const force = body.force === true;
    if (!isPublishScope(scope)) return json({ error: "scope must be all or published" }, 400);
    const parentUrl = typeof body.parentUrl === "string" ? body.parentUrl.trim() : "";
    const ref = parseConfluencePageUrl(parentUrl);
    if (!ref) {
      return json(
        { error: "Paste the parent page's url, like https://wiki.acme.com/spaces/ABC/pages/99999/Parent" },
        400,
      );
    }
    const record = await confluenceToken(ref.base);
    if (!record) {
      return json({ error: `No Confluence token for ${ref.base} — add one in Settings → Confluence` }, 401);
    }
    const view = await readFeatureView(dir, params.file!);
    if (!view) return json({ error: "Feature not found" }, 404);
    const feature = view.parsed;
    const title = (feature.name.trim() || titleFromFileName(params.file!)).slice(0, 255);
    const linked = feature.confluence;
    const existingPageId =
      linked && /^\d+$/.test(linked.ticket) && onConfluenceBase(linked.url, ref.base) ? linked.ticket : undefined;
    // The version the app last published, when the record is that page's.
    const lastVersion =
      existingPageId !== undefined && feature.confluencePage?.id === existingPageId
        ? feature.confluencePage.version
        : undefined;
    // The page groups by polarity when the setting says so
    // (specs/ui/scenario-polarity.feature.md).
    const polarity = await scenarioPolarityOn();
    // The page is laid out by the data repo's template — the built-in one
    // unless it keeps its own ("The page's layout is a template, edited in
    // Settings"). One with a problem refuses the publish before anything is
    // asked of the wiki.
    const layout = await publishTemplate(dir);
    if ("error" in layout) return json({ error: layout.error }, 400);
    // Every call this publish makes to the wiki — the parent lookup, the page,
    // its attachments — waits out the pause set in Settings → Confluence since
    // the last one, this publish's or the one before it in a folder's run.
    const pauseMs = (await readPause(settings)) * 1000;
    // The images the page shows (specs/images.feature.md) go up as its
    // attachments, each named by the bytes it holds: a stored name carries a
    // hash of the file as it was stored, and one edited in place since keeps
    // that name, so the page refers to such a file by the name its current
    // bytes earn. An attachment already there under the name is the same
    // file and is left alone.
    const rendered = renderFeatureStorage(feature, scope, { polarity, template: layout.template });
    const images = await Promise.all(
      attachmentNames(rendered).map(async (stored) => {
        const bytes = await readImage(dir, stored);
        const name = bytes ? currentImageName(stored, bytes) : stored;
        return { stored, name, mime: imageMime(name), bytes };
      }),
    );
    const xhtml = renameAttachments(rendered, new Map(images.map((i) => [i.stored, i.name])));
    let page: PublishedPage;
    try {
      page = await withCallPause(pauseMs, async () => {
        // The parent is looked up once for a run of publishes under it.
        const parent = await resolveParentOnce(ref.base, record.token, ref);
        return publishFeaturePage({
          base: ref.base,
          token: record.token,
          parent,
          title,
          body: xhtml,
          existingPageId,
          lastVersion,
          force,
        });
      });
    } catch (e) {
      if (e instanceof ConfluenceConflict) return json({ error: e.message, conflict: e.conflict }, 409);
      // A refusal a moved or deleted parent would explain: the next publish
      // looks the parent up afresh.
      if (e instanceof ConfluenceError && [400, 403, 404].includes(e.details?.status ?? 0)) forgetResolvedParent(ref);
      // The client already logged the call that failed; the details go to the
      // dialog's detail box.
      if (e instanceof ConfluenceError) return json({ error: e.message, ...(e.details ? { details: e.details } : {}) }, e.status);
      log.error("Publishing to Confluence failed", {
        "feature.file": params.file!,
        "exception.message": (e as Error).message,
        ...((e as Error).stack ? { "exception.stacktrace": (e as Error).stack } : {}),
      });
      return json({ error: (e as Error).message }, 502);
    }
    // The page is published whether or not its images can be attached: a
    // failure here is reported as a warning, not an error.
    const warnings: string[] = [];
    const missing = images.filter((i) => i.bytes === null).map((i) => i.stored);
    if (missing.length > 0) warnings.push(`Not stored in the data repo, so not attached: ${missing.join(", ")}`);
    try {
      await withCallPause(pauseMs, () =>
        attachFiles(
          ref.base,
          record.token,
          page.id,
          images.flatMap((i) => (i.bytes ? [{ name: i.name, mime: i.mime, bytes: i.bytes }] : [])),
        ),
      );
    } catch (e) {
      warnings.push(`The page's images were not attached: ${(e as Error).message}`);
    }
    const result = { id: page.id, url: page.url, created: page.created, version: page.version, title, parentUrl };
    const link = { program: CONFLUENCE_PROGRAM, ticket: page.id, url: page.url };
    const warned = () => (warnings.length > 0 ? { warning: warnings.join(" ") } : {});
    // The page's version now, kept in the document for the next publish's
    // check, with the parent for the next dialog; the link line is saved
    // first, as before, when it changed.
    const recorded = () => saveConfluencePage(dir, params.file!, { id: page.id, version: page.version, parentUrl });
    try {
      if (linked && linked.ticket === link.ticket && linked.url === link.url) {
        return json({ ...(await recorded()), ...result, ...warned(), message: "page link unchanged" });
      }
      const next: Feature = { ...feature, confluence: link };
      const saved = await saveFeature(dir, params.file!, serializeFeature(next));
      return json({ ...saved, ...(await recorded()), ...result, ...warned() });
    } catch (e) {
      // The page is in Confluence; only the link back could not be written.
      warnings.push(`The page link was not saved: ${(e as Error).message}`);
      return json({ ...view, ...result, ...warned() });
    }
  };

// The page's template in Settings → Confluence
// (specs/external-links/confluence-wiki.feature.md "The page's layout is a
// template, edited in Settings"): the data repo's own, or the built-in one
// while it keeps none — with what is wrong with it, when a file edited by
// hand has a problem.
export const getTemplate: DirHandler = async (dir) => {
  return json(await readConfluenceTemplate(dir));
};

// Saving it: a local write the reload cron commits and pushes, like an
// agent's model list, so the team publishes with one layout. A template
// with a problem is refused and the one before it kept; the built-in text,
// or none, takes the repo's own file away.
export const putTemplate: DirHandler = async (dir, req) => {
  const body = (await req.json().catch(() => null)) as { template?: unknown } | null;
  if (typeof body?.template !== "string") return json({ error: "template is required" }, 400);
  try {
    return json(await writeConfluenceTemplate(dir, body.template));
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
};

// What "Publish to Confluence…" on a folder needs to know of its features
// (specs/external-links/confluence-wiki.feature.md "Publish a folder's
// features to Confluence"): each feature under the folder, its subfolders'
// included, with the page it links and the parent it was last published
// under. The dialog then publishes them one by one through the feature's
// own route.
export const getFolder: DirHandler = async (dir, _req, params) => {
  const prefix = `${params.path!.replace(/\/+$/, "")}/`;
  const listed = (await listFeatures(dir)).filter((f) => f.fileName.startsWith(prefix));
  const features = await Promise.all(
    listed.map(async (f) => {
      const parsed = (await readFeatureView(dir, f.fileName))?.parsed;
      return {
        file: f.fileName,
        name: f.name,
        ...(parsed?.confluence ? { linkedUrl: parsed.confluence.url } : {}),
        ...(parsed?.confluencePage?.parentUrl ? { parentUrl: parsed.confluencePage.parentUrl } : {}),
      };
    }),
  );
  return json({ features });
};

// A feature's page as a file (specs/external-links/confluence-wiki.feature.md
// "Publish a feature to a file"): the body the wiki would get, as HTML that
// stands on its own — the images the app stores embedded — or null for a
// feature that is not there. `missing` names the images the data repo has
// not got, which show as their alt text. `template` is the page's layout,
// read once for a folder's worth of files.
async function featurePageFile(
  dir: string,
  file: string,
  scope: PublishScope,
  polarity: boolean,
  template: string,
): Promise<{ page: PublishedFile; missing: string[] } | null> {
  const view = await readFeatureView(dir, file);
  if (!view) return null;
  const feature = view.parsed;
  const title = feature.name.trim() || titleFromFileName(file);
  const rendered = renderFeatureStorage(feature, scope, { polarity, template });
  const urls = new Map<string, string | null>();
  for (const stored of attachmentNames(rendered)) {
    const bytes = await readImage(dir, stored);
    urls.set(stored, bytes ? dataUrl(imageMime(stored), bytes) : null);
  }
  const html = featureHtmlFile(title, storageToHtml(rendered, (name) => urls.get(name) ?? null));
  const missing = [...urls].flatMap(([name, url]) => (url === null ? [name] : []));
  return { page: { name: publishFileName(file), html }, missing };
}

/** A file answered as a download: opaque bytes, never rendered in the app's origin. */
function download(bytes: Uint8Array<ArrayBuffer>, name: string, warnings: string[]): Response {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new Response(bytes, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      // What the dialog says beside the saved file; a header holds no line break or non-ASCII.
      ...(warnings.length > 0 ? { [PUBLISH_WARNING_HEADER]: encodeURIComponent(warnings.join(" ")) } : {}),
    },
  });
}

const missingImages = (names: string[]) => `Not stored in the data repo, so not shown: ${names.join(", ")}`;

// Publish a feature to a file instead of the wiki: for a Confluence the app
// cannot reach through its API. Nothing is asked of Confluence and no token
// is read; the feature is left as it was — a file is no page to link, and
// no version to record.
export const postPublishFile: DirHandler = async (dir, req, params) => {
  const body = (await req.json().catch(() => ({}))) as { scope?: unknown };
  const scope = body.scope ?? "all";
  if (!isPublishScope(scope)) return json({ error: "scope must be all or published" }, 400);
  const layout = await publishTemplate(dir);
  if ("error" in layout) return json({ error: layout.error }, 400);
  const polarity = await scenarioPolarityOn();
  const made = await featurePageFile(dir, params.file!, scope, polarity, layout.template);
  if (!made) return json({ error: "Feature not found" }, 404);
  const warnings = made.missing.length > 0 ? [missingImages(made.missing)] : [];
  return download(new TextEncoder().encode(made.page.html), made.page.name, warnings);
};

// A folder's features to files ("Publish a folder's features to files"): one
// zip, each feature its own HTML file under the path it has within the
// folder. `files` names the features to put in — the ones the dialog left
// checked — and absent means all of them.
export const postPublishFolderFile: DirHandler = async (dir, req, params) => {
  const body = (await req.json().catch(() => ({}))) as { scope?: unknown; files?: unknown };
  const scope = body.scope ?? "all";
  if (!isPublishScope(scope)) return json({ error: "scope must be all or published" }, 400);
  if (body.files !== undefined && !(Array.isArray(body.files) && body.files.every((f) => typeof f === "string"))) {
    return json({ error: "files must be a list of feature files" }, 400);
  }
  const folder = params.path!.replace(/\/+$/, "");
  const prefix = `${folder}/`;
  const wanted = body.files === undefined ? null : new Set(body.files as string[]);
  const listed = (await listFeatures(dir)).filter(
    (f) => f.fileName.startsWith(prefix) && (wanted === null || wanted.has(f.fileName)),
  );
  if (listed.length === 0) return json({ error: "No features to publish in this folder" }, 400);
  const layout = await publishTemplate(dir);
  if ("error" in layout) return json({ error: layout.error }, 400);
  const polarity = await scenarioPolarityOn();
  const entries: ZipEntry[] = [];
  const missing: string[] = [];
  for (const f of listed) {
    const made = await featurePageFile(dir, f.fileName, scope, polarity, layout.template);
    if (!made) continue;
    const within = f.fileName.slice(prefix.length).split("/").slice(0, -1);
    entries.push({ path: [...within, made.page.name].join("/"), data: new TextEncoder().encode(made.page.html) });
    for (const name of made.missing) if (!missing.includes(name)) missing.push(name);
  }
  const name = `${folder.split("/").pop() || "features"}-confluence.zip`;
  const zip = zipEntries(entries) as Uint8Array<ArrayBuffer>;
  return download(zip, name, missing.length > 0 ? [missingImages(missing)] : []);
};
