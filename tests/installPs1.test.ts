// Automates the static parts of specs/app/installation.feature.md "install on
// Windows from PowerShell": install.ps1 is read, not run.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const INSTALL_PS1 = join(import.meta.dir, "..", "install.ps1");

// --- what Windows PowerShell can read ----------------------------------------

test("install.ps1 is plain ASCII, which Windows PowerShell 5.1 reads as written", () => {
  // 5.1 reads a script file without a BOM in the legacy code page: an
  // ellipsis or a dash would reach the user as mojibake.
  const text = readFileSync(INSTALL_PS1, "utf8");
  const wide = [...text].map((ch, i) => [ch, i] as const).filter(([ch]) => ch.charCodeAt(0) > 0x7e || (ch < " " && ch !== "\n" && ch !== "\r"));
  expect(wide).toEqual([]);
});

// Releases live on the app's own repository (specs/app/installation.feature.md).
// Read off the script rather than run.
test("with no override, the releases come from SpecDriven/specdriven-app", () => {
  const text = readFileSync(INSTALL_PS1, "utf8");
  const fallback = text.match(/\$releasesUrl = if \(\$env:SPECDRIVEN_RELEASES_URL\) \{[^}]*\} else \{\s*'([^']*)'/);
  expect(fallback?.[1]).toBe("https://github.com/SpecDriven/specdriven-app/releases");
});
