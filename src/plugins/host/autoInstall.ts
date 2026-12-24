// Agent plugins installed for the commands found on this machine
// (specs/agents/agent-plugins.feature.md "Agent plugins are installed for
// the commands found on this machine"): at start, each marketplace row that
// names an agent whose command is on PATH, and whose plugin is not
// installed, is installed the way Settings → Plugins would — once. What was
// installed this way is remembered in the profile section, so a plugin the
// user removed is not installed again; a start that cannot reach the
// marketplace installs nothing and says so in the log. A row the index
// tags `experimental` is never installed this way, nor offered: the user
// picks it in the marketplace list (specs/app/plugins.feature.md "Plugins
// are classified by tags, and the experimental ones are listed when asked
// for"). Not in the hosted
// app, and not in the demo, whose agent is its own simulation. Called from
// applyStartupState (src/server/api.ts) without being awaited, after the
// marketplaces are pulled when any external plugin is installed
// (refreshMarketplacesOnStart). The offers
// (what the pane shows as installable) read the cached indexes only, so a
// start never waits on git for them.
//
// Retired built-ins flagged `autoInstall` (qTest, specs/external-links/
// qtest-test-cases.feature.md "An app that had qTest on installs it from the
// marketplace") are installed the same way where a profile has them on:
// at start — once, remembered on success, so a start that could not reach
// the marketplace tries again next time — and when their switch goes on.
// One flagged `"everyone"` is installed at start whatever the profiles say
// (specs/app/plugins.feature.md "A plugin everyone had is installed on the
// first start"), just as once.
//
// An installed plugin older than the oldest version this app loads
// (src/plugins/manifest.ts minVersion) is updated at start without asking,
// one held at that version too (specs/app/plugins.feature.md "A plugin too
// old for the app is updated by itself").

import { which } from "../../server/run";
import type { AgentOffer } from "../../server/agentTypes";
import { PROFILE_KEY, onInAnyProfile } from "../profile";
import type { PluginManifest } from "../manifest";
import { pluginBelowMinimum, profileManifests, retiredManifests } from "../builtin/manifests";
import {
  DEFAULT_MARKETPLACES,
  isDefaultMarketplace,
  isExperimental,
  marketplaceEntries,
  marketplaceOfRecord,
  newestInstallable,
  pluginUpdates,
  type InstalledForUpdate,
  type MarketplaceIndex,
  type MarketplacePlugin,
  type MarketplaceRef,
  type PluginUpdate,
} from "../marketplace";
import { externalPlugin, externalPluginIds, pluginStates } from "./loader";
import { cachedMarketplaceIndexes, confirmInstall, loadMarketplaces, updatePlugin } from "./marketplace";
import { discoverPlugins } from "./sources";
import { version as appVersion } from "../../../package.json";

/** The profile key that remembers what auto-install put in place. */
export const AUTO_INSTALLED_KEY = "autoInstalled";

type State = Record<string, unknown>;

function profileSection(state: State): Record<string, unknown> {
  const section = state[PROFILE_KEY];
  return section && typeof section === "object" ? (section as Record<string, unknown>) : {};
}

/** The ids auto-install has put in place before, from the profile section. */
export function autoInstalled(state: State): string[] {
  const raw = profileSection(state)[AUTO_INSTALLED_KEY];
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
}

/** Remember an id as auto-installed, in place. */
export function rememberAutoInstalled(state: State, id: string): void {
  const section = { ...profileSection(state) };
  const list = autoInstalled(state);
  if (!list.includes(id)) section[AUTO_INSTALLED_KEY] = [...list, id];
  state[PROFILE_KEY] = section;
}

export interface AutoInstallDeps {
  /** The marketplaces to read; default: the profile's, else the SpecDriven index. */
  marketplaces?: readonly MarketplaceRef[];
  /** Whether a command is on PATH; default: src/server/run.ts which. */
  commandFound?: (command: string) => boolean;
  /** The plugin ids already installed; default: a scan of the plugin folders. */
  installed?: () => Promise<string[]>;
  /** Install one row; default: the marketplace's confirmInstall. */
  install?: (entry: MarketplaceRef, name: string) => Promise<unknown>;
  /** Read the indexes; default: loadMarketplaces without a refresh. */
  indexes?: (entries: readonly MarketplaceRef[]) => Promise<{ entry: MarketplaceRef; plugins: MarketplacePlugin[]; error?: string }[]>;
  /** The folder plugins the loader knows; default: src/plugins/host/loader.ts externalPluginIds. */
  externalPlugins?: () => string[];
  /** Pull the marketplaces; default: loadMarketplaces with a refresh. */
  refresh?: (entries: readonly MarketplaceRef[]) => Promise<{ name: string; error?: string }[]>;
  log?: (line: string) => void;
  /** The retired built-ins; default: src/plugins/builtin/manifests.ts retiredManifests. */
  retired?: readonly PluginManifest[];
}

// Injection seam (the folderChooser pattern): what the start's install
// reaches for — the marketplace, PATH, the plugin folders — swapped by a
// test for fakes; null restores the defaults.
let startDeps: AutoInstallDeps | null = null;

export function setAutoInstallDeps(deps: AutoInstallDeps | null): AutoInstallDeps | null {
  const previous = startDeps;
  startDeps = deps;
  return previous;
}

/** The dependencies the start's install runs with: the seam's, else the defaults. */
export function autoInstallDeps(): AutoInstallDeps {
  return startDeps ?? {};
}

export interface AutoInstallResult {
  installed: string[];
  skipped: { name: string; why: string }[];
  errors: string[];
}

export interface StartupRefreshResult {
  refreshed: string[];
  errors: string[];
}

/**
 * Pull the marketplaces at start (specs/app/plugins.feature.md "The
 * marketplaces are refreshed on start when external plugins are
 * installed"): the default SpecDriven index always, so the agent install
 * and the update check (S14) read it as it is now; every other one only
 * when a plugin comes from outside the app, so Settings → Plugins offers
 * Update for what changed since. With only built-ins and no default
 * marketplace named nothing is pulled: null. A marketplace that cannot be
 * reached keeps its cache and is logged.
 */
export async function refreshMarketplacesOnStart(
  state: State,
  deps: AutoInstallDeps = {},
): Promise<StartupRefreshResult | null> {
  const log = deps.log ?? ((line) => console.log(`[plugins] ${line}`));
  const externals = (deps.externalPlugins ?? externalPluginIds)();
  const named = deps.marketplaces ?? marketplaceEntries(profileSection(state));
  const marketplaces = externals.length > 0 ? named : named.filter(isDefaultMarketplace);
  if (marketplaces.length === 0) return null;
  const refresh =
    deps.refresh ??
    (async (entries: readonly MarketplaceRef[]) =>
      (await loadMarketplaces(entries, { refresh: true })).map((m) => ({ name: m.name, ...(m.error ? { error: m.error } : {}) })));
  const result: StartupRefreshResult = { refreshed: [], errors: [] };
  for (const { name, error } of await refresh(marketplaces)) {
    if (error) {
      result.errors.push(`${name}: ${error}`);
      log(`marketplace ${name} not refreshed on start; its cache stays (${error})`);
    } else {
      result.refreshed.push(name);
    }
  }
  if (result.refreshed.length > 0) {
    log(
      `refreshed ${result.refreshed.join(", ")} on start` +
        (externals.length > 0 ? ` for ${externals.length} external plugin(s)` : ""),
    );
  }
  return result;
}

/**
 * The installed marketplace plugins whose index row moved on since they
 * were installed (specs/app/plugins.feature.md "Plugins with an update are
 * offered in a dialog at start"), from the indexes on disk — what the start
 * just pulled. Reads no git.
 */
export async function startupUpdates(
  state: State,
  deps: {
    marketplaces?: readonly MarketplaceRef[];
    installed?: () => InstalledForUpdate[];
    indexes?: (entries: readonly MarketplaceRef[]) => Promise<{ entry: MarketplaceRef; index: MarketplaceIndex }[]>;
  } = {},
): Promise<PluginUpdate[]> {
  const marketplaces = deps.marketplaces ?? marketplaceEntries(profileSection(state));
  const installed = deps.installed ?? installedFromMarketplace;
  const indexes = deps.indexes ?? cachedMarketplaceIndexes;
  return pluginUpdates(installed(), await indexes(marketplaces), appVersion);
}

/** What updateTooOldPlugins reaches for; each defaults to the real thing. */
export interface TooOldDeps {
  marketplaces?: readonly MarketplaceRef[];
  installed?: () => InstalledForUpdate[];
  indexes?: (entries: readonly MarketplaceRef[]) => Promise<{ entry: MarketplaceRef; index: MarketplaceIndex }[]>;
  update?: (id: string, entries: readonly MarketplaceRef[], opts: { version?: string }) => Promise<unknown>;
  log?: (line: string) => void;
}

/**
 * Update the installed plugins this app refuses for their age
 * (pluginBelowMinimum), without asking: they do not run, so there is nothing
 * to agree to, and one held at an old version is moved on with the rest. To
 * the newest version the app can run, from the marketplace copies on disk —
 * what the start just pulled, or an offline start's copy when it lists one.
 * One that cannot be updated stays off with its reason in Settings, and the
 * next start tries again. The caller rescans the plugins afterwards; the
 * answer is the ids updated.
 */
export async function updateTooOldPlugins(state: State, deps: TooOldDeps = {}): Promise<string[]> {
  const log = deps.log ?? ((line) => console.log(`[plugins] ${line}`));
  const old = (deps.installed ?? installedFromMarketplace)().filter(
    (p) => p.install && pluginBelowMinimum(p.id, p.version) !== null,
  );
  if (old.length === 0) return [];
  const marketplaces = deps.marketplaces ?? marketplaceEntries(profileSection(state));
  const indexes = await (deps.indexes ?? cachedMarketplaceIndexes)(marketplaces);
  const updated: string[] = [];
  for (const { id, version, install } of old) {
    const why = pluginBelowMinimum(id, version);
    const entry = marketplaceOfRecord(install!, indexes.map((i) => i.entry));
    const row = indexes.find((i) => i.entry === entry)?.index.plugins.find((p) => p.name === install!.name);
    const target = newestInstallable(row?.releases ?? [], appVersion);
    if (!target) {
      log(`${why}, and no marketplace here has one; ${id} stays off until the next start finds it`);
      continue;
    }
    try {
      await (deps.update ?? updatePlugin)(id, marketplaces, { version: target.version });
      updated.push(id);
      log(`${why}; updated to ${target.version}`);
    } catch (e) {
      log(`${why}; could not update it: ${(e as Error).message}; trying again next start`);
    }
  }
  return updated;
}

/** The plugins installed from a marketplace, as the update checks read them. */
function installedFromMarketplace(): InstalledForUpdate[] {
  return pluginStates()
    .filter((p) => p.installed && !p.builtin && p.source === "home")
    .map((p) => ({ id: p.id, displayName: p.displayName, version: p.version, install: externalPlugin(p.id)?.install }));
}

/**
 * Install the agent plugins whose commands this machine has. Reads the
 * settings, installs, records each id, and persists; the caller rescans
 * the plugins afterwards.
 */
export async function ensureCommandPlugins(
  state: State,
  persist: (state: State) => Promise<void>,
  deps: AutoInstallDeps = {},
): Promise<AutoInstallResult> {
  const log = deps.log ?? ((line) => console.log(`[plugins] ${line}`));
  const marketplaces = deps.marketplaces ?? marketplaceEntries(profileSection(state));
  const commandFound = deps.commandFound ?? ((command) => which(command) !== null);
  const installed =
    deps.installed ??
    (async () => (await discoverPlugins({ dataDir: null, paths: [], appVersion })).filter((p) => !p.error || p.tooOld).map((p) => p.id));
  const install = deps.install ?? confirmInstall;
  const indexes =
    deps.indexes ??
    (async (entries: readonly MarketplaceRef[]) =>
      (await loadMarketplaces(entries, { refresh: false })).map((m) => ({
        entry: { name: m.name, source: m.source },
        plugins: m.index?.plugins ?? [],
        ...(m.error ? { error: m.error } : {}),
      })));

  const result: AutoInstallResult = { installed: [], skipped: [], errors: [] };
  const present = await installed();
  const before = autoInstalled(state);
  let changed = false;
  for (const { entry, plugins, error } of await indexes(marketplaces)) {
    if (error) {
      log(`marketplace ${entry.name} not reachable; installing no agent plugins from it (${error})`);
      result.errors.push(`${entry.name}: ${error}`);
      continue;
    }
    for (const row of plugins) {
      if (!row.agent) continue;
      // Experimental: installed when the user picks it in the marketplace, never unasked.
      if (isExperimental(row)) {
        result.skipped.push({ name: row.name, why: "experimental" });
        continue;
      }
      if (present.includes(row.name)) {
        result.skipped.push({ name: row.name, why: "installed" });
        continue;
      }
      if (before.includes(row.name)) {
        result.skipped.push({ name: row.name, why: "removed by the user" });
        continue;
      }
      if (!commandFound(row.agent.command)) {
        result.skipped.push({ name: row.name, why: `no \`${row.agent.command}\` on PATH` });
        continue;
      }
      try {
        await install(entry, row.name);
        rememberAutoInstalled(state, row.name);
        changed = true;
        result.installed.push(row.name);
        log(`installed ${row.name} from ${entry.name} for the \`${row.agent.command}\` command`);
      } catch (e) {
        result.errors.push(`${row.name}: ${(e as Error).message}`);
        log(`could not install ${row.name} from ${entry.name}: ${(e as Error).message}`);
      }
    }
  }
  if (changed) await persist(state);
  return result;
}

/**
 * Install the retired built-ins flagged `autoInstall` that a profile has on
 * — or, flagged `"everyone"`, whatever the profiles say — and no plugin
 * folder holds, from the first marketplace whose index lists them by id. At
 * start (the default) an id already installed this way once is left alone —
 * the user may have removed it since; `again` installs the named ids
 * regardless, for a switch the user just turned on. An id is remembered only
 * once it is installed, so a marketplace that cannot be reached, or does not
 * list it yet, means another try next start. One for everyone that is there
 * already is remembered too: it is wanted whatever the lists say, so its
 * removal later would otherwise bring it back. The caller rescans the
 * plugins afterwards.
 */
export async function ensureRetiredPlugins(
  state: State,
  persist: (state: State) => Promise<void>,
  deps: AutoInstallDeps = {},
  opts: { ids?: readonly string[]; again?: boolean } = {},
): Promise<AutoInstallResult> {
  const log = deps.log ?? ((line) => console.log(`[plugins] ${line}`));
  const result: AutoInstallResult = { installed: [], skipped: [], errors: [] };
  const before = autoInstalled(state);
  const wanted = (deps.retired ?? retiredManifests).filter(
    (m) =>
      m.autoInstall &&
      (!opts.ids || opts.ids.includes(m.id)) &&
      (m.autoInstall === "everyone" ||
        onInAnyProfile(state, m.id, deps.retired ? [...profileManifests, ...deps.retired] : profileManifests)),
  );
  if (wanted.length === 0) return result;
  const present = await (
    deps.installed ??
    (async () => (await discoverPlugins({ dataDir: null, paths: [], appVersion })).filter((p) => !p.error || p.tooOld).map((p) => p.id))
  )();
  const due: PluginManifest[] = [];
  let changed = false;
  for (const m of wanted) {
    if (present.includes(m.id)) {
      result.skipped.push({ name: m.id, why: "installed" });
      if (m.autoInstall === "everyone" && !before.includes(m.id)) {
        rememberAutoInstalled(state, m.id);
        changed = true;
      }
    } else if (!opts.again && before.includes(m.id)) result.skipped.push({ name: m.id, why: "removed by the user" });
    else due.push(m);
  }
  if (due.length === 0) {
    if (changed) await persist(state);
    return result;
  }
  const marketplaces = deps.marketplaces ?? marketplaceEntries(profileSection(state));
  const install = deps.install ?? confirmInstall;
  const indexes =
    deps.indexes ??
    (async (entries: readonly MarketplaceRef[]) =>
      (await loadMarketplaces(entries, { refresh: false })).map((m) => ({
        entry: { name: m.name, source: m.source },
        plugins: m.index?.plugins ?? [],
        ...(m.error ? { error: m.error } : {}),
      })));
  const read = await indexes(marketplaces);
  for (const m of due) {
    const from = read.find((r) => !r.error && r.plugins.some((row) => row.name === m.id));
    if (!from) {
      const unreachable = read.filter((r) => r.error).map((r) => `${r.entry.name}: ${r.error}`);
      result.errors.push(...unreachable.filter((e) => !result.errors.includes(e)));
      result.skipped.push({ name: m.id, why: "in no marketplace" });
      log(
        `${reasonFor(m)}, and no marketplace lists \`${m.id}\`` +
          (unreachable.length > 0 ? ` (not reachable: ${unreachable.join("; ")})` : "") +
          "; trying again next start",
      );
      continue;
    }
    try {
      await install(from.entry, m.id);
      rememberAutoInstalled(state, m.id);
      changed = true;
      result.installed.push(m.id);
      log(`installed ${m.id} from ${from.entry.name}: ${reasonFor(m)}`);
    } catch (e) {
      result.errors.push(`${m.id}: ${(e as Error).message}`);
      log(`could not install ${m.id} from ${from.entry.name}: ${(e as Error).message}; trying again next start`);
    }
  }
  if (changed) await persist(state);
  return result;
}

/** Why a retired built-in is installed unasked, for the log. */
function reasonFor(m: PluginManifest): string {
  return m.autoInstall === "everyone"
    ? `${m.displayName} comes with the app and is no longer built in`
    : `${m.displayName} was on and is no longer built in`;
}

/**
 * The agent plugins the cached marketplace indexes offer and that are not
 * registered: what the pane names as installable (src/frontend/
 * AgentPane.tsx AgentEmptyGuide). Reads the caches on disk only.
 */
export async function agentOffers(
  state: State,
  registered: readonly string[],
  deps: { commandFound?: (command: string) => boolean; marketplaces?: readonly MarketplaceRef[] } = {},
): Promise<AgentOffer[]> {
  const commandFound = deps.commandFound ?? ((command) => which(command) !== null);
  const marketplaces = deps.marketplaces ?? marketplaceEntries(profileSection(state));
  const offers: AgentOffer[] = [];
  for (const { entry, index } of await cachedMarketplaceIndexes(marketplaces)) {
    for (const row of index.plugins) {
      if (!row.agent || registered.includes(row.agent.id)) continue;
      if (isExperimental(row)) continue; // listed in the marketplace once its tag is picked
      if (offers.some((o) => o.plugin === row.name)) continue;
      offers.push({
        plugin: row.name,
        marketplace: entry.name,
        label: row.agent.id.charAt(0).toUpperCase() + row.agent.id.slice(1),
        description: row.description,
        cli: row.agent.command,
        cliFound: commandFound(row.agent.command),
      });
    }
  }
  return offers;
}

export { DEFAULT_MARKETPLACES };
