// The Claude Code hooks a code repo can be given from Project settings
// (specs/app/project-settings.feature.md "Claude Code hooks are added to a
// code repo"): this app's own scripts/test-links.ts and
// scripts/spec-discovery.ts, made to work in any repository.
//
//   test-links       every `[test: <name> : <url>#L<n> ]` link in the specs
//                    names the test at its anchor, and every test a branch
//                    adds is linked from a scenario. Links whose test only
//                    moved are re-anchored.
//   discover-specs   what the branch adds — exported functions and classes,
//                    HTTP routes, new files — that no scenario describes is
//                    handed back as specs to write.
//
// Behaviour counts as described when a scenario links a test file that names
// it. Finding the gap is mechanical, wording the scenario is not: that is
// left to the agent that just wrote the code.
//
// Bundled into one file and committed into the code repo, so it runs on a
// teammate's Node or Bun with nothing installed: Node's own modules and this
// app's pure ones are all it may import. After a change here, run
// `bun scripts/build-hooks.ts`.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isExcludedPath, isTestPath } from "../server/codePaths";
import { githubRepoOfRemoteUrl } from "../server/githubRepoUrl";
import { declaredTests, isTestName, languageOf, testNameAt, type TestLanguage } from "../server/testDeclarations";

// --- The checkout and its specs ---------------------------------------------------------

interface Checkout {
  /** The git checkout being worked in — a worktree, maybe. */
  top: string;
  /** Where the code repo sits in it: "" for its top, else `apps/shop/`. */
  prefix: string;
  /** The spec tree. */
  specs: string;
  /** `owner/name`, lowercased, of every GitHub remote: a link into any of them is a link into this repo. */
  repos: string[];
  /** What a new link's url starts with: `https://github.com/acme/shop/blob/main/`. */
  blob: string;
  branch: string;
  /** The commit the branch left the default branch at. */
  base: string;
}

function git(cwd: string, ...args: string[]): string | null {
  try {
    return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    }).trimEnd();
  } catch {
    return null;
  }
}

const commonDir = (cwd: string) => git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
const isDirectory = (path: string) => existsSync(path) && statSync(path).isDirectory();
const urlPath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The default branch, and the ref it is known by here. */
function defaultBranch(cwd: string): { branch: string; ref: string | null } {
  const head = git(cwd, "symbolic-ref", "--short", "refs/remotes/origin/HEAD");
  if (head) return { branch: head.replace(/^origin\//, ""), ref: head };
  for (const branch of ["main", "master"]) {
    if (git(cwd, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`)) return { branch, ref: `origin/${branch}` };
  }
  return { branch: "main", ref: null };
}

/**
 * The checkout at `cwd` of the repo the hooks are installed in (`project`),
 * or null: another repository, no spec tree on this computer, or no GitHub
 * remote for a link to point at. `specsArg` is the spec tree relative to
 * the code repo in its main checkout, which a worktree is somewhere else than.
 */
function findCheckout(cwd: string, project: string, specsArg: string): Checkout | null {
  const top = git(cwd, "rev-parse", "--show-toplevel");
  const common = commonDir(cwd);
  if (!top || !common || common !== commonDir(project)) return null;
  const prefix = git(project, "rev-parse", "--show-prefix") ?? "";
  const specs = [
    process.env.SPECDRIVEN_SPECS_DIR,
    resolve(dirname(common), prefix, specsArg),
    resolve(project, specsArg),
    join(top, prefix, "specs"),
  ].find((dir) => dir && isDirectory(dir));
  if (!specs) return null;

  const remotes = (git(cwd, "remote") ?? "").split("\n").filter(Boolean);
  const urls = new Map(remotes.map((name) => [name, githubRepoOfRemoteUrl(git(cwd, "remote", "get-url", name) ?? "")]));
  const repo = urls.get("origin");
  if (!repo) return null;
  const { branch, ref } = defaultBranch(cwd);
  return {
    top: realpathSync(top),
    prefix,
    specs: realpathSync(specs),
    repos: [...urls.values()].flatMap((r) => (r ? [`${r.owner}/${r.name}`.toLowerCase()] : [])),
    blob: `${repo.url}/blob/${urlPath(branch)}/`,
    branch,
    base: (ref && git(cwd, "merge-base", "HEAD", ref)) || "HEAD",
  };
}

/** Whether a file is a test in a language whose tests can be read. */
export function isTestFile(path: string): boolean {
  if (languageOf(path) === null || isExcludedPath(path)) return false;
  return isTestPath(path) || /_test\.go$/.test(path) || /(?:Test|Tests|IT)\.kts?$/.test(path);
}

/** Whether a file holds behaviour a scenario could describe. */
export function isSourceFile(path: string): boolean {
  if (languageOf(path) === null || isExcludedPath(path) || isTestFile(path)) return false;
  return !/\.d\.[mc]?ts$|\.config\.[mc]?[jt]s$|\.stories\.[jt]sx?$|(?:^|\/)(?:scripts|docs|examples|migrations)\//.test(path);
}

const pathspec = (c: Checkout) => ["--", c.prefix || "."];
const lines = (text: string | null) => (text ?? "").split("\n").filter(Boolean);

/** The repo's files git tracks or would, relative to the checkout's top. */
function repoFiles(c: Checkout, ...which: string[]): string[] {
  return lines(git(c.top, "ls-files", ...which, "--exclude-standard", ...pathspec(c)));
}

/** A reader of the checkout's files, each read once; null for one that is not there. */
function reader(c: Checkout): (path: string) => string | null {
  const cache = new Map<string, string | null>();
  return (path) => {
    if (!cache.has(path)) {
      let text: string | null = null;
      try {
        text = readFileSync(join(c.top, path), "utf8");
      } catch {
        // Not there, or not a file.
      }
      cache.set(path, text);
    }
    return cache.get(path)!;
  };
}

/** Every markdown file in the spec tree. */
function specFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) specFiles(path, out);
    else if (entry.isFile() && entry.name.endsWith(".md")) out.push(path);
  }
  return out;
}

const specName = (c: Checkout, file: string) => relative(dirname(c.specs), file).split(sep).join("/");

// --- Links ------------------------------------------------------------------------------

const TOKEN = /\[test:\s*([^\]\n]*?)\s*\]/g;
const BLOB_URL = /^(https:\/\/[^/\s]+\/([^/\s]+)\/([^/\s]+)\/blob\/)([^#?\s]+)(?:\?[^#\s]*)?#L(\d+)(?:-L\d+)?$/;

interface Link {
  /** 1-based line in the spec file. */
  specLine: number;
  /** The token's text as written. */
  text: string;
  name: string | null;
  /** The url up to the file's path. */
  prefix: string;
  /** The test file, relative to the checkout's top. */
  path: string;
  line: number;
}

/** Whether index `at` of `line` falls inside an inline code span. */
const inCode = (line: string, at: number) => (line.slice(0, at).match(/`/g)?.length ?? 0) % 2 === 1;

/** Runs `each` over the test tokens of a spec's text that are not in code, putting what it answers in their place. */
function mapTokens(text: string, each: (inner: string, specLine: number) => string | null): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      if (fenced) return line;
      return line.replace(TOKEN, (token, inner: string, at: number) => {
        const to = inCode(line, at) ? null : each(inner, i + 1);
        return to === null ? token : `[test: ${to} ]`;
      });
    })
    .join("\n");
}

/** The links a spec's text carries into this repo's files. */
export function linksIn(text: string, c: Pick<Checkout, "repos" | "branch">): Link[] {
  const links: Link[] = [];
  mapTokens(text, (inner, specLine) => {
    const ref = inner.match(/^(?:([^:]*?)\s*:\s*)?(https:\/\/\S+)$/);
    const url = ref?.[2]!.match(BLOB_URL);
    if (!url || !c.repos.includes(`${url[2]}/${url[3]}`.toLowerCase())) return null;
    // A url does not say where its ref ends: the default branch, which may
    // hold slashes, else one segment.
    const rest = url[4]!;
    const own = `${urlPath(c.branch)}/`;
    const refLength = rest.startsWith(own) ? own.length : rest.indexOf("/") + 1;
    if (refLength === 0) return null;
    links.push({
      specLine,
      text: inner,
      name: ref![1]?.trim() || null,
      prefix: url[1]! + rest.slice(0, refLength),
      path: decoded(rest.slice(refLength)),
      line: Number(url[5]),
    });
    return null;
  });
  return links;
}

/**
 * Whether a link's name names a declared title. A template title stands for
 * every title it can produce, so a name matches its pattern, or its fixed
 * text up to the first `${`.
 */
export function sameTest(name: string, title: string): boolean {
  if (name === title) return true;
  if (!title.includes("${")) return false;
  const pattern = title.split(/\$\{[^}]*\}/).map(escapeRegExp).join(".+?");
  if (new RegExp(`^${pattern}$`).test(name)) return true;
  const head = title.slice(0, title.indexOf("${")).replace(/[\s(\[{,:—-]+$/, "");
  return head.length > 0 && name === head;
}

/** Whether a file still spells a test's name where a declaration would, in a form declaredTests does not read. */
function mentions(source: string, name: string, language: TestLanguage): boolean {
  const spelled = escapeRegExp(name);
  return new RegExp(language === "javascript" ? `(['"\`])${spelled}\\1` : `\\b${spelled}\\b\`?\\s*\\(`).test(source);
}

type Verdict =
  | { kind: "ok" }
  | { kind: "fix"; name: string; path: string; line: number; why: string }
  | { kind: "broken"; why: string };

/** What to do about one link, given the repo's files and the test files to search for a test that moved. */
function judge(link: Link, read: (path: string) => string | null, testFiles: () => string[]): Verdict {
  const source = read(link.path);
  const language = languageOf(link.path);
  if (!language) return source === null ? { kind: "broken", why: `${link.path} no longer exists` } : { kind: "ok" };
  const at = source === null ? null : testNameAt(source, link.line, language);
  const name = link.name ?? at;
  if (!name || !isTestName(name)) {
    return {
      kind: "broken",
      why: at ? `the test at the anchor, "${at}", has a name a link cannot carry (no ":" or "]")` : "a bare url with no test at its anchor",
    };
  }
  const declared = (text: string, path: string) =>
    declaredTests(text, languageOf(path)!).filter((t) => sameTest(name, t.name)).map((t) => t.line);

  if (source !== null) {
    const found = declared(source, link.path);
    if (link.name && found.includes(link.line)) return { kind: "ok" };
    if (found.length) {
      const line = found.reduce((a, b) => (Math.abs(b - link.line) < Math.abs(a - link.line) ? b : a));
      return { kind: "fix", name, path: link.path, line, why: link.name ? `moved from line ${link.line}` : "named the test" };
    }
    if (link.name && mentions(source, name, language)) return { kind: "ok" };
  }
  const elsewhere = testFiles().flatMap((path) => {
    const text = path === link.path ? null : read(path);
    return text === null ? [] : declared(text, path).map((line) => ({ path, line }));
  });
  if (elsewhere.length === 1) return { kind: "fix", name, ...elsewhere[0]!, why: `moved from ${link.path}` };
  if (source === null) return { kind: "broken", why: `${link.path} no longer exists` };
  return {
    kind: "broken",
    why: elsewhere.length
      ? `no test "${name}" in ${link.path}, and ${elsewhere.length} other files declare one`
      : `no test "${name}" in ${link.path} (renamed or deleted?)`,
  };
}

interface LinkReport {
  fixed: string[];
  broken: string[];
  /** Tests the branch added that no scenario links to. */
  unlinked: string[];
}

/** The test files the branch changed, committed or not — the old name of a renamed one too. */
function changedTests(c: Checkout): string[] {
  const tracked = lines(git(c.top, "diff", "--name-only", "--no-renames", c.base, ...pathspec(c)));
  return [...new Set([...tracked, ...repoFiles(c, "--others")])].filter(isTestFile);
}

/**
 * Check the links into `only`, re-anchoring in the specs those whose test
 * moved. `added` also lists the tests in those files that are new since the
 * branch's base and linked from no scenario.
 */
function checkLinks(c: Checkout, only: string[], added: boolean): LinkReport {
  const read = reader(c);
  let files: string[] | null = null;
  const testFiles = () => (files ??= repoFiles(c, "--cached", "--others").filter(isTestFile));
  const report: LinkReport = { fixed: [], broken: [], unlinked: [] };
  const linked: { path: string; name: string }[] = [];

  for (const spec of specFiles(c.specs)) {
    const text = readFileSync(spec, "utf8");
    const rewrites = new Map<string, string>();
    for (const link of linksIn(text, c)) {
      let now = { path: link.path, name: link.name ?? "" };
      if (only.includes(link.path)) {
        const verdict = judge(link, read, testFiles);
        const where = `${specName(c, spec)}:${link.specLine}`;
        if (verdict.kind === "broken") {
          report.broken.push(`${where} [test: ${link.name ?? "(no name)"} : ${link.path}#L${link.line} ] — ${verdict.why}`);
        } else if (verdict.kind === "fix") {
          now = { path: verdict.path, name: verdict.name };
          rewrites.set(link.text, `${verdict.name} : ${link.prefix}${urlPath(verdict.path)}#L${verdict.line}`);
          report.fixed.push(`${where} "${verdict.name}" → ${verdict.path}#L${verdict.line} (${verdict.why})`);
        }
      }
      linked.push(now);
    }
    if (rewrites.size) writeFileSync(spec, mapTokens(text, (inner) => rewrites.get(inner) ?? null));
  }

  if (!added) return report;
  // A test that moved here from another file the branch changed is not new.
  const before = new Set(
    only.flatMap((path) => declaredTests(git(c.top, "show", `${c.base}:${path}`) ?? "", languageOf(path)!).map((t) => t.name)),
  );
  for (const path of only) {
    const source = read(path);
    if (source === null) continue;
    for (const t of declaredTests(source, languageOf(path)!)) {
      if (before.has(t.name) || linked.some((l) => l.path === path && sameTest(l.name, t.name))) continue;
      const reword = isTestName(t.name) ? "" : ' — its title has ":" or "]", which a link cannot carry; reword it first';
      report.unlinked.push(`${path}#L${t.line} "${t.name}"${reword}`);
    }
  }
  return report;
}

// --- New behaviour ----------------------------------------------------------------------

/** A new file below this, exporting nothing, is plumbing rather than behaviour. */
const MIN_NEW = 15;
/** How many files the report names, and gaps in one file, before it counts the rest. */
const MAX_FILES = 12;
const MAX_GAPS = 8;
/** How many features it offers as the place a new scenario might belong. */
const RELATED = 3;

export interface Gap {
  kind: "route" | "export" | "file";
  /** The route, the exported name, or the file. */
  name: string;
  /** Test files that exercise it, none of them linked from a scenario. */
  tests: string[];
}

interface Change {
  path: string;
  isNew: boolean;
  added: number;
  gaps: Gap[];
  /** Features that already describe this file, most closely first. */
  related: string[];
}

/** One file of a diff, with the lines it gained and lost. */
interface Hunk {
  path: string;
  isNew: boolean;
  added: string[];
  removed: string[];
}

/** The files of a `git diff -U0`, headers told from content by the line counts each `@@` gives. */
export function parseDiff(diff: string): Hunk[] {
  const out: Hunk[] = [];
  let isNew = false;
  let current: Hunk | null = null;
  let minus = 0;
  let plus = 0;
  for (const line of diff.split("\n")) {
    if (minus > 0 && line.startsWith("-")) {
      minus--;
      current?.removed.push(line.slice(1));
    } else if (plus > 0 && line.startsWith("+")) {
      plus--;
      current?.added.push(line.slice(1));
    } else if (line.startsWith("diff --git ")) {
      isNew = false;
      current = null;
    } else if (line.startsWith("new file mode")) {
      isNew = true;
    } else if (line.startsWith("+++ b/")) {
      // git ends a name holding a space with a tab.
      current = { path: line.slice(6).replace(/\t$/, ""), isNew, added: [], removed: [] };
      out.push(current);
    } else {
      const at = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
      if (at) {
        minus = Number(at[1] ?? 1);
        plus = Number(at[2] ?? 1);
      }
    }
  }
  return out;
}

/** What a line puts on offer to the rest of the program, per language. Types and interfaces are shapes, not behaviour. */
const EXPORTED: Record<TestLanguage, RegExp[]> = {
  javascript: [/^\s*export\s+(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|const)\s+([A-Za-z_$][\w$]*)/],
  python: [/^(?:async\s+)?(?:def|class)\s+([A-Za-z]\w*)/],
  go: [/^func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)\s*[([]/],
  java: [
    /^\s*public\s+(?:(?:static|final|abstract|sealed)\s+)*(?:class|record)\s+(\w+)/,
    /^\s*public\s+(?:(?:static|final|abstract|synchronized)\s+)*(?:<[^>]+>\s+)?[\w.]+(?:<.*>)?(?:\[\])*\s+(\w+)\s*\(/,
  ],
  kotlin: [
    /^\s*(?:(?:public|open|abstract|sealed|data)\s+)*(?:class|object)\s+(\w+)/,
    /^\s*(?:(?:public|open|abstract|suspend|inline|operator|infix)\s+)*fun\s+(?:<[^>]+>\s*)?(?:[\w<>?]+\.)?(\w+)\s*\(/,
  ],
};
/** Methods every class has: nobody writes a scenario for a getter. */
const ACCESSOR = /^(?:(?:get|set|is|has|with)[A-Z]\w*|toString|equals|hashCode|compareTo|main)$/;

const ROUTES: RegExp[] = [
  // `["GET", "/api/widgets", list]`
  /\[\s*["'](GET|PUT|POST|PATCH|DELETE)["']\s*,\s*["'](\/[^"']+)["']/,
  // `app.get("/widgets", …)`, `@router.post("/widgets")`, `r.GET("/widgets", …)`
  /\b(?:app|router|server|fastify|routes?|r|bp)\.(get|put|post|patch|delete|route)\s*\(\s*["'`](\/[^"'`]+)["'`]/i,
  // `@GetMapping("/widgets")`
  /@(Get|Put|Post|Patch|Delete|Request)Mapping\s*\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"(\/?[^"]+)"/,
];

/** The behaviour some lines put on offer. */
export function surface(text: string[], language: TestLanguage): { exports: string[]; routes: string[] } {
  const exports = new Set<string>();
  const routes = new Set<string>();
  const accessors = language === "java" || language === "kotlin";
  for (const line of text) {
    const name = EXPORTED[language].map((re) => line.match(re)?.[1]).find(Boolean);
    if (name && !(accessors && ACCESSOR.test(name))) exports.add(name);
    const route = ROUTES.map((re) => line.match(re)).find(Boolean);
    if (route) routes.add(`${/^(?:route|request)$/i.test(route[1]!) ? "ANY" : route[1]!.toUpperCase()} ${route[2]}`);
  }
  return { exports: [...exports], routes: [...routes] };
}

const names = (test: string, word: string) => new RegExp(`(?<![\\w$])${escapeRegExp(word)}(?![\\w$])`).test(test);

/**
 * Whether a test exercises a piece of surface: an export named as a whole
 * word, a route called by its path up to its first parameter, so
 * `POST /widgets/:id/archive` is reached by `/widgets/abc/archive`.
 */
export function exercises(test: string, kind: Gap["kind"], name: string): boolean {
  if (kind !== "route") return names(test, name);
  const path = name.slice(name.indexOf(" ") + 1).split(/\/[:{<]/)[0]!;
  return path.length > 1 && test.includes(path);
}

/** What a test would call a source file by: its name without the extension, or its folder's for an index. */
function stemOf(path: string): string {
  const parts = path.split("/");
  const stem = parts.at(-1)!.replace(/\.\w+$/, "");
  return /^(?:index|__init__|mod)$/.test(stem) && parts.length > 1 ? parts.at(-2)! : stem;
}

/** What the branch added that no scenario describes. */
function discover(c: Checkout): Change[] {
  const read = reader(c);
  const diff = git(c.top, "diff", "-U0", "-M", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", c.base, ...pathspec(c));
  const hunks = [
    ...parseDiff(diff ?? ""),
    ...repoFiles(c, "--others").filter(isSourceFile).map((path): Hunk => ({ path, isNew: true, added: (read(path) ?? "").split("\n"), removed: [] })),
  ].filter((h) => isSourceFile(h.path));
  if (!hunks.length) return [];

  const tests = new Map<string, string>();
  for (const path of repoFiles(c, "--cached", "--others").filter(isTestFile)) {
    const text = read(path);
    if (text !== null) tests.set(path, text);
  }
  // Test file → the features whose scenarios link into it, with how often.
  const linkedBy = new Map<string, Map<string, number>>();
  for (const spec of specFiles(c.specs)) {
    for (const link of linksIn(readFileSync(spec, "utf8"), c)) {
      const features = linkedBy.get(link.path) ?? new Map<string, number>();
      features.set(specName(c, spec), (features.get(specName(c, spec)) ?? 0) + 1);
      linkedBy.set(link.path, features);
    }
  }

  /** The gap a piece of surface leaves, or null when a linked test reaches it. */
  const gapOf = (kind: Gap["kind"], name: string, word = name): Gap | null => {
    const by = [...tests].filter(([, text]) => exercises(text, kind, word)).map(([path]) => path);
    return by.some((path) => linkedBy.has(path)) ? null : { kind, name, tests: by.sort() };
  };

  // What a line lost and another gained was changed or moved, not added.
  const lost = { exports: new Set<string>(), routes: new Set<string>() };
  for (const h of hunks) {
    const was = surface(h.removed, languageOf(h.path)!);
    was.exports.forEach((e) => lost.exports.add(e));
    was.routes.forEach((r) => lost.routes.add(r));
  }

  const changes: Change[] = [];
  for (const h of hunks) {
    const offered = surface(h.added, languageOf(h.path)!);
    const gaps = [
      ...offered.routes.filter((r) => !lost.routes.has(r)).map((r) => gapOf("route", r)),
      ...offered.exports.filter((e) => !lost.exports.has(e)).map((e) => gapOf("export", e)),
      // A new file of any substance that exports nothing still holds behaviour.
      ...(h.isNew && h.added.length >= MIN_NEW && !offered.exports.length && !offered.routes.length
        ? [gapOf("file", h.path, stemOf(h.path))]
        : []),
    ].filter((g): g is Gap => g !== null);
    if (!gaps.length) continue;
    const votes = new Map<string, number>();
    for (const [path, text] of tests) {
      if (!names(text, stemOf(h.path))) continue;
      for (const [feature, n] of linkedBy.get(path) ?? []) votes.set(feature, (votes.get(feature) ?? 0) + n);
    }
    const related = [...votes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, RELATED);
    changes.push({ path: h.path, isNew: h.isNew, added: h.added.length, gaps, related: related.map(([feature]) => feature) });
  }
  const weight = (x: Change) => x.gaps.length + (x.isNew ? 3 : 0);
  return changes.sort((a, b) => weight(b) - weight(a) || a.path.localeCompare(b.path));
}

// --- Saying it --------------------------------------------------------------------------

const list = (title: string, items: string[]) => (items.length ? `${title}\n${items.map((i) => `  - ${i}`).join("\n")}\n` : "");

function sayChanges(changes: Change[]): string {
  const say = (g: Gap) => {
    const what = g.kind === "file" ? "the file itself" : g.kind === "route" ? `route ${g.name}` : g.name;
    const more = g.tests.length > 3 ? ", …" : "";
    return `      ${what} — ${g.tests.length ? `exercised by ${g.tests.slice(0, 3).join(", ")}${more}, which no scenario links` : "no test names it"}`;
  };
  const shown = changes.slice(0, MAX_FILES).map((x) =>
    [
      `  - ${x.path} (${x.isNew ? `new file, ${x.added} lines` : `+${x.added} lines`})`,
      ...x.gaps.slice(0, MAX_GAPS).map(say),
      ...(x.gaps.length > MAX_GAPS ? [`      …and ${x.gaps.length - MAX_GAPS} more`] : []),
      ...(x.related.length ? [`      perhaps belongs in: ${x.related.join(", ")}`] : []),
    ].join("\n"),
  );
  if (changes.length > MAX_FILES) shown.push(`  - …and ${changes.length - MAX_FILES} more file(s)`);
  return shown.join("\n");
}

const linkForm = (c: Checkout) => `\`[test: <test title> : ${c.blob}<path>#L<line> ]\``;

const howToLink = (c: Checkout, check: string) =>
  `The specs are in ${c.specs}. A link is a ${linkForm(c)} line at the end of the scenario the test verifies; the ` +
  `title is the test's own, without ":" or "]". A test that verifies no scenario needs no link: say which, and why. ` +
  `Check with: ${check}`;

const howToWrite = (c: Checkout, check: string) =>
  `The specs are in ${c.specs}; the AGENTS.md beside that folder says how they are written: one feature per ` +
  "`<area>/<slug>.feature.md`, a `# <name>` heading, then scenarios `## S<n>: <name> @v1 [proposed]` numbered in file " +
  "order, with Given / When / Then steps. Put the behaviour in a feature that already covers the area, and start a new " +
  "file only for a new one. Never write `[published]` or `[implemented]`, or change a scenario that is either: those are a person's to set. " +
  `End each scenario with a ${linkForm(c)} line for every test that automates it. Describe what a user would notice, not ` +
  "the code. Anything listed that a user could never notice — a refactor, an internal helper, a build detail — needs no " +
  `spec: say which, and why, and stop. Check with: ${check}`;

// --- The hooks --------------------------------------------------------------------------

interface HookInput {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  stop_hook_active?: boolean;
  tool_input?: { file_path?: string };
}

/**
 * The items this session has not been asked about yet, remembered as asked.
 * A stop hook runs at the end of every turn: without this, "that needs no
 * spec" would be asked again after each answer.
 */
function notAsked(session: string | undefined, about: string, items: string[]): string[] {
  if (!session) return items;
  const dir = join(tmpdir(), "specdriven-hooks");
  const file = join(dir, `${session.replace(/[^\w-]/g, "")}-${about}.json`);
  let asked: string[] = [];
  try {
    asked = JSON.parse(readFileSync(file, "utf8")) as string[];
  } catch {
    // The session's first time.
  }
  const fresh = items.filter((item) => !asked.includes(item));
  if (fresh.length) {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify([...asked, ...fresh]));
    } catch {
      // Asked again next time, then.
    }
  }
  return fresh;
}

const print = (output: unknown) => console.log(JSON.stringify(output));

/** After an edit to a test file: its links follow the tests that moved. */
function afterEdit(input: HookInput, project: string, specsArg: string, check: string): void {
  const file = input.tool_input?.file_path;
  if (!file) return;
  const abs = resolve(input.cwd ?? project, file);
  if (!existsSync(abs)) return;
  const c = findCheckout(dirname(abs), project, specsArg);
  if (!c) return;
  const path = relative(c.top, realpathSync(abs)).split(sep).join("/");
  if (!path.startsWith(c.prefix) || !isTestFile(path)) return;
  const report = checkLinks(c, [path], false);
  if (!report.fixed.length && !report.broken.length) return;
  const additionalContext =
    list(`Spec test links re-anchored after the edit to ${path}:`, report.fixed) +
    list(`Spec test links into ${path} that are now broken — fix the link (or the test) before finishing:`, report.broken) +
    (report.broken.length ? howToLink(c, check) : "");
  print({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } });
}

/** When the agent stops: the branch's tests are linked, and the links right. */
function stopForLinks(input: HookInput, c: Checkout, check: string): void {
  const report = checkLinks(c, changedTests(c), true);
  const note = report.fixed.length ? { systemMessage: `Re-anchored ${report.fixed.length} spec test link(s) to moved tests.` } : null;
  // One nudge per stop: an agent that already carried on for this may stop.
  const unlinked = input.stop_hook_active ? [] : notAsked(input.session_id, "links", report.unlinked);
  if (input.stop_hook_active || (!report.broken.length && !unlinked.length)) {
    if (note) print(note);
    return;
  }
  const reason =
    list("Spec test links that no longer name the test at their anchor:", report.broken) +
    list("Tests added on this branch that no scenario links to — link each from the scenario it verifies:", unlinked) +
    howToLink(c, check);
  print({ decision: "block", reason, ...note });
}

/** When the agent stops: new behaviour has a scenario. */
function stopForSpecs(input: HookInput, c: Checkout, check: string): void {
  if (input.stop_hook_active) return;
  const changes = discover(c);
  const key = (x: Change, g: Gap) => `${x.path} ${g.kind} ${g.name}`;
  const fresh = new Set(notAsked(input.session_id, "specs", changes.flatMap((x) => x.gaps.map((g) => key(x, g)))));
  const left = changes
    .map((x) => ({ ...x, gaps: x.gaps.filter((g) => fresh.has(key(x, g))) }))
    .filter((x) => x.gaps.length);
  if (!left.length) return;
  print({
    decision: "block",
    reason: `This branch adds behaviour that no scenario describes yet. Write the specs before finishing.\n\n${sayChanges(left)}\n\n${howToWrite(c, check)}`,
  });
}

/** `--check`: the same looked up by hand, or by the agent once it has written the links. Exits 1 when something is left. */
function checkByHand(what: string, c: Checkout | null): number {
  if (!c) {
    console.error("No spec folder found for this repository, or it has no GitHub remote.");
    return 1;
  }
  if (what === "discover-specs") {
    const changes = discover(c);
    console.log(changes.length ? `No scenario describes:\n${sayChanges(changes)}` : "The specs describe everything this branch adds.");
    return changes.length ? 1 : 0;
  }
  const report = checkLinks(c, changedTests(c), true);
  const left = list("Broken:", report.broken) + list("New tests no scenario links to:", report.unlinked);
  console.log(list("Re-anchored:", report.fixed) + (left || "Every test this branch adds or changes is linked."));
  return left ? 1 : 0;
}

/**
 * `<test-links | discover-specs> --specs <path> [--check]`. As a hook it
 * reads the event from stdin and always succeeds: it must never get in the
 * way of the edit or the stop it follows. SPECDRIVEN_HOOKS=off silences it.
 */
export async function main(args: string[]): Promise<void> {
  const what = args[0] ?? "";
  const specsArg = args.includes("--specs") ? (args[args.indexOf("--specs") + 1] ?? "specs") : "specs";
  const script = fileURLToPath(import.meta.url);
  // <project>/.claude/hooks/<this file>
  const project = resolve(dirname(script), "..", "..");
  if (args.includes("--check")) {
    process.exitCode = checkByHand(what, findCheckout(process.cwd(), project, specsArg) ?? findCheckout(project, project, specsArg));
    return;
  }
  if (process.env.SPECDRIVEN_HOOKS === "off") return;
  try {
    let stdin = "";
    for await (const chunk of process.stdin) stdin += chunk;
    const input = JSON.parse(stdin || "{}") as HookInput;
    const runtime = "bun" in process.versions ? "bun" : "node";
    const check = `\`${runtime} "${script}" ${what} --check --specs "${specsArg}"\``;
    if (input.hook_event_name === "PostToolUse") {
      if (what === "test-links") afterEdit(input, project, specsArg, check);
      return;
    }
    const c = findCheckout(input.cwd ?? project, project, specsArg) ?? findCheckout(project, project, specsArg);
    if (!c) return;
    if (what === "test-links") stopForLinks(input, c, check);
    else if (what === "discover-specs") stopForSpecs(input, c, check);
  } catch (e) {
    console.error(`specdriven hook: ${e instanceof Error ? e.message : e}`);
  }
}
