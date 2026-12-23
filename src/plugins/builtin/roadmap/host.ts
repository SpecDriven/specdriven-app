// The roadmap's host half (specs/app/roadmap.feature.md): the markdown pages
// in the data repo's `roadmap` folder — listed, created, ordered, archived,
// read, saved, renamed and deleted — and the folder kept in step with the
// repo on every sync tick, all from what the app shares among its page
// folders. Only the SDK is imported, as a plugin from the marketplace would.

import { pageFolderHost } from "../../sdk/host";

export default pageFolderHost("roadmap");
