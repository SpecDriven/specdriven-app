// Where plugins come from besides the tree (specs/app/plugins.feature.md "A
// plugin loads from a local folder", roadmap/plugin-architecture.md
// "Discovery, profile, installation"): a folder under `~/.specdriven/plugins`
// — installed from a marketplace, or linked by hand — a folder under the
// data repo's `.specdriven/plugins`, which travels with a team's repo and is
// trusted before its first load, and the paths the profile's `sources` name,
// the vibe-coded plugin under development. A hosted worker reads one folder
// and none of those: the one its image names (imagePluginsHome). Discovery
// reads each folder's package.json, and the image's list of server halves;
// the loader builds and mounts.

import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { readdir, readFile, stat } from "node:fs/promises";
import { pluginBelowMinimum } from "../builtin/manifests";
import { parsePackageManifest, type PluginManifest } from "../manifest";
import { INSTALL_RECORD_FILE, parseInstallRecord, type InstallRecord } from "../marketplace";

/** Where a filesystem plugin was found, in load order. */
export type SourceKind = "home" | "repo" | "path" | "image";

export interface DiscoveredPlugin {
  /** The manifest's id, or the folder's name while the manifest fails to parse. */
  id: string;
  dir: string;
  source: SourceKind;
  manifest?: PluginManifest;
  /** Where a marketplace install came from, for a folder that has the record. */
  install?: InstallRecord;
  /** Why the folder cannot load: no manifest, one the app refuses, a version too old for it, a duplicate id. */
  error?: string;
  /** The error is its version, older than the oldest this app loads (pluginBelowMinimum). */
  tooOld?: true;
  /** The image's own list lets a hosted worker run this plugin's server half (imageServerHalves). */
  serverHalfAllowed?: boolean;
}

/** `~/.specdriven`, or SPECDRIVEN_HOME (the tests' sandbox, the demo's root). */
export function specdrivenHome(): string {
  return process.env.SPECDRIVEN_HOME || join(homedir(), ".specdriven");
}

/** Where installed and hand-linked plugins live: `~/.specdriven/plugins/<id>`. */
export function pluginsHome(): string {
  return join(specdrivenHome(), "plugins");
}

/**
 * The plugins the hosted image carries, a folder each: SPECDRIVEN_IMAGE_PLUGINS,
 * set by Dockerfile.hosted, or null when the image has none. The operator's
 * folder, outside every person's home, and the one a hosted worker reads
 * (docs/hosted-tenant-isolation.md "Plugins the image carries").
 */
export function imagePluginsHome(): string | null {
  const dir = process.env.SPECDRIVEN_IMAGE_PLUGINS?.trim();
  return dir && isAbsolute(dir) ? dir : null;
}

/**
 * The file in the image's folder that names the plugins whose server half a
 * hosted worker may run: a JSON list of ids, written as the image is built
 * from the reviewed list in src/gateway/imagePlugins.ts. It lies beside the
 * code it vouches for, which root owns and no worker can change.
 */
export const SERVER_HALVES_FILE = "server-halves.json";

/** The ids SERVER_HALVES_FILE names; none when it is missing or is not a list. */
async function imageServerHalves(image: string): Promise<Set<string>> {
  try {
    const ids: unknown = JSON.parse(await readFile(join(image, SERVER_HALVES_FILE), "utf8"));
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** Where the app keeps the halves it built, by plugin and revision. */
export function pluginBuildHome(): string {
  return join(specdrivenHome(), "plugin-builds");
}

/** Where the marketplace clones live: `~/.specdriven/marketplaces/<name>`. */
export function marketplacesHome(): string {
  return join(specdrivenHome(), "marketplaces");
}

/** A plugin id as a folder name: the scope's `/` cannot be one. */
export function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, "_");
}

/** A data repo's own plugins folder: `<repo>/.specdriven/plugins`. */
export function repoPluginsDir(dataDir: string): string {
  return join(dataDir, ".specdriven", "plugins");
}

export interface DiscoveryOptions {
  /** The data repo, when one is configured, for its `.specdriven/plugins`. */
  dataDir: string | null;
  /**
   * Every open data repo, when several are
   * (specs/app/multiple-windows.feature.md): each one's `.specdriven/plugins`
   * is read, in this order. In place of `dataDir`.
   */
  dataDirs?: readonly string[];
  /** The profile's `sources`: explicit plugin folders. */
  paths: readonly string[];
  /** A hosted worker's one folder (imagePluginsHome): read alone, in place of all the others. */
  image?: string | null;
  appVersion: string;
}

/**
 * Every plugin folder the three sources hold, in load order: the home
 * folder, the data repo's, then the explicit paths. A second folder with an
 * id already taken is reported, not loaded — the first source wins. With
 * `image`, that folder's plugins and no others.
 */
export async function discoverPlugins(opts: DiscoveryOptions): Promise<DiscoveredPlugin[]> {
  const found: DiscoveredPlugin[] = [];
  const dataDirs = opts.dataDirs ?? (opts.dataDir ? [opts.dataDir] : []);
  const roots: [string, SourceKind][] = opts.image
    ? [[opts.image, "image"]]
    : [[pluginsHome(), "home"], ...dataDirs.map((dir): [string, SourceKind] => [repoPluginsDir(dir), "repo"])];
  for (const [root, source] of roots) {
    for (const dir of await subfolders(root)) {
      const plugin = await readPluginFolder(dir, source, opts.appVersion);
      if (plugin) found.push(plugin);
    }
  }
  for (const path of opts.image ? [] : opts.paths) {
    const dir = resolve(path);
    const plugin =
      (await readPluginFolder(dir, "path", opts.appVersion)) ??
      ({ id: folderName(dir), dir, source: "path", error: `No package.json in ${dir}` } as const);
    found.push(plugin);
  }
  if (opts.image) {
    const allowed = await imageServerHalves(opts.image);
    for (const plugin of found) if (allowed.has(plugin.id)) plugin.serverHalfAllowed = true;
  }
  const seen = new Map<string, DiscoveredPlugin>();
  for (const plugin of found) {
    const first = seen.get(plugin.id);
    if (first && !plugin.error) {
      plugin.error = `Another plugin already has the id "${plugin.id}" (${first.dir})`;
    } else if (!first) {
      seen.set(plugin.id, plugin);
    }
  }
  return found;
}

/**
 * A folder as a plugin: its package.json read as a manifest, or the reason
 * it cannot be. Null when there is no package.json at all — a folder that
 * is not a plugin.
 */
export async function readPluginFolder(
  dir: string,
  source: SourceKind,
  appVersion: string,
): Promise<DiscoveredPlugin | null> {
  const file = join(dir, "package.json");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { id: folderName(dir), dir, source, error: `package.json does not parse: ${(e as Error).message}` };
  }
  const install = await readInstallRecord(dir);
  try {
    const manifest = parsePackageManifest(raw, appVersion);
    // Kept with its manifest: Settings names the plugin and the version it is at.
    const old = pluginBelowMinimum(manifest.id, manifest.version);
    return {
      id: manifest.id,
      dir,
      source,
      manifest,
      ...(install ? { install } : {}),
      ...(old ? { error: old, tooOld: true as const } : {}),
    };
  } catch (e) {
    const named = (raw as { specdriven?: { id?: unknown }; name?: unknown } | null)?.specdriven?.id;
    const id = typeof named === "string" && named ? named : folderName(dir);
    return { id, dir, source, ...(install ? { install } : {}), error: (e as Error).message };
  }
}

/** The install record a marketplace install left in the folder, if any. */
export async function readInstallRecord(dir: string): Promise<InstallRecord | null> {
  try {
    return parseInstallRecord(JSON.parse(await readFile(join(dir, INSTALL_RECORD_FILE), "utf8")));
  } catch {
    return null;
  }
}

function folderName(dir: string): string {
  return dir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || dir;
}

/** The directories directly under a folder, dotfiles skipped; none for a missing folder. */
async function subfolders(root: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const name of names.sort()) {
    if (name.startsWith(".")) continue;
    const dir = join(root, name);
    try {
      // stat follows a symlink: a folder linked by hand counts.
      if ((await stat(dir)).isDirectory()) dirs.push(dir);
    } catch {
      // gone between readdir and stat
    }
  }
  return dirs;
}
