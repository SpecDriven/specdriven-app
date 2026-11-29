// The engineering notebook's host half (specs/app/engineering-notebook
// .feature.md): the dated entries in the data repo's `notebook` folder,
// listed newest first with the entries that replaced them, created with
// today's date and an author, and given a kind and a supersession from the
// entry's header — then read, saved, renamed and deleted like any page,
// through the special folders' shared routes
// (src/plugins/builtin/shared/page-folder/host.ts).
//
// No drift pass here: the notebook's runs in the core (src/server/reload.ts)
// whether the switch is on or off — the switch hides the tab, it must not
// strip a teammate's entries of their documents ("Entries are shared through
// git").

import type { Context, Plugin } from "../../kernel";
import { json } from "../../../server/http";
import { NOTEBOOK, listPages } from "../../../server/pages";
import {
  byNewest,
  createEntry,
  entryFileOf,
  relinkEntries,
  setEntryKind,
  setSupersedes,
  supersededBy,
} from "../../../server/notebook";
import { addPageRoutes, apiBase, body, pageRoutes } from "../shared/page-folder/host";

const notebook: Plugin<Context> = {
  name: NOTEBOOK.folder,
  inject: ["routes", "data"],
  apply(ctx) {
    const add = pageRoutes(ctx);
    const base = apiBase(NOTEBOOK);

    // Newest first, and each superseded entry told which entry replaced it —
    // derived on every read, so a link removed by hand takes its badge with
    // it on the next sync.
    add("GET", base, async (dir) => {
      const entries = byNewest(await listPages(dir, NOTEBOOK));
      return json({ pages: entries, supersededBy: supersededBy(entries) });
    });
    add("POST", base, async (dir, req) => {
      const b = await body<{ name?: unknown; kind?: unknown }>(req);
      if (typeof b?.name !== "string") return json({ error: "name is required" }, 400);
      if (b.kind !== undefined && b.kind !== "Observation" && b.kind !== "Decision") {
        return json({ error: "kind must be Observation or Decision" }, 400);
      }
      return json({ fileName: await createEntry(dir, b.name, b.kind ?? "Observation") }, 201);
    });

    // The kind chip in an entry's header, and the "Supersedes…" picker beside
    // it. Both are local writes through the document, like any page save.
    add("PUT", `${base}/:file/kind`, async (dir, req, params) => {
      const b = await body<{ kind?: unknown }>(req);
      if (b?.kind !== "Observation" && b?.kind !== "Decision") {
        return json({ error: "kind must be Observation or Decision" }, 400);
      }
      return json(await setEntryKind(dir, params.file ?? "", b.kind));
    });
    add("PUT", `${base}/:file/supersedes`, async (dir, req, params) => {
      const b = await body<{ title?: unknown; url?: unknown }>(req);
      // A null body — or one with no url — unpicks the link.
      const url = typeof b?.url === "string" ? b.url.trim() : "";
      if (!url) return json(await setSupersedes(dir, params.file ?? "", null));
      if (typeof b?.title !== "string" || !b.title.trim()) {
        return json({ error: "title is required" }, 400);
      }
      if (entryFileOf(url) === null) return json({ error: "url must name an entry" }, 400);
      return json(await setSupersedes(dir, params.file ?? "", { title: b.title.trim(), url }));
    });

    // A renamed entry takes the links naming it along.
    addPageRoutes(add, NOTEBOOK, { relink: relinkEntries });
  },
};

export default notebook;
