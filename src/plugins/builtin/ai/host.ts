// The AI service's host half (specs/agents/ai-service.feature.md): the two
// routes Settings → AI and the dialogs' model fields read and write.
//
//   GET /api/ai   the connections, the default, and every declared use with
//                 what answers it now
//   PUT /api/ai   { default?, uses? } — keep a default or a use's own pick;
//                 null takes one away
//
// Mounted for good by the loader (src/plugins/host/loader.ts), as the
// app's own: on no folder's list, behind no switch. The service is the
// app's too (src/plugins/host/ai.ts): it refuses a write
// where nothing is asked of a model (the demo, the hosted app, the
// read-only site), and the route answers with its status.

import type { Context, Plugin } from "../../kernel";
import { bodyOf, json, type Handler } from "../../../server/http";
import type { AiPatch } from "../../../server/aiTypes";
import { AiError } from "../../host/ai";
import { manifest } from "./manifest";

const plugin: Plugin<Context> = {
  name: manifest.id,
  inject: ["routes", "ai"],
  apply(ctx) {
    const routes = ctx.need("routes");
    const ai = ctx.need("ai");
    const add = (method: string, pattern: string, handler: Handler) =>
      ctx.effect(() => routes.add(method, pattern, handler));

    add("GET", "/api/ai", async () => json(await ai.describe()));
    add("PUT", "/api/ai", async (req) => {
      let patch: AiPatch;
      try {
        patch = (await bodyOf(req)) as AiPatch;
      } catch (e) {
        return json({ error: (e as Error).message }, 400);
      }
      try {
        await ai.configure(patch);
      } catch (e) {
        if (e instanceof AiError) return json({ error: e.message }, e.status);
        throw e;
      }
      return json(await ai.describe());
    });
  },
};

export default plugin;
