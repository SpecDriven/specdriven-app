#!/usr/bin/env bun
/**
 * Bundles the Claude Code hooks a code repo can be given (src/hooks/) into
 * the one file the app writes there, src/hooks/specdriven-hooks.mjs.txt.
 *
 *   bun scripts/build-hooks.ts
 *
 * The bundle is checked in, so every build of the app — from source, desktop,
 * Docker — installs the same bytes, and a code repo's copy changes only when
 * the hooks do. `.txt` keeps it out of the type check and the bundlers: to
 * the app it is text. Its first lines carry a hash of the sources, which
 * tests/codeRepoHooks.test.ts compares, whatever Bun built it.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const ENTRY = join(ROOT, "src", "hooks", "main.ts");
export const HOOKS_BUNDLE = join(ROOT, "src", "hooks", "specdriven-hooks.mjs.txt");

/** The bundle as it should be now, and the hash of the sources it is made of. */
export async function buildHooks(): Promise<{ text: string; hash: string }> {
  const built = await Bun.build({ entrypoints: [ENTRY], target: "node", format: "esm", metafile: true });
  const inputs = Object.keys(built.metafile!.inputs).sort();
  const outside = inputs.filter((path) => path.includes("node_modules"));
  if (outside.length) throw new Error(`the hooks script must need no package, and bundles ${outside.join(", ")}`);
  const hash = createHash("sha256");
  for (const path of inputs) hash.update(await Bun.file(join(process.cwd(), path)).text());
  const digest = hash.digest("hex").slice(0, 12);
  const banner = [
    "// SpecDriven's Claude Code hooks for this repository: tests stay linked to the specs,",
    "// and new behaviour gets one. Added from Project settings in the SpecDriven app, which",
    "// also updates and removes it — changes made here are lost then. Runs on Node or Bun.",
    "// SPECDRIVEN_HOOKS=off silences it for a session.",
    "// https://github.com/SpecDriven/specdriven-app/tree/main/src/hooks",
    `// sources ${digest}`,
    "",
  ].join("\n");
  return { text: banner + (await built.outputs[0]!.text()).replace(/^\/\/ (?:src|\.\.)\/.*\n/gm, ""), hash: digest };
}

if (import.meta.main) {
  const { text, hash } = await buildHooks();
  await Bun.write(HOOKS_BUNDLE, text);
  console.log(`src/hooks/specdriven-hooks.mjs.txt — ${text.split("\n").length} lines, sources ${hash}`);
}
