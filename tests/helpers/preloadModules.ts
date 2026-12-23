// Runs before tests/helpers/preload.ts (bunfig.toml), and so before anything
// of the app is imported. A checkout whose node_modules was made under an
// older lockfile, or copied from one that was, still has that lockfile's
// nested copies: `bun install` does not take them away. They fail tests that
// have nothing to do with the change at hand (no syntax colours, two
// Automerge copies), so they go here, and the run says so once.

import { join } from "node:path";
import { removeStaleNestedModules } from "./staleModules";

const stale = removeStaleNestedModules(join(import.meta.dir, "..", ".."));
if (stale.length > 0) {
  console.log(`[preload] removed ${stale.length} nested package copies bun.lock does not name, such as ${stale[0]}`);
}
