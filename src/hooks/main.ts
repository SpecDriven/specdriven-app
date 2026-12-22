// The entry of the script the app installs into a code repo's
// `.claude/hooks` (src/server/claudeHooks.ts). Bundled into one file by
// scripts/build-hooks.ts; the work is in specdrivenHooks.ts, which tests
// import without running anything.

import { main } from "./specdrivenHooks";

await main(process.argv.slice(2));
