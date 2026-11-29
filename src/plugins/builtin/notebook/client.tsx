// The engineering notebook's browser half (specs/app/engineering-notebook
// .feature.md): its tab, entry list and editor, from the special folders'
// shared factory (src/plugins/builtin/shared/page-folder/client.tsx), plus the
// palette's "New notebook entry".

import { NotebookPen } from "lucide-react";
import { newPageFlow } from "../../../frontend/pages/PagesPane";
import { NOTEBOOK_TAB } from "../../../frontend/pages/pages";
import { pageFolderClient } from "../shared/page-folder/client";

export default pageFolderClient(NOTEBOOK_TAB, {
  // "New notebook entry" ("Search and the command palette"): a palette
  // command, since the tab's own button is a tab away.
  commands:
    (store) =>
    ({ promptWithChoice, navigate }) => [
      {
        id: "action:new-notebook-entry",
        group: "Actions",
        label: "New notebook entry",
        text: "New notebook entry",
        icon: <NotebookPen size={14} />,
        run: () => void newPageFlow(NOTEBOOK_TAB, store, promptWithChoice, navigate),
      },
    ],
});
