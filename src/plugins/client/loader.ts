// The browser loader (specs/app/plugins.feature.md): one kernel context for
// the app, the tab registry on it, and the plugins mounted and unmounted as
// `GET /api/state` reports them — the server decides, from the profile, and
// the client follows. A built-in's browser half is in the bundle; any
// other's is imported from the url the server serves it at, revision
// included, and a new revision — the plugin was rebuilt — remounts it
// without a reload. Mounting registers the tab and loads the module's
// store; disposing unwinds both, and App goes home when the tab an open
// view belonged to is gone.

import { Context, type Plugin, type Scope } from "../kernel";
import { DOCUMENTS_EVENT } from "../shared";
import aiSettings from "../builtin/ai/client";
import { builtinClientPlugins } from "../builtin/client";
import { Registry, type PluginView, type TabPlugin } from "./tabs";
import { settingsSections } from "./settings";
import { featureActions, featureDialogs } from "./featureActions";
import { folderActions } from "./folderActions";
import { imageTools } from "./imageTools";
import { linkPrograms } from "./linkPrograms";
import { shellWidgets } from "./shellWidgets";
import { commands } from "./commands";
import { titlePrefixes } from "./titlePrefix";
import { filesPlugin } from "../../frontend/files/plugin";

export const client = new Context();
/** Each plugin's position in the profile, which is its tab's position. */
const rank = new Map<string, number>();
export const tabs = new Registry<TabPlugin>((tab) => rank.get(tab.id));
client.provide("tabs", tabs);
client.provide("settings", settingsSections);
client.provide("featureActions", featureActions);
client.provide("featureDialogs", featureDialogs);
client.provide("folderActions", folderActions);
client.provide("imageTools", imageTools);
client.provide("linkPrograms", linkPrograms);
client.provide("shellWidgets", shellWidgets);
client.provide("commands", commands);
client.provide("titlePrefixes", titlePrefixes);
// Settings → AI (src/plugins/builtin/ai, specs/agents/ai-service.feature.md
// "The service is part of the app"): mounted for good, on no folder's list.
client.plugin(aiSettings);

const mounted = new Map<string, { scope: Scope; rev?: string }>();
let turn: Promise<void> = Promise.resolve();
/** Plugins between an unmount and the remount of a new build. */
const remounting = new Set<string>();
/** The Files tab's scope, mounted for one open code repository. */
let filesScope: { scope: Scope; root: string } | null = null;

/**
 * Whether a tab that just vanished is about to be back — its plugin was
 * rebuilt — so App need not go home from a view of it.
 */
export function isRemounting(id: string): boolean {
  return remounting.has(id);
}

/**
 * One row of `GET /api/state`'s `plugins` (src/plugins/host/loader.ts
 * PluginState), in the profile's order: what the browser mounts, and what
 * Settings → Plugins lists.
 */
export interface PluginStatus {
  id: string;
  /** Listed in the profile — what mounts the browser half. */
  enabled: boolean;
  displayName?: string;
  description?: string;
  version?: string;
  builtin?: boolean;
  /** Where it was loaded from: builtin, home, repo or path. */
  source?: string;
  /** The plugin's folder, for one from a folder. */
  dir?: string;
  installed?: boolean;
  /** False for a plugin under the data repo not trusted yet. */
  trusted?: boolean;
  /** The host half is mounted and applied. */
  active?: boolean;
  /** The browser half's url, revision included, for a plugin from a folder. */
  client?: string;
  rev?: string;
  /** The urls of its on-demand parts, by name. */
  lazy?: Record<string, string>;
  permissions?: string[];
  /** The shared services the plugin provides, with their contract versions. */
  provides?: Record<string, string>;
  /** The shared services the plugin needs before it runs. */
  requires?: Record<string, string>;
  /** On and not running: the service it waits for, and what would bring it. */
  waitingFor?: string;
  /** Where a marketplace install came from, when it was one. */
  install?: {
    marketplace: string;
    name: string;
    ref?: string;
    version?: string;
    installedAt?: string;
    /** The version the last switch replaced: what Roll back puts back. */
    previous?: string;
    /** Kept at a version older than the newest by the user's own pick. */
    held?: boolean;
  };
  error?: string;
}

/** What every browser half is configured with. */
export interface ClientConfig {
  /** Demo mode (src/server/demo.ts): read-only modules, no writes offered. */
  demo: boolean;
  /**
   * `GET /api/state`'s payload as it stood at mount; later changes arrive
   * as the "settings/changed" event.
   */
  settings?: Record<string, unknown>;
  /**
   * The code repository open in place of a specifications folder
   * (specs/app/code-repo-mode.feature.md), or null/absent for none. While
   * one is open the Files tab is mounted for it and the built-in plugins —
   * the specifications modules — are not; an installed plugin (a coding
   * agent's sign-in settings) still is.
   */
  codeRepo?: string | null;
  /**
   * A part of the browser half the manifest names under `lazy`, fetched the
   * first time it is asked for (specs/app/plugins.feature.md "A plugin loads
   * part of its browser half on demand"); what its module exports. Given to
   * a plugin from a folder; a built-in is in the app's own bundle, and
   * imports what it needs.
   */
  load?<T = Record<string, unknown>>(name: string): Promise<T>;
}

/** Whether a plugin is one of the app's built-in modules, all of them about specifications. */
function isBuiltin(row: PluginStatus): boolean {
  return row.builtin === true || builtinClientPlugins.some((p) => p.manifest.id === row.id);
}

/**
 * Bring the mounted client halves in line with what the server reports:
 * the enabled plugins in the profile's order, which the tabs take. Resolves
 * once every newly mounted plugin has applied — loaded its store — so a deep
 * link that follows finds the data there.
 */
export function syncClientPlugins(
  plugins: PluginStatus[] | undefined,
  config: ClientConfig = { demo: false },
): Promise<void> {
  const run = turn.then(async () => {
    // Named outright, or as the state payload reports it — every caller
    // hands that payload over, so a Settings change keeps the Files tab.
    const reported = config.settings?.codeRepoMode === true ? config.settings.codeRepoDir : null;
    const codeRepo = config.codeRepo !== undefined ? config.codeRepo || null : typeof reported === "string" ? reported : null;
    const rows = (plugins ?? []).filter((p) => p.enabled && p.active !== false && !(codeRepo && isBuiltin(p)));
    const enabled = rows.map((p) => p.id);
    rank.clear();
    enabled.forEach((id, i) => rank.set(id, i));
    for (const [id, { scope, rev }] of [...mounted]) {
      const row = rows.find((p) => p.id === id);
      // Gone from the profile, or rebuilt: unmount, and mount the new build below.
      if (!row || (row.rev !== undefined && row.rev !== rev)) {
        if (row) remounting.add(id);
        mounted.delete(id);
        await scope.dispose();
      }
    }
    // The Files tab follows the open code repository: gone with it, made
    // anew for another.
    if (filesScope && filesScope.root !== codeRepo) {
      const old = filesScope;
      filesScope = null;
      await old.scope.dispose();
    }
    if (codeRepo && !filesScope) {
      const scope = client.plugin(filesPlugin, { codeRepo });
      filesScope = { scope, root: codeRepo };
      await scope.ready;
    }
    for (const row of rows) {
      if (mounted.has(row.id)) continue;
      const builtin = builtinClientPlugins.find((p) => p.manifest.id === row.id);
      if (builtin) {
        const scope = client.plugin(builtin.plugin, config);
        mounted.set(row.id, { scope });
        await scope.ready;
        continue;
      }
      if (!row.client) continue;
      const plugin = await importClientHalf(row);
      if (!plugin) continue;
      const scope = client.plugin(plugin, { ...config, manifest: row, load: partLoader(row) });
      mounted.set(row.id, { scope, rev: row.rev });
      await scope.ready;
      if (scope.error) setLoadError(row.id, scope.error.message);
    }
    // A reorder without a mount or unmount still moves the tabs.
    tabs.resort();
    if (remounting.size > 0) {
      // Whether or not the new build mounted, App looks at the tabs again.
      remounting.clear();
      tabs.touch();
    }
  });
  turn = run.catch(() => {});
  return run;
}

/** What a url the server gave is on this page — `app://specdriven/` on the desktop — when there is one. */
function pageUrl(url: string): string {
  return new URL(url, typeof location === "undefined" ? undefined : location.href).href;
}

/** `config.load` for a plugin: its on-demand parts, by name. */
function partLoader(row: PluginStatus): NonNullable<ClientConfig["load"]> {
  return async <T>(name: string): Promise<T> => {
    const url = row.lazy && Object.hasOwn(row.lazy, name) ? row.lazy[name] : undefined;
    if (!url) throw new Error(`${row.id} names no "${name}" under "lazy" in its manifest`);
    return (await import(/* @vite-ignore */ pageUrl(url))) as T;
  };
}

/** A plugin's browser half from the url the server serves it at. */
async function importClientHalf(row: PluginStatus): Promise<Plugin<Context> | null> {
  try {
    const mod = (await import(/* @vite-ignore */ pageUrl(row.client!))) as { default?: unknown };
    const plugin = mod.default as Plugin<Context> | undefined;
    if (!plugin || typeof plugin.apply !== "function") {
      throw new Error("the browser half's default export is not a plugin ({ name, apply })");
    }
    setLoadError(row.id, null);
    return { ...plugin, name: row.id };
  } catch (e) {
    const message = `loading the browser half: ${(e as Error).message}`;
    console.error(`[plugins] ${row.id}: ${message}`);
    setLoadError(row.id, message);
    return null;
  }
}

// ---- load errors, for Settings → Plugins ------------------------------------

const loadErrors = new Map<string, string>();
const errorListeners = new Set<() => void>();
let errorsSnapshot: ReadonlyMap<string, string> = new Map();

function setLoadError(id: string, message: string | null): void {
  if (message === null ? !loadErrors.delete(id) : loadErrors.get(id) === message) return;
  if (message !== null) loadErrors.set(id, message);
  errorsSnapshot = new Map(loadErrors);
  for (const l of errorListeners) l();
}

/** The browser-side load errors by plugin id, as a store React can subscribe to. */
export const clientLoadErrors = {
  subscribe(listener: () => void): () => void {
    errorListeners.add(listener);
    return () => {
      errorListeners.delete(listener);
    };
  },
  snapshot(): ReadonlyMap<string, string> {
    return errorsSnapshot;
  },
};

// ---- the change stream --------------------------------------------------------

/**
 * Hear of a plugin rebuilt or a folder come or gone (`GET /api/plugins/
 * events`, src/plugins/host/loader.ts): the app re-reads its state then,
 * and the new build mounts in place of the old. Returns the disposer.
 *
 * The same stream says when a peer's edit to a feature landed in the data
 * folder (`notifyDocumentsChange` there); `onDocuments` hears of those, with
 * the feature that changed.
 */
export function watchPluginChanges(
  onChange: () => void,
  onDocuments?: (file: string) => void,
): () => void {
  if (typeof EventSource === "undefined") return () => {};
  const source = new EventSource("/api/plugins/events");
  source.onmessage = () => onChange();
  if (onDocuments) {
    source.addEventListener(DOCUMENTS_EVENT, (event) => {
      onDocuments(documentsEventFile((event as MessageEvent).data));
    });
  }
  return () => source.close();
}

/** The feature a documents event names; "" when its data says none. */
export function documentsEventFile(data: unknown): string {
  if (typeof data !== "string") return "";
  try {
    const file = (JSON.parse(data) as { file?: unknown } | null)?.file;
    return typeof file === "string" ? file : "";
  } catch {
    return "";
  }
}

/** The mounted tab whose urls a path belongs to, with the view it names. */
export function matchPluginRoute(pathname: string): { tab: TabPlugin; view: unknown } | null {
  for (const tab of tabs.list()) {
    const view = tab.route.match(pathname);
    if (view !== null) return { tab, view };
  }
  return null;
}

/** The url of a plugin view, from the tab that owns it. */
export function pluginViewPath(open: PluginView): string | null {
  const tab = tabs.get(open.tab);
  return tab ? tab.route.path(open.view) : null;
}
