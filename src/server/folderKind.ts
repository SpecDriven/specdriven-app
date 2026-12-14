// What kind of folder a path names (specs/ui/app-start.feature.md "one
// field opens a specification folder or a code repository"): the first-run
// screen has one field for both, and tells them apart by what is inside.
//
// - A specification folder is one specdriven.app keeps its data in: its
//   `.specdriven` folder holds the Automerge store or the data format
//   marker every set-up writes (src/server/dataFormat.ts). A `specs` folder
//   alone, or a `specs` symlink — the link a code repository carries to the
//   specs it implements (src/server/specsLink.ts) — does not make one.
// - Every other folder opens as a code repository; a file a well-known
//   build tool reads — Maven's pom.xml, npm's package.json, and so on —
//   names the tool. Nothing is asked: a folder is made a specification
//   folder on purpose, with File → Initialize as Specs Folder…
//   (specsSetUpRefusal, setUpSpecFolder).
//
// Reading only: nothing here writes, except initSpecFolder and
// setUpSpecFolder, which the caller runs once the user asked.

import { mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { AUTOMERGE_ROOT } from "./automerge/storeLayout";
import { DATA_FORMAT_FILE, LEGACY_DATA_FORMAT_FILE, stampDataFormat } from "./dataFormat";
import { writeTextFile } from "./fsx";
import { ensureProjectSettings, PROJECT_SETTINGS_FILE } from "./members";
import { looksLikeRepoUrl, parseGitHubUrl } from "./repo";
import { SPECS_FOLDER } from "./walk";

/** The folder a specification folder keeps the app's own data in. */
const SPEC_DATA_FOLDER = ".specdriven";

export type FolderKindVerdict =
  /** A repository url: cloned and opened as a specification folder. */
  | "url"
  /** `.specdriven` holds the Automerge store or the data format marker. */
  | "spec"
  /** Any other folder; `buildTool` names the build tool whose file is there. */
  | "code"
  /** Nothing at the path. */
  | "missing"
  /** Something other than a folder. */
  | "not-a-folder";

export interface FolderKindResult {
  kind: FolderKindVerdict;
  /** What to open: the input as typed, a leading `~` expanded. */
  open: string;
  /** The folder's absolute path; the input itself for a url. */
  path: string;
  /** The folder's own name, for the questions the screen asks. */
  name: string;
  /** For "code": the build tool whose file was found, e.g. "Maven". */
  buildTool?: string;
}

/**
 * Files at a repository's root that say a build tool works there, with the
 * tool's name. Exact names first; BUILD_FILE_SUFFIXES covers the tools whose
 * file carries the project's name (.NET, Xcode).
 */
export const BUILD_FILES: ReadonlyArray<readonly [file: string, tool: string]> = [
  ["pom.xml", "Maven"],
  ["mvnw", "Maven"],
  ["build.gradle", "Gradle"],
  ["build.gradle.kts", "Gradle"],
  ["settings.gradle", "Gradle"],
  ["settings.gradle.kts", "Gradle"],
  ["gradlew", "Gradle"],
  ["build.xml", "Ant"],
  ["build.sbt", "sbt"],
  ["package.json", "npm"],
  ["deno.json", "Deno"],
  ["deno.jsonc", "Deno"],
  ["bun.lock", "Bun"],
  ["bun.lockb", "Bun"],
  ["Cargo.toml", "Cargo"],
  ["go.mod", "Go"],
  ["pyproject.toml", "Python"],
  ["setup.py", "Python"],
  ["requirements.txt", "pip"],
  ["Pipfile", "Pipenv"],
  ["Gemfile", "Bundler"],
  ["Rakefile", "Rake"],
  ["composer.json", "Composer"],
  ["mix.exs", "Mix"],
  ["pubspec.yaml", "Dart"],
  ["Package.swift", "Swift Package Manager"],
  ["CMakeLists.txt", "CMake"],
  ["meson.build", "Meson"],
  ["Makefile", "Make"],
  ["makefile", "Make"],
  ["GNUmakefile", "Make"],
  ["justfile", "just"],
  ["Justfile", "just"],
  ["WORKSPACE", "Bazel"],
  ["WORKSPACE.bazel", "Bazel"],
  ["MODULE.bazel", "Bazel"],
  ["BUILD.bazel", "Bazel"],
  ["stack.yaml", "Stack"],
  ["build.zig", "Zig"],
];

const BUILD_FILE_SUFFIXES: ReadonlyArray<readonly [suffix: string, tool: string]> = [
  [".sln", ".NET"],
  [".csproj", ".NET"],
  [".fsproj", ".NET"],
  [".vbproj", ".NET"],
  [".xcodeproj", "Xcode"],
  [".xcworkspace", "Xcode"],
  [".cabal", "Cabal"],
  [".gemspec", "RubyGems"],
];

/** The build tool whose file is among `names`, or null. */
export function buildToolAmong(names: readonly string[]): string | null {
  return buildFileAmong(names)?.tool ?? null;
}

/** The first build tool's file among `names`, with its tool, or null. */
function buildFileAmong(names: readonly string[]): { file: string; tool: string } | null {
  const have = new Set(names);
  for (const [file, tool] of BUILD_FILES) if (have.has(file)) return { file, tool };
  for (const name of names) {
    for (const [suffix, tool] of BUILD_FILE_SUFFIXES) if (name.endsWith(suffix)) return { file: name, tool };
  }
  return null;
}

/** A leading `~` or `~/` as the home folder; anything else untouched. */
export function expandHome(input: string): string {
  return input === "~" || input.startsWith("~/") || input.startsWith("~\\") ? homedir() + input.slice(1) : input;
}

/**
 * Classify `input` — a path (relative ones against `rootDir`, as the data
 * folder setting reads them) or a repository url.
 */
export async function folderKind(input: string, rootDir: string): Promise<FolderKindResult> {
  const typed = input.trim();
  if (parseGitHubUrl(typed) || looksLikeRepoUrl(typed)) {
    return { kind: "url", open: typed, path: typed, name: typed };
  }
  const open = expandHome(typed);
  const path = resolve(rootDir, open);
  const base = { open, path, name: basename(path) };

  const s = await stat(path).catch(() => null);
  if (s === null) return { kind: "missing", ...base };
  if (!s.isDirectory()) return { kind: "not-a-folder", ...base };

  if (await isSpecDataFolder(path)) return { kind: "spec", ...base };
  const names = await readdir(path).catch(() => [] as string[]);
  const buildTool = buildToolAmong(names);
  return { kind: "code", ...base, ...(buildTool ? { buildTool } : {}) };
}

/**
 * Whether specdriven.app keeps a folder's specifications: its `.specdriven`
 * folder holds the Automerge store, or the data format marker that every
 * set-up writes (an empty store is not in git, the marker is).
 */
export async function isSpecDataFolder(dir: string): Promise<boolean> {
  const [store, yaml, json] = await Promise.all([
    stat(join(dir, AUTOMERGE_ROOT)).catch(() => null),
    stat(join(dir, DATA_FORMAT_FILE)).catch(() => null),
    stat(join(dir, LEGACY_DATA_FORMAT_FILE)).catch(() => null),
  ]);
  return store?.isDirectory() === true || yaml?.isFile() === true || json?.isFile() === true;
}

/** The files at a folder's root that make it a plugin marketplace (src/plugins/marketplace.ts, Claude Code's own). */
export const MARKETPLACE_FILES = ["marketplace.json", ".claude-plugin/marketplace.json"] as const;

/** A folder of source code: it is the code, never its specifications. */
const SOURCE_FOLDER = "src";

/**
 * Why a folder cannot be set up as a specification folder, or null when it
 * can (specs/app/code-repo-mode.feature.md "Initialize a code folder as a
 * specs folder", specs/app/extract-specs-from-code.feature.md "Target specs
 * repo is not initialized"): one already, a plugin marketplace, or a code
 * project — a `src` folder, or a build tool's file (BUILD_FILES).
 */
export async function specsSetUpRefusal(dir: string): Promise<string | null> {
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) return `There is no folder at ${dir}`;
  const name = basename(dir);
  if (await isSpecDataFolder(dir)) return `${name} is a specs folder already`;
  for (const file of MARKETPLACE_FILES) {
    if ((await stat(join(dir, file)).catch(() => null))?.isFile()) {
      return `${name} is a plugin marketplace (it has ${file}), not a specs folder`;
    }
  }
  if ((await stat(join(dir, SOURCE_FOLDER)).catch(() => null))?.isDirectory()) {
    return `${name} holds source code (it has a ${SOURCE_FOLDER} folder), not specs`;
  }
  const names = await readdir(dir).catch(() => [] as string[]);
  const buildFile = buildFileAmong(names);
  if (buildFile) return `${name} is a code project (it has ${buildFile.file}, ${buildFile.tool}'s), not a specs folder`;
  return null;
}

/**
 * Make a folder a specification folder: `.specdriven` and `specs` inside
 * it, each left alone when already there, and the data format marker that
 * says specdriven.app keeps it (isSpecDataFolder). The folder itself must
 * exist. Returns the marker files written, relative to the folder.
 */
export async function initSpecFolder(dir: string): Promise<string[]> {
  await mkdir(join(dir, SPEC_DATA_FOLDER), { recursive: true });
  await mkdir(join(dir, SPECS_FOLDER), { recursive: true });
  return (await stampDataFormat(dir)) ? [DATA_FORMAT_FILE, LEGACY_DATA_FORMAT_FILE] : [];
}

/**
 * Set a folder up as a specification folder, as a fresh one is made
 * (src/server/intentRepo.ts): its two folders and the data format marker,
 * project-settings.yaml, and a README when it has none — what is there is
 * left as it is. Returns the files written, relative to the folder, for a
 * commit of those alone.
 */
export async function setUpSpecFolder(dir: string, readme: (name: string) => string): Promise<string[]> {
  const written = await initSpecFolder(dir);
  if ((await ensureProjectSettings(dir)) === "created") written.push(PROJECT_SETTINGS_FILE);
  const hasReadme = (await readdir(dir)).some((n) => /^readme(\.[\w-]+)?$/i.test(n));
  if (!hasReadme) {
    await writeTextFile(join(dir, "README.md"), readme(basename(dir)));
    written.push("README.md");
  }
  return written;
}
