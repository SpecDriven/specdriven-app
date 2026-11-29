// The roadmap's browser half (specs/app/roadmap.feature.md): its tab, page
// list and editor, from the special folders' shared factory
// (src/plugins/builtin/shared/page-folder/client.tsx).

import { ROADMAP_TAB } from "../../../frontend/pages/pages";
import { pageFolderClient } from "../shared/page-folder/client";

export default pageFolderClient(ROADMAP_TAB);
