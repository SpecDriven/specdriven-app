// Runs before every test file (bunfig.toml). Pins PATH so the developer's
// own gh installation cannot change which git engine the suite runs on
// (tests/helpers/binPath.ts). Stale package copies are cleared before this
// file's imports load anything (tests/helpers/preloadModules.ts).

import { beforeEach } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setPermanentMarketplacesForTests } from "../../src/plugins/marketplace";
import { setAppSignIn } from "../../src/server/git/access";
import { isolatePath } from "./binPath";

isolatePath();

// The home settings file (src/server/state.ts homeStatePath) is where
// writeState lands whenever a test's SPECDRIVEN_ROOT has no settings file of
// its own — so a test that set only the root overwrote the developer's real
// ~/.specdriven/settings.yaml, pointing the installed app at a deleted temp
// folder (2026-11-09). Every test gets an empty home of its own; the tests
// that need a particular one still set SPECDRIVEN_HOME themselves.
process.env.SPECDRIVEN_HOME = mkdtempSync(join(tmpdir(), "specdriven-test-home-"));

// The developer's own git config stays out of every test: the app signs its
// commits wherever git's config does (src/server/git/signing.ts), and a
// `commit.gpgsign` there would sign — and re-author — the commits of every
// test that makes one; a signing setup that cannot run (no gpg, a locked
// key) would fail them all. An empty file, as on a build machine that has
// none; the tests of a global config point git at their own.
const gitConfigDir = mkdtempSync(join(tmpdir(), "specdriven-test-gitconfig-"));
writeFileSync(join(gitConfigDir, "gitconfig"), "");
process.env.GIT_CONFIG_GLOBAL = join(gitConfigDir, "gitconfig");

// File logging (src/server/telemetry.ts) is on by default; tests must not
// write into the developer's real ~/.specdriven/logs. Tests of the file sink
// itself opt back in with their own SPECDRIVEN_LOG_FILE / SPECDRIVEN_LOG_DIR.
process.env.SPECDRIVEN_LOG_FILE ??= "0";

// The agent plugins the app installs at start for the commands it finds
// (src/plugins/host/autoInstall.ts) would clone the marketplace from
// GitHub: no test start reaches out. The one test of that start swaps the
// marketplace for a fake and clears this (tests/autoInstall.test.ts).
process.env.SPECDRIVEN_NO_AUTO_INSTALL ??= "1";

// The SpecDriven marketplace is on every list (src/plugins/marketplace.ts
// withDefaultMarketplaces), so a test naming a local marketplace would clone
// it from GitHub as well. Off here; the tests of the default turn it back on.
setPermanentMarketplacesForTests([]);

// A stand-in server that names no address listens on every one, and on macOS
// the system can then give it a port another process already holds on
// 127.0.0.1 alone. Requests to 127.0.0.1:<port> go to that other server.
// With the test files spread over worker processes (`bun run test`) the other
// process is another test file's server: a GitHub stub got a malformed answer
// that way (tests/issuesTokenHost.test.ts, 2026-12-23). Two servers that both
// name 127.0.0.1 never share a port, so a server started in a test without an
// address gets that one.
const serve = Bun.serve;
Bun.serve = ((options: { hostname?: string; unix?: string }) =>
  serve((options.hostname || options.unix ? options : { ...options, hostname: "127.0.0.1" }) as Parameters<typeof serve>[0])) as typeof Bun.serve;

// What the system git and built-in engines sign in with is applied from the
// settings file (src/server/git/access.ts) and outlives the test that
// applied it: a start on a file that names no access leaves git on this
// computer in effect, under which a token the next test file saves would be
// left out. Every test starts from the module's own default, the token; the
// tests of another access apply it themselves.
beforeEach(() => setAppSignIn("token"));
