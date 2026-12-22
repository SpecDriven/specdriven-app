// What a path in a code project says about the file: installed, built or
// generated rather than written, or a test. Shared by the spec extraction
// (src/server/intentModules.ts) and the hooks a code repo's Claude Code
// sessions run (src/hooks/specdrivenHooks.ts).
//
// Pure, and importing nothing: it is bundled into the hooks script.

/** Directories that hold what was installed, built or generated — never a project's own code. */
const EXCLUDED_DIRS = new Set([
  "node_modules",
  "bower_components",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "vendor",
  "third_party",
  "third-party",
  "generated",
  "__generated__",
  "__pycache__",
  "venv",
  "env",
  "site-packages",
]);

/** Whether a path lies in an installed, built, generated or hidden directory. */
export function isExcludedPath(path: string): boolean {
  const segments = path.split("/");
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]!;
    if (s.startsWith(".")) return true;
    if (i === segments.length - 1) break;
    if (EXCLUDED_DIRS.has(s) || s.endsWith(".egg-info")) return true;
  }
  return false;
}

const TEST_DIRS = new Set(["__tests__", "__mocks__", "test", "tests", "testing", "e2e", "cypress", "playwright", "spec"]);
const JAVA_TEST_SETS = new Set(["test", "it", "integrationTest", "integration-test", "testFixtures", "functionalTest"]);

/** Whether a file is a test, by the folder it sits in or by its name. */
export function isTestPath(path: string): boolean {
  const segments = path.split("/");
  const name = segments[segments.length - 1]!;
  for (let i = 0; i < segments.length - 1; i++) {
    if (TEST_DIRS.has(segments[i]!)) return true;
    if (segments[i] === "src" && JAVA_TEST_SETS.has(segments[i + 1] ?? "")) return true;
  }
  return (
    /\.(test|spec|e2e|cy)\.[A-Za-z]+$/.test(name) ||
    /^test_.*\.py$/.test(name) ||
    /_test\.py$/.test(name) ||
    name === "conftest.py" ||
    /(Test|Tests|IT|TestCase)\.java$/.test(name)
  );
}
