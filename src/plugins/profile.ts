// The profile (specs/app/plugins.feature.md "The profile lists enabled
// plugins in tab order", "Each data folder keeps its own plugins"): the
// ordered list of enabled plugins, which says exactly which plugins are
// mounted and in what order their tabs stand. Each data folder keeps its
// own, under `plugins.repos[<folder>].enabled` in the device-local settings
// file, so one folder may show Specs alone and another every plugin; a
// folder with no list yet shows Specs alone.
//
// Specs is a plugin on that list like the others ("Specs is a built-in
// plugin"), except that while it is on its tab is always first: every list
// is read and written with Specs moved to the front (specsFirst). Lists
// stored before it was one never name it, and it was always on, first: such
// a list is read with Specs put first, and the first write
// puts it into every stored list and marks the file (`plugins.format`), so
// from then on a list without Specs means Specs is switched off.
//
// The first time a data folder is opened its list is made from the data it
// holds ("A folder's plugins are picked from its data the first time it
// opens", seedFromData): `plugins.repos[<folder>].checked` remembers that
// it was, so what Settings → Plugins switches afterwards holds.
//
// It replaces two older shapes: the per-module switches (`roadmap`, `tasks`,
// `notebook`, `models`, `testing`, `issues`), and one device-wide
// `plugins.enabled`. A file that still has either is read as that list,
// which the next write copies to every folder the file knows (the open one
// and the recent ones) before dropping it; the switches stay as aliases of
// `PUT /api/state` for one release. An older file with neither, that names a
// folder but has no per-folder lists, showed the manifests' defaults (the
// Notebook), and is read as those the same way. Shared by the server, the
// Electron main process and the browser; no imports beyond the manifest and the
// services' rules (requirements.ts).

import type { PluginManifest } from "./manifest";
import { providersToEnable, type ServiceMap, type ServiceParty } from "./requirements";

/** The settings key the profile lives under. */
export const PROFILE_KEY = "plugins";

/** The Specs plugin's id (src/plugins/builtin/specs/manifest.ts). */
export const SPECS_PLUGIN = "specs";

/** `plugins.format` once the stored lists name Specs themselves. */
export const PROFILE_FORMAT = 2;

export interface Profile {
  /** The enabled plugins, in tab order. */
  enabled: string[];
  /**
   * True when the list was derived from an older shape (the legacy switches
   * or the device-wide `plugins.enabled`) rather than read from the open
   * folder's own list.
   */
  migrated: boolean;
}

type State = Record<string, unknown>;

/**
 * The open folder the profile is kept for, or null while none is: a code
 * repository opened directly (specs/app/code-repo-mode.feature.md) keeps a
 * list of its own — where the coding agents switch themselves on — else the
 * data folder.
 */
export function profileRepo(state: State): string | null {
  for (const repo of [state.openCodeRepo, state.dataRepo]) {
    if (typeof repo === "string" && repo.trim() !== "") return repo.trim();
  }
  return null;
}

function section(state: State): Record<string, unknown> {
  const value = state[PROFILE_KEY];
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function repoLists(state: State): Record<string, unknown> {
  const repos = section(state).repos;
  return repos && typeof repos === "object" ? (repos as Record<string, unknown>) : {};
}

/** Plugins that changed their id: a list stored under the old one reads as naming the new one. */
const RENAMED_PLUGINS = new Map([["issues", "github-issues"]]);

/** A stored plugin id as the plugin is called now. */
export function currentPluginId(id: string): string {
  return RENAMED_PLUGINS.get(id) ?? id;
}

/** A stored list cleaned up: ids only, each once, in order; null for none. */
function idList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const ids = value.filter((id): id is string => typeof id === "string" && id.length > 0);
  return dedupe(ids.map(currentPluginId));
}

/** The list a settings object stores for a data folder, or null for none. */
function repoProfile(state: State, repo: string): string[] | null {
  const entry = repoLists(state)[repo];
  if (!entry || typeof entry !== "object") return null;
  return idList((entry as { enabled?: unknown }).enabled);
}

/** Whether the file's lists name Specs themselves (`plugins.format`). */
function namesSpecs(state: State): boolean {
  return section(state).format === PROFILE_FORMAT;
}

/** A stored list as it reads: one from before Specs was a plugin had it on; Specs, when on, is first. */
function withSpecs(state: State, list: string[]): string[] {
  return specsFirst(namesSpecs(state) ? list : [SPECS_PLUGIN, ...list]);
}

/**
 * A list with Specs, when it is on, moved to the front — its tab is always
 * the first ("Specs is a built-in plugin"); the others keep their order.
 */
export function specsFirst(enabled: readonly string[]): string[] {
  const list = dedupe([...enabled]);
  return list.includes(SPECS_PLUGIN) ? [SPECS_PLUGIN, ...list.filter((id) => id !== SPECS_PLUGIN)] : list;
}

/**
 * The list the open data folder stores — or, with none open, the
 * device-wide `plugins.enabled` — or null for none.
 */
export function storedProfile(state: State): string[] | null {
  const repo = profileRepo(state);
  return repo ? repoProfile(state, repo) : idList(section(state).enabled);
}

/**
 * The profile a settings object describes: the open folder's own list when
 * it has one; else the list an older file holds (the device-wide
 * `plugins.enabled`, or the legacy switches and the manifests' defaults, in
 * manifest order); else none — Specs alone. A list from before Specs was a
 * plugin reads with Specs first.
 */
export function readProfile(state: State, manifests: readonly PluginManifest[]): Profile {
  const stored = storedProfile(state);
  if (stored) return { enabled: withSpecs(state, stored), migrated: false };
  const older = olderProfile(state, manifests);
  return older
    ? { enabled: withSpecs(state, older), migrated: true }
    : { enabled: [SPECS_PLUGIN], migrated: false };
}

/** The list an older settings file holds, or null when it holds none. */
function olderProfile(state: State, manifests: readonly PluginManifest[]): string[] | null {
  const device = idList(section(state).enabled);
  if (device) return device;
  if (!hasLegacyKeys(state, manifests) && !predatesFolderLists(state)) return null;
  return manifests.filter((m) => legacyOn(m, state)).map((m) => m.id);
}

/**
 * Whether a file names a data folder but has no per-folder lists: one from
 * before them, which showed such a file the manifests' defaults — someone
 * who never changed a plugin saw the Notebook. This app gives a file `repos`
 * as soon as it records a folder (startFolderLists), so its own files never
 * look older.
 */
function predatesFolderLists(state: State): boolean {
  return section(state).repos === undefined && knownRepos(state).length > 0;
}

/**
 * Every folder a settings file knows: the open one, then the recent
 * specifications folders — from the one folder list, or a file's older
 * `recentDataRepos` before the server migrates it.
 */
function knownRepos(state: State): string[] {
  const folders = Array.isArray(state.recentFolders) ? (state.recentFolders as unknown[]) : [];
  const listed = folders.flatMap((e) => {
    const { path, kind } = (e ?? {}) as { path?: unknown; kind?: unknown };
    return kind === "spec" && typeof path === "string" ? [path] : [];
  });
  const recent = [...listed, ...(Array.isArray(state.recentDataRepos) ? state.recentDataRepos : [])];
  return dedupe(
    [profileRepo(state), ...recent]
      .filter((r): r is string => typeof r === "string" && r.trim() !== "")
      .map((r) => r.trim()),
  );
}

/** Whether a legacy switch (or, absent, the manifest's default) turns a plugin on. */
function legacyOn(manifest: PluginManifest, state: State): boolean {
  if (!manifest.legacyKey) return manifest.defaultEnabled;
  const value = state[manifest.legacyKey];
  return typeof value === "boolean" ? value : manifest.defaultEnabled;
}

/** Whether a settings object still carries any legacy switch. */
export function hasLegacyKeys(state: State, manifests: readonly PluginManifest[]): boolean {
  return manifests.some((m) => m.legacyKey !== undefined && m.legacyKey in state);
}

/**
 * Move an older file's list onto the folders: every folder the file knows
 * (the open one, then the recent ones) without a list of its own gets a
 * copy, and the device-wide list and the legacy switches go. With no folder
 * known yet the list stays device-wide (the switches still go). Lists from
 * before Specs was a plugin then get it, first (nameSpecs). Returns whether
 * the settings changed.
 */
export function migrateProfile(state: State, manifests: readonly PluginManifest[]): boolean {
  // First: a late switch joins the lists the file keeps, before an older
  // device-wide list moves onto the folders.
  const adopted = adoptLateSwitches(state, manifests);
  const moved = moveOlderLists(state, manifests);
  return nameSpecs(state) || moved || adopted;
}

/**
 * A legacy switch from a module that became a plugin after the file had
 * lists of its own — qTest's `qtestLinks`, a device-wide setting until then:
 * on, it puts the plugin at the end of every list the file keeps (the
 * device-wide one and each folder's), which is where it showed; on or off,
 * the switch then goes. A file with no list yet is an older one, whose
 * switches all make its first list (moveOlderLists). Returns whether the
 * settings changed.
 */
function adoptLateSwitches(state: State, manifests: readonly PluginManifest[]): boolean {
  const current = section(state);
  const device = idList(current.enabled);
  if (device === null && current.repos === undefined) return false;
  const late = manifests.filter((m) => m.legacyKey !== undefined && m.legacyKey in state);
  if (late.length === 0) return false;
  const on = late.filter((m) => state[m.legacyKey!] === true).map((m) => m.id);
  for (const m of late) delete state[m.legacyKey!];
  if (on.length === 0) return true;
  const lists: Record<string, unknown> = {};
  for (const [repo, entry] of Object.entries(repoLists(state))) {
    const list = repoProfile(state, repo);
    lists[repo] = list ? { ...(entry as object), enabled: dedupe([...list, ...on]) } : entry;
  }
  state[PROFILE_KEY] = {
    ...current,
    ...(device ? { enabled: dedupe([...device, ...on]) } : {}),
    ...(current.repos !== undefined ? { repos: lists } : {}),
  };
  return true;
}

/**
 * Put Specs, first, into every list a file from before it was a plugin
 * stores, and mark the file as naming it. A file with no list is left
 * alone — it reads as Specs alone either way, and the first list written
 * marks it (writeProfile). Returns whether the settings changed.
 */
function nameSpecs(state: State): boolean {
  if (namesSpecs(state)) return false;
  const current = section(state);
  const device = idList(current.enabled);
  const lists: Record<string, unknown> = {};
  let listed = device !== null;
  for (const [repo, entry] of Object.entries(repoLists(state))) {
    const list = repoProfile(state, repo);
    if (list) listed = true;
    lists[repo] = list ? { ...(entry as object), enabled: dedupe([SPECS_PLUGIN, ...list]) } : entry;
  }
  if (!listed) return false;
  state[PROFILE_KEY] = {
    ...current,
    ...(device ? { enabled: dedupe([SPECS_PLUGIN, ...device]) } : {}),
    ...(current.repos !== undefined ? { repos: lists } : {}),
    format: PROFILE_FORMAT,
  };
  return true;
}

function moveOlderLists(state: State, manifests: readonly PluginManifest[]): boolean {
  const older = olderProfile(state, manifests);
  if (!older) return false;
  const repos = knownRepos(state);
  const { enabled: _device, ...rest } = section(state);
  if (repos.length === 0) {
    state[PROFILE_KEY] = { ...rest, enabled: older };
  } else {
    const lists = { ...repoLists(state) };
    for (const repo of repos) {
      if (!repoProfile(state, repo)) lists[repo] = { enabled: [...older] };
    }
    state[PROFILE_KEY] = { ...rest, repos: lists };
  }
  for (const m of manifests) {
    if (m.legacyKey) delete state[m.legacyKey];
  }
  return true;
}

/**
 * Mark a file as keeping per-folder lists before any folder has one: an
 * empty `repos`. Called as this app records a data folder, after any older
 * list has moved onto the folders, so a restart never reads the file as one
 * from before per-folder lists.
 */
export function startFolderLists(state: State): void {
  const current = section(state);
  if (current.repos === undefined) state[PROFILE_KEY] = { ...current, repos: {} };
}

/**
 * Store the profile for the open data folder (with none open, as the
 * device-wide list). An older file's list is moved onto the folders first
 * (migrateProfile), so the other folders keep what they showed; the
 * section's other keys are kept. A plugin that switches itself on
 * (`autoEnable`) and leaves the folder's list here is recorded as having
 * been on: one an older file's list carried over was never switched on by
 * autoEnablePlugins, which would otherwise undo its first switch-off.
 */
export function writeProfile(
  state: State,
  enabled: readonly string[],
  manifests: readonly PluginManifest[],
): void {
  migrateProfile(state, manifests);
  const repo = profileRepo(state);
  const list = specsFirst(enabled);
  // What is written names Specs itself: a list without it has it off.
  if (!repo) {
    state[PROFILE_KEY] = { ...section(state), enabled: list, format: PROFILE_FORMAT };
    return;
  }
  const lists = repoLists(state);
  const entry = lists[repo] && typeof lists[repo] === "object" ? (lists[repo] as { enabled?: unknown }) : {};
  const before = idList(entry.enabled) ?? [];
  const done = autoEnabledIn(state, repo);
  const off = manifests
    .filter((m) => m.autoEnable && before.includes(m.id) && !list.includes(m.id) && !done.includes(m.id))
    .map((m) => m.id);
  state[PROFILE_KEY] = {
    ...section(state),
    repos: {
      ...lists,
      [repo]: { ...entry, enabled: list, ...(off.length > 0 ? { autoEnabled: [...done, ...off] } : {}) },
    },
    format: PROFILE_FORMAT,
  };
}

/** Whether the open folder's list was already made from its data (`repos[<folder>].checked`). */
export function dataChecked(state: State): boolean {
  const repo = profileRepo(state);
  const entry = repo ? repoLists(state)[repo] : null;
  return !!entry && typeof entry === "object" && (entry as { checked?: unknown }).checked === true;
}

/**
 * Make the open folder's list from the data it holds, the first time the
 * folder is opened: every plugin among `manifests` that has data
 * (`withData`) and is not listed goes on, in manifest order — Specs first —
 * and Specs goes off when it has none and a listed plugin has some, so a
 * folder of notebook entries opens on the notebook alone. A folder with no
 * data keeps its list: Specs alone, for a new one. Records the list and
 * that the folder was checked, so a later switch in Settings → Plugins
 * holds; returns the list, or null when the folder was checked before (or
 * none is open).
 */
export function seedFromData(
  state: State,
  enabled: readonly string[],
  withData: readonly string[],
  manifests: readonly PluginManifest[],
): string[] | null {
  const repo = profileRepo(state);
  if (!repo || dataChecked(state)) return null;
  const add = manifests.filter((m) => withData.includes(m.id) && !enabled.includes(m.id)).map((m) => m.id);
  let next = specsFirst([...enabled, ...add]);
  const others = next.some((id) => id !== SPECS_PLUGIN && withData.includes(id));
  if (!withData.includes(SPECS_PLUGIN) && others) next = next.filter((id) => id !== SPECS_PLUGIN);
  writeProfile(state, next, manifests);
  const lists = repoLists(state);
  state[PROFILE_KEY] = {
    ...section(state),
    repos: { ...lists, [repo]: { ...(lists[repo] as object), checked: true } },
  };
  return specsFirst(next);
}

/** The self-enabling plugins a folder has had on before (`repos[<folder>].autoEnabled`). */
function autoEnabledIn(state: State, repo: string): string[] {
  const entry = repoLists(state)[repo];
  return (entry && typeof entry === "object" ? idList((entry as { autoEnabled?: unknown }).autoEnabled) : null) ?? [];
}

/**
 * Switch on, in the open folder, the plugins whose manifests say they
 * switch themselves on (`autoEnable`) and that the folder has not switched
 * on before — so a folder from before such a plugin, or a fresh one, gets
 * it without a visit to Settings → Plugins, and one switched off there
 * stays off. Records the folder's list and what it switched on; returns
 * the new list, or null when nothing changed (no folder open included).
 */
export function autoEnablePlugins(
  state: State,
  enabled: readonly string[],
  manifests: readonly PluginManifest[],
): string[] | null {
  const repo = profileRepo(state);
  if (!repo) return null;
  const done = autoEnabledIn(state, repo);
  const add = manifests
    .filter((m) => m.autoEnable && !enabled.includes(m.id) && !done.includes(m.id))
    .map((m) => m.id);
  if (add.length === 0) return null;
  const next = specsFirst([...enabled, ...add]);
  writeProfile(state, next, manifests);
  const lists = repoLists(state);
  state[PROFILE_KEY] = {
    ...section(state),
    repos: { ...lists, [repo]: { ...(lists[repo] as object), autoEnabled: dedupe([...done, ...add]) } },
  };
  return next;
}

/**
 * Whether the open folder had a self-enabling plugin on before and has it
 * off now: switched off there, which finding the plugin anew — a built-in
 * that came back as a folder — does not undo (src/plugins/host/loader.ts).
 */
export function switchedOffHere(state: State, manifest: PluginManifest, enabled: readonly string[]): boolean {
  const repo = profileRepo(state);
  return !!manifest.autoEnable && !!repo && !enabled.includes(manifest.id) && autoEnabledIn(state, repo).includes(manifest.id);
}

/**
 * Forget that a plugin was here — found on this device, and switched on by
 * itself in the open folder or, removed for all of them (dropPlugin), in
 * every folder — so that installing it again puts it on as a first install
 * does. Returns whether the settings changed.
 */
export function forgetPlugin(state: State, id: string, folders: "open" | "every"): boolean {
  const current = section(state);
  const seen = idList(current.seen);
  const open = profileRepo(state);
  const repos = (folders === "every" ? Object.keys(repoLists(state)) : open ? [open] : []).filter((repo) =>
    autoEnabledIn(state, repo).includes(id),
  );
  if (!seen?.includes(id) && repos.length === 0) return false;
  const lists = { ...repoLists(state) };
  for (const repo of repos) {
    const { autoEnabled: _marks, ...entry } = lists[repo] as Record<string, unknown>;
    const rest = autoEnabledIn(state, repo).filter((x) => x !== id);
    lists[repo] = rest.length > 0 ? { ...entry, autoEnabled: rest } : entry;
  }
  state[PROFILE_KEY] = {
    ...current,
    ...(seen ? { seen: seen.filter((x) => x !== id) } : {}),
    ...(repos.length > 0 ? { repos: lists } : {}),
  };
  return true;
}

/**
 * Whether a settings file has a plugin on anywhere: the open folder's list
 * as it reads (an older file's switches included), the device-wide list, any
 * folder's list, or a legacy switch still in the file — what makes a
 * retired built-in worth installing (src/plugins/host/autoInstall.ts
 * ensureRetiredPlugins).
 */
export function onInAnyProfile(state: State, id: string, manifests: readonly PluginManifest[]): boolean {
  const manifest = manifests.find((m) => m.id === id);
  if (manifest?.legacyKey && state[manifest.legacyKey] === true) return true;
  if (readProfile(state, manifests).enabled.includes(id)) return true;
  if (idList(section(state).enabled)?.includes(id)) return true;
  return Object.keys(repoLists(state)).some((repo) => repoProfile(state, repo)?.includes(id) ?? false);
}

/**
 * Take a plugin off every folder's list (and the device-wide one) — an
 * uninstalled plugin is gone wherever it was on. For one that switches
 * itself on, each folder is marked as having had it: its files are still
 * there as the lists are read next, and it would otherwise go back on as it
 * is removed. forgetPlugin takes the marks away once the files are gone.
 */
export function dropPlugin(state: State, id: string, manifests: readonly PluginManifest[]): void {
  migrateProfile(state, manifests);
  const current = section(state);
  const next: Record<string, unknown> = { ...current };
  const device = idList(current.enabled);
  if (device) next.enabled = device.filter((x) => x !== id);
  const marks = manifests.some((m) => m.id === id && m.autoEnable);
  const lists: Record<string, unknown> = {};
  for (const [repo, entry] of Object.entries(repoLists(state))) {
    const list = repoProfile(state, repo);
    lists[repo] = list
      ? {
          ...(entry as object),
          enabled: list.filter((x) => x !== id),
          ...(marks ? { autoEnabled: dedupe([...autoEnabledIn(state, repo), id]) } : {}),
        }
      : entry;
  }
  if (current.repos !== undefined) next.repos = lists;
  state[PROFILE_KEY] = next;
}

/**
 * The legacy switches as `GET /api/state` still reports them for one
 * release: `{ testing: true, … }` from the profile, one key per manifest
 * that had one.
 */
export function legacyFields(
  enabled: readonly string[],
  manifests: readonly PluginManifest[],
): Record<string, boolean> {
  const fields: Record<string, boolean> = {};
  for (const m of manifests) {
    if (m.legacyKey) fields[m.legacyKey] = enabled.includes(m.id);
  }
  return fields;
}

/** A list with an id added at the end (on) or taken out (off) — Specs, on, goes first. */
export function withPlugin(enabled: readonly string[], id: string, on: boolean): string[] {
  const rest = enabled.filter((x) => x !== id);
  return specsFirst(on ? [...rest, id] : rest);
}

/**
 * A list with a plugin switched on and, before it, the installed plugins
 * that provide what it requires and are off (specs/app/plugins.feature.md
 * "Switching a plugin on brings what it requires"): a plugin switched on
 * alone would only wait.
 */
export function withPluginAndProviders(
  enabled: readonly string[],
  id: string,
  parties: readonly ServiceParty[],
  app: ServiceMap,
): string[] {
  const rows = parties.map((p) => ({ ...p, enabled: enabled.includes(p.id) }));
  const providers = providersToEnable(id, rows, app).filter((p) => !enabled.includes(p));
  return specsFirst([...enabled.filter((x) => x !== id), ...providers, id]);
}

/** Whether two lists name the same plugins in the same order. */
export function sameProfile(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function dedupe(ids: string[]): string[] {
  return ids.filter((id, i) => ids.indexOf(id) === i);
}
