// The roadmap's host half (specs/app/roadmap.feature.md): the markdown pages
// in the data repo's `roadmap` folder — listed, created, ordered, archived,
// read, saved, renamed and deleted — and the folder kept in step with the
// repo on every sync tick. The route groups are the special folders' shared
// ones (src/plugins/builtin/shared/page-folder/host.ts).

import type { Context, Plugin } from "../../kernel";
import { ROADMAP } from "../../../server/pages";
import {
  addArchiveRoutes,
  addListAndCreate,
  addOrderRoutes,
  addPageRoutes,
  keepFolderInStep,
  pageRoutes,
} from "../shared/page-folder/host";

const roadmap: Plugin<Context> = {
  name: ROADMAP.folder,
  inject: ["routes", "data", "sync"],
  apply(ctx) {
    const add = pageRoutes(ctx);
    addListAndCreate(add, ROADMAP);
    addOrderRoutes(add, ROADMAP);
    addArchiveRoutes(add, ROADMAP);
    addPageRoutes(add, ROADMAP);
    keepFolderInStep(ctx, ROADMAP);
  },
};

export default roadmap;
