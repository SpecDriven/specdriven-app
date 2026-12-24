// The host loader (specs/app/plugins.feature.md "A built-in module is a
// plugin like any other", "A plugin loads from a local folder"): one kernel
// context for the server, the core services on it, and the plugins mounted
// and unmounted as the profile — the ordered `plugins.enabled` list in
// settings — says. Built-in plugins ride in the tree; the others come from
// folders (src/plugins/host/sources.ts), are built by the app when it runs
// on Bun (src/plugins/host/build.ts), have their browser half served from
// `GET /plugins/<id>/client.js?rev=` and are rebuilt and remounted as their
// folder changes. Mounting is what adds a module's routes; disposing
// removes them, so a switched-off module answers 404 without any per-route
// check — the server refuses the module's requests, not just the UI.

import { watch, type FSWatcher } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { version as appVersion } from "../../../package.json";
import { Context, type Disposer, type Plugin, type Scope } from "../kernel";
import type { PluginManifest } from "../manifest";
import type { InstallRecord } from "../marketplace";
import {
  PROFILE_KEY,
  autoEnablePlugins,
  dataChecked,
  profileRepo,
  readProfile,
  seedFromData,
  switchedOffHere,
  writeProfile,
} from "../profile";
import aiRoutes from "../builtin/ai/host";
import { builtinHostPlugins } from "../builtin/host";
import { appServices, builtinManifests, profileManifests, retiredManifest } from "../builtin/manifests";
import { mountOrder, unmet, type ServiceMap, type ServiceParty, type Unmet } from "../requirements";
import * as hostSdk from "../sdk/host";
import { DOCUMENTS_EVENT, SDK_GLOBAL } from "../shared";
import { addSearchScope } from "../../server/search";
import { getAppRoot } from "../../server/paths";
import { currentWorkspace, detached, workspaces, type Workspace } from "../../server/workspace";
import { readState, updateState } from "../../server/state";
import type { SpecDrivenState } from "../../server/state";
import { secretStore, type SecretStore } from "../../server/secrets";
import { agents } from "./agents";
import { setPluginGateSource } from "./gate";
import { ai } from "./ai";
import { createPluginSettings, type PluginSettings } from "./pluginSettings";
import { safeId as secretSafeId } from "./sources";
import {
  asPlugin,
  createImportReaders,
  createLinkClaims,
  createRouteRegistry,
  createSessionParts,
  createShellPaths,
  createSyncHooks,
  type DataAccess,
  type PluginGate,
} from "./services";
import {
  discoverPlugins,
  pluginBuildHome,
  pluginsHome,
  readPluginFolder,
  repoPluginsDir,
  safeId,
  type DiscoveredPlugin,
  type SourceKind,
} from "./sources";
import { buildClient, buildHost, buildLazy, bundledReactReason, canBuild, revisionOf } from "./build";

export const host = new Context();

export const routes = createRouteRegistry();
export const shell = createShellPaths();
export const sync = createSyncHooks();
export const sessionParts = createSessionParts();
export const importReaders = createImportReaders();
export const linkClaims = createLinkClaims();
host.provide("routes", routes);
host.provide("shell", shell);
host.provide("sync", sync);
host.provide("search", { add: addSearchScope });
host.provide("sessions", sessionParts);
host.provide("importReaders", importReaders);
host.provide("linkClaims", linkClaims);
host.provide("agents", agents);
host.provide("ai", ai);
// The AI service's routes (src/plugins/builtin/ai, specs/agents/ai-service
// .feature.md "The service is part of the app"): mounted for good and as
// the app's own, so no folder's list names them and no switch or gate takes
// them away.
host.plugin(aiRoutes);

// `@specdriven/host` for the plugins' host halves: their builds point the
// specifier at a shim over this global (src/plugins/host/build.ts), so a
// plugin shares the server's modules — Automerge, the store, git — rather
// than bundling copies. Published before any plugin is imported.
{
  const g = globalThis as unknown as Record<string, { modules?: Record<string, unknown> } | undefined>;
  const sdk = (g[SDK_GLOBAL] ??= { modules: {} });
  sdk.modules = { ...sdk.modules, "@specdriven/host": hostSdk };
}

// A module's urls serve the shell whether it is on or off (a deep link to a
// switched-off tab lands in the app and goes home there), so the prefixes
// come from the manifests, not from `apply`.
for (const { manifest } of builtinHostPlugins) {
  for (const prefix of manifest.paths ?? []) shell.add(prefix);
}

/** Provided by api.ts once, since resolving the data dir is its business. */
export function provideDataAccess(data: DataAccess): void {
  if (host.get("data")) return;
  host.provide("data", data);
}

/** Where a plugin was loaded from — the one thing that tells a built-in apart. */
export type PluginSource = "builtin" | SourceKind;

/** One row of Settings → Plugins and of `GET /api/state`'s `plugins`. */
export interface PluginState {
  id: string;
  displayName: string;
  description: string;
  /** The plugin's version — a built-in's is the app's. */
  version: string;
  /** In the tree, always present, never uninstalled. */
  builtin: boolean;
  source: PluginSource;
  /** The plugin's folder; none for a built-in or a profile entry nothing provides. */
  dir?: string;
  /** Some source provides it; false for a profile entry nothing provides. */
  installed: boolean;
  /**
   * Whether the plugin may load: false for one under the data repo the user
   * has not trusted yet (specs/app/plugins.feature.md "A plugin loads from a
   * local folder").
   */
  trusted: boolean;
  /** Listed in the profile. */
  enabled: boolean;
  /** Mounted and applied — enabled, installed, and `apply` did not throw. */
  active: boolean;
  /** The browser half's url, revision included, while there is one to serve. */
  client?: string;
  /** The build's revision: a new one after every rebuild. */
  rev?: string;
  /** The urls of its on-demand parts by name, for a plugin that names some (manifest.lazy). */
  lazy?: Record<string, string>;
  /** What the manifest declares; shown, not enforced. */
  permissions?: string[];
  /** The shared services the plugin provides, with their contract versions. */
  provides?: ServiceMap;
  /** The shared services the plugin needs before it runs. */
  requires?: ServiceMap;
  /**
   * For a plugin that is on and not running because a service it requires
   * is not there: the sentence saying which, and what would bring it
   * (specs/app/plugins.feature.md "A plugin says which services it needs").
   */
  waitingFor?: string;
  error?: string;
}

/** What a plugin's host half is mounted with — a built-in's too. */
export interface HostConfig {
  manifest: PluginManifest;
  /** The plugin's folder; "" for a built-in, which has none. */
  dir: string;
  /** The plugin's own section of settings.yaml (src/plugins/host/pluginSettings.ts). */
  settings: PluginSettings;
  /** A named secret store of the plugin's, kept on this device apart from the settings. */
  secrets: (name: string) => SecretStore;
}

/** The config a plugin is mounted with; `dir` is "" for a built-in. */
export function hostConfigFor(manifest: PluginManifest, dir: string): HostConfig {
  const id = manifest.id;
  return {
    manifest,
    dir,
    settings: createPluginSettings(id, {
      readState: async () => (await readState(getAppRoot())) as Record<string, unknown>,
      updateState: (change) => updateState(change as (state: SpecDrivenState) => SpecDrivenState | null, getAppRoot()),
    }),
    secrets: (name) => secretStore(`${secretSafeId(id)}.${name}`),
  };
}

interface Built {
  rev: string;
  hostFile: string | null;
  clientFile: string | null;
  clientCode: string | null;
  /** The on-demand parts by name; read as they are asked for, not kept. */
  lazyFiles: Record<string, string>;
}

/** A filesystem plugin as the loader knows it between syncs. */
interface External {
  id: string;
  dir: string;
  source: SourceKind;
  manifest?: PluginManifest;
  /** Where a marketplace install came from, for a folder that has the record. */
  install?: InstallRecord;
  trusted: boolean;
  /** Why it is not running: from discovery, the build, or the mount. */
  error?: string;
  /** The error discovery reported, to tell it from a build or mount error. */
  discoveryError?: string;
  build?: Built;
  /** Its url prefixes on the shell, on or off, while it is installed. */
  shellOff: Disposer[];
  watcher?: FSWatcher;
  /** The data repo a `repo` plugin lives in: that folder's alone. */
  repo?: string;
}

const external = new Map<string, External>();
const mounted = new Map<string, { scope: Scope; rev?: string }>();
/**
 * The profile of each open folder as last synced — the enabled ids in tab
 * order — by the folder as the settings name it (profile.ts profileRepo),
 * "" for none. One entry, except in the desktop app with several windows
 * (specs/app/multiple-windows.feature.md "Background work"): every folder
 * keeps its own plugins, and what is mounted is all of them together.
 */
const profiles = new Map<string, string[]>();
/** Each of those folders' data dir, or null: a code repository, or none reachable. */
const folderDirs = new Map<string, string | null>();
/** The folder synced last: the open one wherever no window is behind the caller. */
let lastKey = "";
/** Mounts and unmounts happen one at a time; concurrent settings writes queue. */
let turn: Promise<void> = Promise.resolve();
let lastOptions: SyncOptions = {};

const keyOf = (state: Record<string, unknown>) => profileRepo(state) ?? "";

/** The folder the caller works for: its window's, else the one synced last. */
function keyNow(): string {
  const workspace = currentWorkspace();
  return workspace ? keyOf(workspace.folder as Record<string, unknown>) : lastKey;
}

/** The caller's folder's profile. */
function profileNow(): string[] {
  return profiles.get(keyNow()) ?? [];
}

/** Every plugin some open folder lists: what is mounted. */
function wanted(first: readonly string[] = []): string[] {
  return [...new Set([...first, ...[...profiles.values()].flat()])];
}

/** A plugin in a data repo's own folder is that folder's; the rest are everyone's. */
function visibleIn(entry: External, dataDir: string | null): boolean {
  return entry.source !== "repo" || entry.repo === undefined || entry.repo === dataDir;
}

/**
 * No gate anywhere: the read-only site (src/server/readOnly.ts), whose
 * projects all show the same built-in plugins and whose new snapshot of a
 * project is absorbed before any workspace names it.
 */
let ungated = false;

export function ungatePlugins(): void {
  ungated = true;
}

/**
 * The plugins a window's request may reach: its folder's. No gate for a
 * caller with no window behind it, nor for a folder not synced yet — its
 * page cannot name a plugin before /api/state, which syncs, has listed it.
 */
export function pluginGate(): PluginGate | undefined {
  if (ungated) return undefined;
  const workspace = currentWorkspace();
  const enabled = workspace ? profiles.get(keyOf(workspace.folder as Record<string, unknown>)) : undefined;
  return enabled ? gateOf(enabled) : undefined;
}
setPluginGateSource(pluginGate);

/**
 * A folder's gate: the plugins on its list, less one whose required service
 * no plugin on that list provides — the provider may be mounted for another
 * open folder, and what it serves is that folder's
 * (specs/app/plugins.feature.md "A plugin says which services it needs").
 */
function gateOf(enabled: readonly string[]): PluginGate {
  return (plugin) => enabled.includes(plugin) && unmetFor(plugin, enabled) === null;
}

/**
 * The plugins whose sync hooks run on a data dir: the ones its folder
 * lists. With several folders open a plugin one of them enabled must not
 * write its files into another — nor into a folder no window shows any
 * more, whose profile is forgotten. No gate while no window is registered.
 */
export function pluginGateFor(dir: string): PluginGate | undefined {
  if (ungated || workspaces().length === 0) return undefined;
  const key = [...folderDirs].find(([, d]) => d === dir)?.[0];
  const enabled = (key === undefined ? undefined : profiles.get(key)) ?? [];
  return gateOf(enabled);
}

export interface SyncOptions {
  /**
   * Look for plugins in the folders too — `~/.specdriven/plugins`, the data
   * repo's `.specdriven/plugins`, the profile's `sources`. Off by default.
   */
  sources?: boolean;
  /**
   * Read the profile's `sources` paths when scanning. On by default; off
   * in the hosted demo, whose plugins are its home folder's alone.
   */
  paths?: boolean;
  /**
   * A hosted worker's one plugin folder, the image's (sources.ts
   * imagePluginsHome), read in place of every other. Its plugins are loaded
   * from where they lie, and a server half runs only for the ones the image
   * names (docs/hosted-tenant-isolation.md "Plugins the image carries").
   */
  image?: string | null;
  /** The data repo, for its own plugins folder; null when none is configured. */
  dataDir?: string | null;
  /**
   * Make the folder's list from the data it holds, if that was never done
   * (specs/app/plugins.feature.md "A folder's plugins are picked from its
   * data the first time it opens"). Asked by the calls that open a folder
   * for its page — the state read and the settings write — and by no sync
   * that runs beside a request: storing the list is a settings write.
   */
  seed?: boolean;
  /**
   * With several windows open: the folders they show, as the settings name
   * them — the profiles kept besides this one — and their data repos, whose
   * plugins folders are read too. Absent, the folder synced is the only one.
   */
  open?: { keys: readonly string[]; dataDirs: readonly string[] };
  /**
   * Store the settings after the loader changed them — a plugin found for
   * the first time goes into the profile, so its tab appears at once.
   */
  persist?: (state: Record<string, unknown>) => Promise<void>;
  /**
   * Re-read the settings, for a rescan a folder change triggers. Called in
   * the rescan's turn (syncPluginsFrom), after the syncs asked before it.
   */
  readState?: () => Promise<Record<string, unknown>>;
  /**
   * Sync again, for that rescan, in place of `readState`: the folder open
   * may have changed since these options were put together, and with
   * several folders open each has its settings reading and its options —
   * which only the caller can put together. It reads the settings in the
   * sync's turn too (syncPluginsFrom).
   */
  resync?: () => Promise<void>;
}

/**
 * Bring the mounted plugins in line with the settings: mount what the
 * profile lists and is not there, in the profile's order, and dispose what
 * is there and no longer listed. A settings object from before the profile
 * (the per-module switches) is read as the matching list
 * (src/plugins/profile.ts). With `sources` on, the plugin folders are
 * scanned first and a plugin found for the first time is added to the
 * profile. Resolves once every newly mounted plugin has applied.
 */
export function syncPlugins(
  state: Record<string, unknown>,
  options: SyncOptions = {},
): Promise<void> {
  return inTurn(() => syncNow(state, options));
}

/**
 * The same, with the settings read once the sync's turn has come: for a
 * sync nothing asked for by writing them — a rescan a folder change
 * triggers. A sync still running may be about to store its folder's list
 * (the first look at its data, above); settings read before it has would
 * name the folder without a list, and the sync made from them, running
 * after it, would put "Specs alone" back in place of the list just picked.
 */
export function syncPluginsFrom(
  read: () => Promise<{ state: Record<string, unknown>; options: SyncOptions }>,
): Promise<void> {
  return inTurn(async () => {
    const { state, options } = await read();
    await syncNow(state, options);
  });
}

/** One at a time, after whatever was asked before; a failure is the caller's and stops nothing behind it. */
function inTurn(work: () => Promise<void>): Promise<void> {
  const run = turn.then(work);
  turn = run.catch(() => {});
  return run;
}

async function syncNow(state: Record<string, unknown>, options: SyncOptions): Promise<void> {
  // A rescan a folder change triggers is no folder being opened.
  lastOptions = { ...options, seed: false };
  const section = profileSection(state);
  let { enabled } = readProfile(state, profileManifests);
  let changed = false;
  const here = options.dataDir ?? null;
  const dataDirs = [...new Set([...(options.open?.dataDirs ?? []), ...(here ? [here] : [])])];

  // The first time a data folder is opened its list is made from the data
  // it holds (specs/app/plugins.feature.md "A folder's plugins are picked
  // from its data the first time it opens"): the built-ins with data go
  // on, and Specs goes off where it has none and another has some. Before
  // the folders' plugins and the self-enabling ones, which add to it.
  if (options.seed && here && isDataFolderProfile(state) && !dataChecked(state) && (await isDirectory(here))) {
    const seeded = seedFromData(state, enabled, await pluginsWithData(here), builtinManifests);
    if (seeded) {
      enabled = seeded;
      changed = true;
    }
  }

  if (options.sources || options.image) {
    const found = await discoverPlugins({
      image: options.image ?? null,
      dataDir: here,
      dataDirs,
      paths: options.paths === false ? [] : sourcePaths(section),
      appVersion,
    });
    const trusted = stringList(section.trusted);
    const seen = stringList(section.seen);
    const adopted = await absorbDiscovered(found, trusted, dataDirs);
    // A plugin found for the first time goes on in the open data folder's
    // list, at the end of the tab order, unless its manifest says it
    // starts off; one switched off later stays off — `seen`, kept for the
    // device, remembers the adoption, so other folders list it off. One the
    // list names already — a retired built-in the app installed because it
    // was on (src/plugins/host/autoInstall.ts) — is seen too, or removing
    // it would adopt it afresh while its folder is still there. One this
    // folder had on and switched off — a built-in before it was a folder —
    // stays off.
    let adoptedNew = false;
    for (const entry of adopted) {
      if (!entry.manifest || entry.error || !entry.trusted) continue;
      // Another open folder's own plugin is not this folder's to adopt.
      if (!visibleIn(entry, here)) continue;
      if (seen.includes(entry.id)) continue;
      seen.push(entry.id);
      const goesOn = entry.manifest.defaultEnabled && !switchedOffHere(state, entry.manifest, enabled);
      if (goesOn && !enabled.includes(entry.id)) enabled = [...enabled, entry.id];
      adoptedNew = true;
    }
    if (adoptedNew) {
      writeProfile(state, enabled, profileManifests);
      (state[PROFILE_KEY] as Record<string, unknown>).seen = seen;
      changed = true;
    }
    if (options.sources) watchFolders(options);
  } else {
    await absorbDiscovered([], [], dataDirs);
  }
  // The plugins that switch themselves on in a folder (manifest.autoEnable):
  // the coding agents, built in or installed, which have no tab to cost
  // the sidebar.
  const installed = [...external.values()]
    .filter((e) => e.manifest && e.trusted && !e.error && visibleIn(e, here))
    .map((e) => e.manifest!);
  const auto = autoEnablePlugins(state, enabled, [...profileManifests, ...installed]);
  if (auto) {
    enabled = auto;
    changed = true;
  }
  if (changed) await options.persist?.(state);
  // This folder's profile, beside those of the other folders still open.
  const key = keyOf(state);
  const keep = new Set([key, ...(options.open?.keys ?? [])]);
  for (const other of [...profiles.keys()]) {
    if (!keep.has(other)) {
      profiles.delete(other);
      folderDirs.delete(other);
    }
  }
  profiles.set(key, enabled);
  folderDirs.set(key, here);
  lastKey = key;
  // Mounted is what any open folder lists; a plugin goes when none does.
  const all = wanted(enabled);

  for (const [id, { scope }] of [...mounted]) {
    const entry = external.get(id);
    const stillOn =
      all.includes(id) && (!entry || (entry.trusted && !!entry.manifest && !entry.error));
    if (!stillOn) {
      mounted.delete(id);
      await scope.dispose();
    }
  }
  // A provider before what requires it, whatever the tab order says.
  for (const id of mountOrder(all, manifestOf)) {
    const builtin = builtinHostPlugins.find((p) => p.manifest.id === id);
    if (builtin) {
      const gap = unmetFor(id, all);
      if (await refuse(id, gap)) continue;
      if (mounted.has(id)) continue;
      const scope = mount(id, withRequired(builtin.plugin, builtin.manifest), hostConfigFor(builtin.manifest, ""));
      mounted.set(id, { scope });
      // A plugin that waits for a service has not applied, and may never.
      if (!gap) await scope.ready;
      continue;
    }
    const entry = external.get(id);
    if (entry && entry.manifest && entry.trusted && !entry.error) await mountExternal(entry);
  }
  // One that waited and whose service came in this pass has applied too.
  for (const { scope } of [...mounted.values()]) if (scope.status === "active") await scope.ready;
}

/** Whether the profile being synced is a data folder's — not a code repository's, nor no folder's. */
function isDataFolderProfile(state: Record<string, unknown>): boolean {
  const code = state.openCodeRepo;
  return profileRepo(state) !== null && !(typeof code === "string" && code.trim() !== "");
}

async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isDirectory() === true;
}

/** The built-in plugins that have data in a folder; one whose look fails counts as having none. */
async function pluginsWithData(dataDir: string): Promise<string[]> {
  const found = await Promise.all(
    builtinHostPlugins.map(async ({ manifest, hasData }) => {
      if (!hasData) return null;
      try {
        return (await hasData(dataDir)) ? manifest.id : null;
      } catch {
        return null;
      }
    }),
  );
  return found.filter((id): id is string => id !== null);
}

// ---- what a plugin requires -------------------------------------------------

/** A plugin's manifest, built in or from a folder. */
function manifestOf(id: string): PluginManifest | undefined {
  return builtinHostPlugins.find((p) => p.manifest.id === id)?.manifest ?? external.get(id)?.manifest;
}

/** Whether a plugin runs and every service its manifest names is there. */
function providing(id: string): boolean {
  if (mounted.get(id)?.scope.status !== "active") return false;
  return Object.keys(manifestOf(id)?.provides ?? {}).every((key) => host.get(key as never) !== undefined);
}

/**
 * The plugins as far as their services go, for a list of enabled ids — a
 * folder's, or every open folder's together, which is what is mounted. With
 * a data dir, another open folder's own plugins are left out.
 */
function parties(enabled: readonly string[], dataDir?: string | null): ServiceParty[] {
  const party = (manifest: PluginManifest): ServiceParty => ({
    id: manifest.id,
    displayName: manifest.displayName,
    ...(manifest.provides ? { provides: manifest.provides } : {}),
    ...(manifest.requires ? { requires: manifest.requires } : {}),
    installed: true,
    enabled: enabled.includes(manifest.id),
    // Running for another open folder serves nothing in this one.
    active: enabled.includes(manifest.id) && providing(manifest.id),
  });
  const rows = builtinHostPlugins.map(({ manifest }) => party(manifest));
  for (const entry of external.values()) {
    if (!entry.manifest || !entry.trusted || entry.discoveryError) continue;
    if (dataDir !== undefined && !visibleIn(entry, dataDir)) continue;
    if (rows.some((row) => row.id === entry.id)) continue;
    rows.push(party(entry.manifest));
  }
  return rows;
}

/** Why a plugin's requirements are not met among `enabled`, or null when they are. */
function unmetFor(id: string, enabled: readonly string[], dataDir?: string | null): Unmet | null {
  const requires = manifestOf(id)?.requires;
  if (!requires) return null;
  return unmet(
    requires,
    appServices,
    parties(enabled, dataDir).filter((p) => p.id !== id),
  );
}

/**
 * A plugin whose requirement can never be met as things are — the service
 * is provided at another major — is not mounted: its `inject` would be
 * satisfied and it would run against a contract it was not written for.
 * Answers whether it was refused.
 */
async function refuse(id: string, gap: Unmet | null): Promise<boolean> {
  if (!gap || !("refused" in gap)) return false;
  const current = mounted.get(id);
  if (current) {
    mounted.delete(id);
    await current.scope.dispose();
  }
  return true;
}

/**
 * A plugin with what its manifest requires among its `inject`: the kernel
 * keeps it waiting until those services exist, unwinds it when one goes and
 * brings it back when the service returns (src/plugins/kernel.ts).
 */
function withRequired<Cfg>(plugin: Plugin<Context, Cfg>, manifest: PluginManifest): Plugin<Context, Cfg> {
  const keys = Object.keys(manifest.requires ?? {});
  if (keys.length === 0) return plugin;
  const inject = [...new Set([...(plugin.inject ?? []), ...keys])] as unknown as Plugin["inject"];
  return { ...plugin, inject };
}

/**
 * What a row says about the plugin's services, in the caller's folder: the
 * maps, and why it waits or is refused there.
 */
function serviceFields(
  manifest: PluginManifest | undefined,
  enabled: boolean,
): Pick<PluginState, "provides" | "requires" | "waitingFor"> & { refused?: string } {
  if (!manifest) return {};
  const gap =
    enabled && manifest.requires ? unmetFor(manifest.id, profileNow(), folderDirs.get(keyNow()) ?? null) : null;
  return {
    ...(manifest.provides ? { provides: manifest.provides } : {}),
    ...(manifest.requires ? { requires: manifest.requires } : {}),
    ...(gap && "waiting" in gap ? { waitingFor: gap.waiting } : {}),
    ...(gap && "refused" in gap ? { refused: gap.refused } : {}),
  };
}

/**
 * Mount a plugin as itself and for no window: what it registers carries its
 * id (services.ts asPlugin), and what it starts — a timer, a watcher, a
 * child process — does not go on reading the folder of the window whose
 * request happened to mount it (src/server/workspace.ts).
 */
function mount<Cfg>(id: string, plugin: Plugin<Context, Cfg>, config: HostConfig): Scope {
  return detached(() => asPlugin(id, () => host.plugin(plugin, config)));
}

/** The caller's folder's profile as last synced: the enabled plugin ids in tab order. */
export function enabledPlugins(): string[] {
  return [...profileNow()];
}

/**
 * What Settings → Plugins and `GET /api/state` list: the profile's entries
 * in its order — an id no source provides reported among them — then the
 * installed plugins it leaves off, built-ins first, in load order.
 */
export function pluginStates(): PluginState[] {
  const rows: PluginState[] = [];
  const profile = profileNow();
  const dataDir = folderDirs.get(keyNow()) ?? null;
  for (const id of profile) {
    const manifest = builtinManifests.find((m) => m.id === id);
    const entry = external.get(id);
    if (manifest) {
      rows.push(builtinState(manifest, true));
    } else if (entry) {
      rows.push(externalState(entry, true));
    } else {
      // A built-in that moved to the marketplace (the Event Models) is
      // named as it was, and Settings → Plugins offers to install it.
      const retired = retiredManifest(id);
      rows.push({
        id,
        displayName: retired?.displayName ?? id,
        description: retired?.description ?? "",
        version: "",
        builtin: false,
        source: "path",
        installed: false,
        trusted: true,
        enabled: true,
        active: false,
        error: retired
          ? "No longer built in: install it from the marketplace to bring it back."
          : "No installed plugin has this id; it is listed in the profile and ignored.",
      });
    }
  }
  for (const manifest of builtinManifests) {
    if (!profile.includes(manifest.id)) rows.push(builtinState(manifest, false));
  }
  for (const entry of external.values()) {
    // A folder plugin with a built-in's id is refused at discovery and
    // logged; the built-in's row is the one that shows.
    if (builtinManifests.some((m) => m.id === entry.id)) continue;
    // Another open folder's own plugin is not offered here.
    if (!visibleIn(entry, dataDir)) continue;
    if (!profile.includes(entry.id)) rows.push(externalState(entry, false));
  }
  return rows;
}

function builtinState(manifest: PluginManifest, enabled: boolean): PluginState {
  const scope = mounted.get(manifest.id)?.scope;
  const { refused, ...services } = serviceFields(manifest, enabled);
  // Mounted for another open folder is not active in this one, nor is one
  // whose service only another folder's plugin provides.
  const active = enabled && scope?.status === "active" && !services.waitingFor && !refused;
  const error = enabled ? (scope?.error?.message ?? refused) : undefined;
  return {
    id: manifest.id,
    displayName: manifest.displayName,
    description: manifest.description,
    version: appVersion,
    builtin: true,
    source: "builtin",
    installed: true,
    trusted: true,
    enabled,
    active,
    ...services,
    ...(error ? { error } : {}),
  };
}

function externalState(entry: External, enabled: boolean): PluginState {
  const scope = mounted.get(entry.id)?.scope;
  const usable = entry.trusted && !entry.error ? entry.manifest : undefined;
  const { refused, ...services } = serviceFields(usable, enabled);
  const active = enabled && scope?.status === "active" && !services.waitingFor && !refused;
  const error = entry.error ?? scope?.error?.message ?? refused;
  const build = entry.build;
  return {
    id: entry.id,
    displayName: entry.manifest?.displayName ?? entry.id,
    description: entry.manifest?.description ?? "",
    version: entry.manifest?.version ?? "",
    builtin: false,
    source: entry.source,
    // The image's folder is the operator's, and nothing to a person using it.
    ...(entry.source === "image" ? {} : { dir: entry.dir }),
    installed: true,
    trusted: entry.trusted,
    enabled,
    active,
    ...(build?.clientCode ? { client: clientUrl(entry.id, build.rev), rev: build.rev } : {}),
    ...(build?.clientCode && Object.keys(build.lazyFiles).length > 0
      ? {
          lazy: Object.fromEntries(
            Object.keys(build.lazyFiles).map((name) => [name, lazyUrl(entry.id, name, build.rev)]),
          ),
        }
      : {}),
    ...(entry.manifest?.permissions ? { permissions: entry.manifest.permissions } : {}),
    ...services,
    ...(entry.install ? { install: entry.install } : {}),
    ...(error ? { error } : {}),
  };
}

/** A folder plugin as the loader knows it, for the marketplace's Update and Remove. */
export function externalPlugin(
  id: string,
): { id: string; dir: string; source: SourceKind; install?: InstallRecord } | undefined {
  const entry = external.get(id);
  return entry
    ? { id: entry.id, dir: entry.dir, source: entry.source, ...(entry.install ? { install: entry.install } : {}) }
    : undefined;
}

/** The ids of the folder plugins the loader knows — installed, linked or the data folder's. */
export function externalPluginIds(): string[] {
  return [...external.keys()];
}

/** The manifests of the plugins installed from folders, for what is written in the profile (writeProfile). */
export function externalManifests(): PluginManifest[] {
  return [...external.values()].flatMap((e) => (e.manifest ? [e.manifest] : []));
}

/** The bundle route's url for a plugin's browser half at a revision. */
export function clientUrl(id: string, rev: string): string {
  return `/plugins/${encodeURIComponent(id)}/client.js?rev=${rev}`;
}

/** The route's url for an on-demand part of a plugin's browser half at a revision. */
export function lazyUrl(id: string, name: string, rev: string): string {
  return `/plugins/${encodeURIComponent(id)}/lazy/${name}.js?rev=${rev}`;
}

// ---- the profile section ---------------------------------------------------

function profileSection(state: Record<string, unknown>): Record<string, unknown> {
  const section = state[PROFILE_KEY];
  return section && typeof section === "object" ? (section as Record<string, unknown>) : {};
}

/** The profile's `sources`: `{ path }` rows, or bare strings. */
export function sourcePaths(section: Record<string, unknown>): string[] {
  const raw = section.sources;
  if (!Array.isArray(raw)) return [];
  const paths: string[] = [];
  for (const row of raw) {
    const path =
      typeof row === "string" ? row : row && typeof row === "object" ? (row as { path?: unknown }).path : null;
    if (typeof path === "string" && path && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

// ---- discovery ------------------------------------------------------------

/**
 * Take a scan's result in: folders that went are dropped — their mounts
 * disposed, their shell prefixes and watchers gone — and the rest kept or
 * added, with a repo plugin's trust and a duplicate of a built-in's id
 * refused.
 */
async function absorbDiscovered(
  found: DiscoveredPlugin[],
  trusted: string[],
  dataDirs: readonly string[] = [],
): Promise<External[]> {
  /** The open data repo whose plugins folder holds `dir`. */
  const repoOf = (dir: string) => dataDirs.find((d) => dirname(dir) === repoPluginsDir(d));
  const keep = new Set(found.map((p) => p.id));
  for (const [id, entry] of [...external]) {
    if (keep.has(id)) continue;
    external.delete(id);
    await forget(entry);
  }
  const adopted: External[] = [];
  for (const plugin of found) {
    const isTrusted = plugin.source !== "repo" || trusted.includes(plugin.dir);
    const shadowed = builtinManifests.some((m) => m.id === plugin.id);
    const error = shadowed ? `The id "${plugin.id}" belongs to a built-in plugin` : (plugin.error ?? imageRefusal(plugin));
    if (shadowed && !external.has(plugin.id)) console.error(`[plugins] ${plugin.dir}: ${error}`);
    let entry = external.get(plugin.id);
    if (entry && entry.dir === plugin.dir) {
      // Same folder as before: keep its build and its mount, refresh the rest.
      entry.source = plugin.source;
      entry.manifest = plugin.manifest;
      entry.install = plugin.install;
      entry.trusted = isTrusted;
      entry.repo = plugin.source === "repo" ? repoOf(plugin.dir) : undefined;
      // A discovery error replaces an old one; an old build or mount error
      // stays until the next build clears it.
      if (error) entry.error = error;
      else if (entry.error && entry.error === entry.discoveryError) entry.error = undefined;
      entry.discoveryError = error;
    } else {
      if (entry) await forget(entry);
      entry = {
        id: plugin.id,
        dir: plugin.dir,
        source: plugin.source,
        manifest: plugin.manifest,
        install: plugin.install,
        trusted: isTrusted,
        error,
        discoveryError: error,
        shellOff: [],
        ...(plugin.source === "repo" && repoOf(plugin.dir) ? { repo: repoOf(plugin.dir) } : {}),
      };
      external.set(plugin.id, entry);
    }
    if (entry.shellOff.length === 0 && entry.manifest && !error) {
      for (const prefix of entry.manifest.paths ?? []) entry.shellOff.push(shell.add(prefix));
    }
    adopted.push(entry);
  }
  return adopted;
}

/**
 * Why a plugin the hosted image carries is not loaded, or undefined: a worker
 * runs a server half only for a plugin the image names, and only a built one.
 */
function imageRefusal({ source, manifest, serverHalfAllowed }: DiscoveredPlugin): string | undefined {
  if (source !== "image" || !(manifest?.host || manifest?.src?.host)) return undefined;
  if (!serverHalfAllowed) return "It has a server half, which the hosted app runs only for plugins chosen for it";
  return manifest.host ? undefined : "Its server half is not built";
}

/** Drop an external plugin: unmount it and take its prefixes and watcher away. */
async function forget(entry: External): Promise<void> {
  const m = mounted.get(entry.id);
  if (m) {
    mounted.delete(entry.id);
    await m.scope.dispose();
  }
  for (const off of entry.shellOff.splice(0)) await off();
  entry.watcher?.close();
  entry.watcher = undefined;
}

// ---- building and mounting -------------------------------------------------

/**
 * Whether the folder holds a version this app does not load, read afresh:
 * a rebuild follows the files, and they may have been put back to an older
 * version since the folder was discovered. Then nothing of it stays mounted.
 */
async function tooOldNow(entry: External): Promise<boolean> {
  if (!retiredManifest(entry.id)?.minVersion) return false;
  const now = await readPluginFolder(entry.dir, entry.source, appVersion);
  if (!now?.tooOld) return false;
  entry.manifest = now.manifest;
  entry.error = entry.discoveryError = now.error;
  const current = mounted.get(entry.id);
  if (current) {
    mounted.delete(entry.id);
    await current.scope.dispose();
  }
  return true;
}

async function mountExternal(entry: External): Promise<void> {
  if (await tooOldNow(entry)) return;
  // Among every open folder's plugins: that is what is mounted.
  const gap = unmetFor(entry.id, wanted());
  if (await refuse(entry.id, gap)) return;
  let built: Built;
  try {
    built = await ensureBuilt(entry);
  } catch (e) {
    entry.error = (e as Error).message;
    console.error(`[plugins] building ${entry.id}: ${entry.error}`);
    return;
  }
  const current = mounted.get(entry.id);
  if (current && current.rev === built.rev) return;
  if (current) {
    mounted.delete(entry.id);
    await current.scope.dispose();
  }
  let plugin: Plugin<Context, HostConfig>;
  if (built.hostFile) {
    try {
      const mod = (await import(pathToFileURL(built.hostFile).href)) as { default?: unknown };
      const candidate = mod.default as Plugin<Context, HostConfig> | undefined;
      if (!candidate || typeof candidate.apply !== "function") {
        throw new Error("the host half's default export is not a plugin ({ name, apply })");
      }
      plugin = { ...candidate, name: entry.id };
    } catch (e) {
      entry.error = `loading the host half: ${(e as Error).message}`;
      console.error(`[plugins] ${entry.id}: ${entry.error}`);
      return;
    }
  } else {
    // A browser-only plugin still gets a scope, so it reports as active.
    plugin = { name: entry.id, apply() {} };
  }
  const scope = mount(entry.id, withRequired(plugin, entry.manifest!), hostConfigFor(entry.manifest!, entry.dir));
  mounted.set(entry.id, { scope, rev: built.rev });
  // A plugin that waits for a service has not applied, and may never.
  if (!gap) await scope.ready;
  watchSource(entry);
}

/**
 * The plugin's halves at their current revision, built if the runtime can
 * and the sources changed, else taken from `dist/`. Each revision has its
 * own folder under the build home, so a rebuild is a new module for the
 * import cache and a new url for the browser.
 */
async function ensureBuilt(entry: External): Promise<Built> {
  const manifest = entry.manifest!;
  // A marketplace install ships `dist/` and comes without its dependencies,
  // so it loads what it ships; building from `src` is for a plugin under
  // development (roadmap/plugin-architecture.md "Building").
  const inPlace = entry.source === "image";
  const buildable =
    canBuild() && !entry.install && !inPlace && !!manifest.src && !!(manifest.src.host || manifest.src.client);
  const inputs: string[] = ["package.json"];
  const lazy = Object.entries((buildable ? manifest.src!.lazy : manifest.lazy) ?? {});
  if (buildable) {
    for (const file of [manifest.src!.host, manifest.src!.client, ...lazy.map(([, file]) => file)]) {
      if (file) inputs.push(dirname(file) === "." ? file : dirname(file));
    }
  } else {
    if (!manifest.host && !manifest.client) {
      throw new Error("no prebuilt dist/ to load; build this plugin with `specdriven plugin build`");
    }
    for (const file of [manifest.host, manifest.client, ...lazy.map(([, file]) => file)]) if (file) inputs.push(file);
  }
  const rev = await revisionOf(entry.dir, inputs);
  if (entry.build?.rev === rev) return entry.build;

  if (inPlace) {
    // The image's files never change under a running worker, so they are
    // served from there: a copy would cost every person's folder its size.
    // A server half got here past imageRefusal.
    const hostFile = manifest.host ? join(entry.dir, manifest.host) : null;
    const clientFile = manifest.client ? join(entry.dir, manifest.client) : null;
    const lazyFiles = Object.fromEntries(lazy.map(([name, file]) => [name, join(entry.dir, file)]));
    await checkLazyParts(lazyFiles);
    const clientCode = clientFile ? await readClientHalf(clientFile) : null;
    entry.build = { rev, hostFile, clientFile, clientCode, lazyFiles };
    entry.error = entry.discoveryError;
    return entry.build;
  }

  const outDir = join(pluginBuildHome(), safeId(entry.id), rev);
  const hostFile = join(outDir, "host.js");
  const clientFile = join(outDir, "client.js");
  const wantHost = buildable ? !!manifest.src!.host : !!manifest.host;
  const wantClient = buildable ? !!manifest.src!.client : !!manifest.client;
  const lazyFiles = Object.fromEntries(lazy.map(([name]) => [name, join(outDir, `${name}.js`)]));
  const wanted = [...(wantHost ? [hostFile] : []), ...(wantClient ? [clientFile] : []), ...Object.values(lazyFiles)];
  const fresh = (await exists(outDir)) && (await Promise.all(wanted.map(exists))).every(Boolean);
  if (!fresh) {
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    if (buildable) {
      if (manifest.src!.host) await buildHost(join(entry.dir, manifest.src!.host), outDir);
      if (manifest.src!.client) await buildClient(join(entry.dir, manifest.src!.client), outDir);
      for (const [name, file] of lazy) await buildLazy(name, join(entry.dir, file), outDir);
    } else {
      if (manifest.host) await copyInto(join(entry.dir, manifest.host), hostFile);
      if (manifest.client) await copyInto(join(entry.dir, manifest.client), clientFile);
      for (const [name, file] of lazy) await copyInto(join(entry.dir, file), lazyFiles[name]!);
    }
    // Checked once per build — a part can be many megabytes — so a refused
    // build is not kept, or the next start would find it here and take it.
    try {
      await checkLazyParts(lazyFiles);
    } catch (e) {
      await rm(outDir, { recursive: true, force: true });
      throw e;
    }
  }
  const clientCode = wantClient ? await readClientHalf(clientFile) : null;
  entry.build = { rev, hostFile: wantHost ? hostFile : null, clientFile: wantClient ? clientFile : null, clientCode, lazyFiles };
  entry.error = entry.discoveryError;
  void pruneBuilds(safeId(entry.id), rev);
  return entry.build;
}

/** Throws for an on-demand part the page could not run. */
async function checkLazyParts(files: Record<string, string>): Promise<void> {
  for (const [name, file] of Object.entries(files)) {
    const reason = browserBundleReason(await readFile(file, "utf8"));
    if (reason) throw new Error(`${name}: ${reason}`);
  }
}

/** A browser half's code, once it is known to run in the page. */
async function readClientHalf(file: string): Promise<string> {
  const code = await readFile(file, "utf8");
  const reason = browserBundleReason(code);
  if (reason) throw new Error(reason);
  return code;
}

/** Why the page could not run a browser bundle, or null. */
function browserBundleReason(code: string): string | null {
  return bundledReactReason(code) ?? bareImportReason(code);
}

/** A dist bundle that still names react would fail in the browser: say so here. */
function bareImportReason(code: string): string | null {
  return /^\s*(?:import|export)\b[^'"\n]*\bfrom\s*['"](?:react|react-dom)(?:\/[^'"]*)?['"]/m.test(code)
    ? "the browser bundle imports react by name, which the browser cannot resolve; build it with `specdriven plugin build`, which shares the app's React"
    : null;
}

async function copyInto(from: string, to: string): Promise<void> {
  try {
    await cp(from, to);
  } catch (e) {
    throw new Error(`cannot read ${from}: ${(e as Error).message}`);
  }
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** Old revisions of a plugin's build go, the current one stays. */
async function pruneBuilds(folder: string, keep: string): Promise<void> {
  const dir = join(pluginBuildHome(), folder);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name !== keep) await rm(join(dir, name), { recursive: true, force: true }).catch(() => {});
  }
}

// ---- watching ---------------------------------------------------------------

const pending = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * While a plugin under development is edited — a path source, or a folder
 * under the home with sources — the app rebuilds and remounts that one
 * plugin, and tells the browser to pick the new build up.
 */
function watchSource(entry: External): void {
  if (entry.watcher || !canBuild() || !entry.manifest?.src) return;
  if (entry.source === "repo") return;
  try {
    entry.watcher = detached(() =>
      watch(entry.dir, { recursive: true }, (_event, file) => {
        const name = typeof file === "string" ? file : "";
        if (/(^|[\\/])(dist|node_modules|\.git)([\\/]|$)/.test(name)) return;
        schedule(entry.id, () => rebuildPlugin(entry.id));
      }),
    );
    entry.watcher.unref?.();
  } catch (e) {
    console.error(`[plugins] cannot watch ${entry.dir}: ${(e as Error).message}`);
  }
}

function schedule(key: string, fn: () => Promise<void>): void {
  const old = pending.get(key);
  if (old) clearTimeout(old);
  const timer = setTimeout(() => {
    pending.delete(key);
    void fn().catch((e) => console.error(`[plugins] ${key}: ${(e as Error).message}`));
  }, 250);
  timer.unref?.();
  pending.set(key, timer);
}

/**
 * Rebuild one plugin after an edit and remount it when its revision
 * changed; a build that fails leaves the old mount running and shows the
 * error. Resolves once the remount is done.
 */
export function rebuildPlugin(id: string): Promise<void> {
  return inTurn(async () => {
    const entry = external.get(id);
    if (!entry || !entry.manifest || !entry.trusted || !wanted().includes(id)) return;
    const before = mounted.get(id)?.rev;
    await mountExternal(entry);
    const after = mounted.get(id)?.rev;
    if (before !== after || entry.error) notifyPluginChange();
  });
}

const folderWatchers = new Map<string, FSWatcher>();

/** A folder appearing or going under a plugins folder triggers a rescan. */
function watchFolders(options: SyncOptions): void {
  if (!options.readState) return;
  const dataDirs = new Set([...(options.open?.dataDirs ?? []), ...(options.dataDir ? [options.dataDir] : [])]);
  const dirs = [pluginsHome(), ...[...dataDirs].map(repoPluginsDir)];
  for (const [dir, watcher] of [...folderWatchers]) {
    if (!dirs.includes(dir)) {
      watcher.close();
      folderWatchers.delete(dir);
    }
  }
  for (const dir of dirs) {
    if (folderWatchers.has(dir)) continue;
    try {
      // Nobody's watcher: it outlives the request that set it up.
      const watcher = detached(() => watch(dir, () => schedule(`rescan:${dir}`, rescan)));
      watcher.unref?.();
      folderWatchers.set(dir, watcher);
    } catch {
      // No such folder yet; the next sync tries again.
    }
  }
}

/**
 * Re-read the settings and sync, as a folder change asks — and as an
 * install, update or removal does once it changed the plugins folder. The
 * browser hears of it when the set or a revision changed.
 */
export async function rescanPlugins(): Promise<void> {
  return rescan();
}

async function rescan(): Promise<void> {
  if (!lastOptions.readState) return;
  const before = new Map([...external].map(([id, e]) => [id, e.build?.rev]));
  if (lastOptions.resync) await lastOptions.resync();
  else {
    // The settings as they are once the syncs asked before this one are
    // done (syncPluginsFrom), with the options of the last of them.
    await inTurn(async () => {
      const options = lastOptions;
      if (options.readState) await syncNow(await options.readState(), options);
    });
  }
  const after = new Map([...external].map(([id, e]) => [id, e.build?.rev]));
  const changed =
    before.size !== after.size || [...after].some(([id, rev]) => before.get(id) !== rev);
  if (changed) notifyPluginChange();
}

/** For tests and shutdown: every watcher off. */
export function stopWatching(): void {
  for (const watcher of folderWatchers.values()) watcher.close();
  folderWatchers.clear();
  for (const entry of external.values()) {
    entry.watcher?.close();
    entry.watcher = undefined;
  }
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
}

// ---- the routes: the bundle, and the change stream -------------------------

routes.add("GET", "/plugins/:id/client.js", (req, params) => {
  // The id is looked up, never joined into a path from the request.
  const build = external.get(params.id ?? "")?.build;
  if (!build?.clientCode) return new Response("Not Found", { status: 404 });
  return bundleResponse(req, build.rev, build.clientCode);
});

// An on-demand part (specs/app/plugins.feature.md "A plugin loads part of its
// browser half on demand"), off the disk as it is asked for: it can be many
// megabytes, and a page asks once per revision.
routes.add("GET", "/plugins/:id/lazy/:file", async (req, params) => {
  const build = external.get(params.id ?? "")?.build;
  // Looked up among the parts the manifest names, like the id.
  const name = /^(.+)\.js$/.exec(params.file ?? "")?.[1] ?? "";
  if (!build || !Object.hasOwn(build.lazyFiles, name)) return new Response("Not Found", { status: 404 });
  const code = await readFile(build.lazyFiles[name]!).catch(() => null);
  if (!code) return new Response("Not Found", { status: 404 });
  return bundleResponse(req, build.rev, code);
});

/** A browser bundle of a build, cached by the revision its url names. */
function bundleResponse(req: Request, build: string, code: BodyInit): Response {
  const etag = `"${build}"`;
  if (req.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: { etag } });
  }
  const rev = new URL(req.url).searchParams.get("rev");
  return new Response(code, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      etag,
      // A build's url names its revision: that one can be cached for good,
      // anything else is checked every time.
      "cache-control": rev === build ? "public, max-age=31536000, immutable" : "no-cache",
    },
  });
}

/**
 * The open change streams, each with the window it was opened from
 * (src/server/workspace.ts) — null for a page with no window behind it, as
 * every page of the web version is.
 */
const streams = new Map<ReadableStreamDefaultController<Uint8Array>, Workspace | null>();
const encoder = new TextEncoder();

/** Send one server-sent event to every open change stream, or to those `only` picks. */
function broadcast(event: string, only?: (workspace: Workspace | null) => boolean): void {
  const chunk = encoder.encode(event);
  for (const [controller, workspace] of [...streams]) {
    if (only && !only(workspace)) continue;
    try {
      controller.enqueue(chunk);
    } catch {
      streams.delete(controller);
    }
  }
}

/** Tell every open change stream that a plugin was rebuilt or the set changed. */
export function notifyPluginChange(): void {
  broadcast(`data: ${JSON.stringify({ type: "changed" })}\n\n`);
}

/**
 * Tell every open page that a peer's edit to a feature landed in the data
 * folder (specs/datastore/automerge-store.feature.md "a peer's edit shows on
 * screen as it arrives"), so it re-reads what it shows now rather than on
 * its next timed refresh. It rides the stream the pages already hold open —
 * a second one would cost each window another of the browser's few
 * connections per host — as a named event, which a page listening for the
 * unnamed plugin messages never sees.
 */
export function notifyDocumentsChange(file: string, shows?: (workspace: Workspace | null) => boolean): void {
  // With several windows open the edit is one folder's: `shows` picks the
  // windows showing it (specs/app/multiple-windows.feature.md).
  broadcast(`event: ${DOCUMENTS_EVENT}\ndata: ${JSON.stringify({ file })}\n\n`, shows);
}

/** How many browsers are listening for plugin changes. */
export function changeListeners(): number {
  return streams.size;
}

// An agent whose sign-in or setup changed (AgentRegistry.changed) has a new
// descriptor — Claude Code fetched by the email sign-in is now there — and
// the pages read descriptors off /api/state, which this stream has them
// re-read. Without it the pane kept saying "not set up" until a restart.
// An agent that came or went — its plugin switched on or off, installed,
// updated or removed — is the same news: a window other than the one that
// made the change offered only the agents it loaded with until a reload.
// Those are told once the registry settles, so an update's remove-then-add
// is one re-read. The registry outlives a `bun --hot` reload and these
// streams do not, so a reload replaces the earlier listener.
{
  const WATCH = Symbol.for("specdriven.plugins.agentWatch");
  const g = globalThis as Record<symbol, unknown>;
  (g[WATCH] as (() => void) | undefined)?.();
  g[WATCH] = agents.subscribe((change) => {
    if (change.type === "changed") notifyPluginChange();
    else schedule("agents", async () => notifyPluginChange());
  });
}

routes.add("GET", "/api/plugins/events", () => {
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let self: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      self = controller;
      // Taken now, while the request that opened the stream is running.
      streams.set(controller, currentWorkspace());
      controller.enqueue(encoder.encode(": connected\n\n"));
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          streams.delete(controller);
          if (heartbeat) clearInterval(heartbeat);
        }
      }, 25_000);
      heartbeat.unref?.();
    },
    cancel() {
      if (self) streams.delete(self);
      if (heartbeat) clearInterval(heartbeat);
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
});
