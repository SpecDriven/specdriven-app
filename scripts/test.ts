// `bun run test`: the whole suite, the test files spread over worker
// processes, each file in a fresh global (bun test --parallel).
//
//   bun run test                         every test file
//   bun run test tests/sync              the files under a folder
//   bun run test --bail                  any other `bun test` flag goes through
//
// Half the cores: the tests that work outside their process (git, a spawned
// server) wait on the clock, and two suites at once on every core, as two
// sessions in two worktrees run them, made a few of those waits run out. Two
// suites on half the cores each load the machine like one on all of them,
// and one suite alone is barely slower, since it is git that it waits for.
// On CI the runner has nothing else to do, so every core is used there.
//
// 20 s a test instead of Bun's 5: beside the others a test takes about three
// times as long as alone, and which ones pass 5 s changes from run to run. A
// timeout written on a test still wins, and `bun test <file>` keeps 5 s.

import { availableParallelism } from "node:os";

const TIMEOUT_MS = 20_000;

const cores = availableParallelism();
const workers = process.env.CI ? cores : Math.max(1, Math.floor(cores / 2));

const run = Bun.spawn([process.execPath, "test", `--parallel=${workers}`, `--timeout=${TIMEOUT_MS}`, ...process.argv.slice(2)], {
  stdio: ["inherit", "inherit", "inherit"],
});
process.exit(await run.exited);
