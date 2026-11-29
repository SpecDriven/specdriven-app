// The tasks' browser half (specs/app/tasks.feature.md): its tab, task list
// and editor, from the special folders' shared factory
// (src/plugins/builtin/page-folder/client.tsx).

import { TASKS_TAB } from "../../../frontend/pages/pages";
import { pageFolderClient } from "../page-folder/client";

export default pageFolderClient(TASKS_TAB);
