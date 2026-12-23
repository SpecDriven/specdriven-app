// The roadmap's browser half (specs/app/roadmap.feature.md): its tab, page
// list and editor, from the factory the app shares among its page folders.
// Only the SDK is imported, as a plugin from the marketplace would.

import { pageFolderClient } from "../../sdk/client";
import { ROADMAP_TAB } from "./tab";

export default pageFolderClient(ROADMAP_TAB);
