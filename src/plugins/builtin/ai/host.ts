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
import type { AiEndpointDraft, AiPatch } from "../../../server/aiTypes";
import { AiError } from "../../host/ai";
import { AiModelError } from "../../host/aiModels/types";
import { manifest } from "./manifest";

/** A JSON body, or the 400 that says why it is none. */
async function read<T>(req: Request): Promise<T | Response> {
  try {
    return (await bodyOf(req)) as T;
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
}

/** The service's refusals with their own status; a model's server that failed with what it answered. */
async function answered(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof AiError) return json({ error: e.message }, e.status);
    if (e instanceof AiModelError) return json({ error: e.message, ...(e.details ? { details: e.details } : {}) }, e.status);
    throw e;
  }
}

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
      const patch = await read<AiPatch>(req);
      if (patch instanceof Response) return patch;
      return answered(async () => {
        await ai.configure(patch);
        return json(await ai.describe());
      });
    });

    // The models' own servers ("A model's own server is a connection"). A
    // key goes in with the server and never comes back out.
    add("POST", "/api/ai/endpoints", async (req) => {
      const draft = await read<AiEndpointDraft>(req);
      if (draft instanceof Response) return draft;
      return answered(async () => {
        const connection = await ai.endpoints.save(draft);
        return json({ ...(await ai.describe()), added: connection });
      });
    });
    add("DELETE", "/api/ai/endpoints/:id", (_req, params) =>
      answered(async () => {
        await ai.endpoints.remove(params.id ?? "");
        return json(await ai.describe());
      }),
    );
    add("POST", "/api/ai/endpoints/:id/check", (_req, params) =>
      answered(async () => json(await ai.endpoints.check(params.id ?? ""))),
    );
    add("POST", "/api/ai/models", async (req) => {
      const draft = await read<Partial<AiEndpointDraft> & { connection?: string }>(req);
      if (draft instanceof Response) return draft;
      return answered(async () => json({ models: await ai.endpoints.models(draft ?? {}) }));
    });
  },
};

export default plugin;
