// What a plugin says about itself, shared by both halves and by the loaders
// (specs/app/plugins.feature.md). A built-in plugin declares this in code;
// a packaged one carries it under `specdriven` in its package.json, which
// `parsePackageManifest` reads and checks against this app.

import { readServiceMap, type ServiceMap } from "./requirements";

export interface PluginManifest {
  /** Stable id: the tab id, the profile entry, the scope name. */
  id: string;
  /** The kernel contract the plugin was written against. */
  api: "1";
  displayName: string;
  description: string;
  /**
   * Whether the plugin is on for a profile that never named it — a settings
   * file from before plugins with no switch for it, or none at all
   * (specs/app/plugins.feature.md "The profile lists enabled plugins in tab
   * order"); for a plugin found in a folder, whether it goes on when it is
   * first found.
   */
  defaultEnabled: boolean;
  /**
   * Whether the plugin switches itself on in every data folder the first
   * time this device opens the folder with it installed — the way a plugin
   * found in a folder goes on — rather than waiting for a profile that
   * never named it. For a plugin with no tab, which costs the sidebar
   * nothing: the coding agents (specs/agents/agent-plugins.feature.md). A
   * later switch-off is kept per folder.
   */
  autoEnable?: boolean;
  /**
   * The Settings key the module's switch lived under before the profile
   * (`testing`, `issues`, …). A settings file that still has it is read as
   * the matching profile once, and `PUT /api/state` keeps taking the key as
   * an alias for one release (src/plugins/profile.ts).
   */
  legacyKey?: string;
  /**
   * A retired built-in's only (src/plugins/builtin/manifests.ts
   * retiredManifests): an app that finds it on in a profile and not
   * installed installs it from the marketplace by itself — at start, and
   * when its switch goes on (src/plugins/host/autoInstall.ts
   * ensureRetiredPlugins). qTest, Jira, whose import dialog stayed in the
   * core, and Confluence, whose link did; the Event Models wait for "Find in
   * marketplace" instead.
   *
   * `"everyone"` installs it whether or not a profile has it on, new
   * installs included: for a module everyone had, whose absence would be a
   * loss (specs/app/plugins.feature.md "A plugin everyone had is installed
   * on the first start"). Once — removed since, it stays removed.
   */
  autoInstall?: boolean | "everyone";
  /**
   * A retired built-in's only: the oldest version of the plugin this app
   * loads. An older one, wherever it comes from, is refused with the reason
   * (src/plugins/builtin/manifests.ts pluginBelowMinimum), and one from a
   * marketplace is updated at start without asking (src/plugins/host/
   * autoInstall.ts updateTooOldPlugins). For a plugin whose older versions
   * would do harm here, not for one that merely lacks something.
   */
  minVersion?: string;
  /**
   * Url prefixes the plugin's views live under (`/tests`). The server serves
   * the app shell for them whether or not the plugin is on, so a deep link
   * to a switched-off module still lands in the app and goes home there.
   */
  paths?: string[];
  /** The package's version; a built-in's is the app's. */
  version?: string;
  /** The oldest app the plugin runs in. */
  minAppVersion?: string;
  /** Declarative in v1 — plugins are trusted and run in process. */
  permissions?: string[];
  /**
   * The shared services the plugin's host half provides, each with the
   * version of its contract: `{ "ai": "1" }` (specs/app/plugins.feature.md
   * "A plugin says which services it needs", docs/ADR/0001-shared-services
   * -for-plugins.md).
   */
  provides?: ServiceMap;
  /**
   * The shared services the plugin needs before it runs, each with the
   * contract version it was written against. The loader keeps the plugin
   * waiting until every one is there, says what it waits for, and refuses
   * one whose major differs from what is provided.
   */
  requires?: ServiceMap;
  /** The prebuilt host half, relative to the package (`./dist/host.js`). */
  host?: string;
  /** The prebuilt browser half, relative to the package. */
  client?: string;
  /**
   * Parts of the browser half the page fetches only when the plugin asks
   * for them (specs/app/plugins.feature.md "A plugin loads part of its
   * browser half on demand"), by name, prebuilt: `{ "pane": "./dist/pane.js" }`.
   * The browser half is loaded as the app opens, so a large library belongs
   * here. The browser half gets one with `config.load("pane")`
   * (src/plugins/client/loader.ts ClientConfig).
   */
  lazy?: Record<string, string>;
  /** The TypeScript sources the app builds itself when it runs on Bun. */
  src?: { host?: string; client?: string; lazy?: Record<string, string> };
}

/** The name of an on-demand part: its file in `dist/` and in its url. */
const LAZY_NAME = /^[a-z][a-z0-9-]*$/;

/** The kernel contract this app speaks; a manifest's `api` major must match. */
export const API_MAJOR = 1;

/**
 * A plugin id: a package-like name, scoped or not — `tests`, `jira-tab`,
 * `@acme/jira-tab`. It names the profile entry, the scope, the tab and the
 * bundle url, where it travels encoded as one path segment.
 */
export const PLUGIN_ID_PATTERN = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/** The `specdriven` section a package.json carries, as far as the loader reads it. */
export interface PackageManifestJson {
  name?: unknown;
  version?: unknown;
  specdriven?: unknown;
}

/**
 * Read a package.json's `specdriven` section as a manifest, refusing one
 * the app cannot load: no section, a bad id, an `api` major the kernel does
 * not speak, a `minAppVersion` newer than this app, a half that points
 * outside the package, or no half at all. The error's message is the reason
 * Settings → Plugins shows.
 */
export function parsePackageManifest(raw: unknown, appVersion: string): PluginManifest {
  if (!raw || typeof raw !== "object") throw new Error("package.json is not an object");
  const pkg = raw as PackageManifestJson;
  const section = pkg.specdriven;
  if (!section || typeof section !== "object") {
    throw new Error('package.json has no "specdriven" section');
  }
  const s = section as Record<string, unknown>;
  const id = typeof s.id === "string" ? s.id : typeof pkg.name === "string" ? pkg.name : "";
  if (!PLUGIN_ID_PATTERN.test(id)) {
    throw new Error(
      id
        ? `"${id}" is not a plugin id (lowercase letters, digits, ".", "_", "-", optionally @scope/)`
        : "the manifest names no id",
    );
  }
  const api = s.api === undefined ? "" : String(s.api);
  const major = Number.parseInt(api, 10);
  if (!api || Number.isNaN(major)) throw new Error('the manifest names no "api" version');
  if (major !== API_MAJOR) {
    throw new Error(`the plugin needs plugin api ${api}; this app speaks api ${API_MAJOR}`);
  }
  const minAppVersion = typeof s.minAppVersion === "string" ? s.minAppVersion : undefined;
  if (minAppVersion && compareVersions(appVersion, minAppVersion) < 0) {
    throw new Error(`the plugin needs SpecDriven ${minAppVersion} or newer; this is ${appVersion}`);
  }
  const rel = (key: string, value: unknown): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value) throw new Error(`"${key}" must be a relative path`);
    if (!isInsidePackage(value)) throw new Error(`"${key}" must stay inside the package: ${value}`);
    return value;
  };
  const host = rel("host", s.host);
  const client = rel("client", s.client);
  const relMap = (key: string, value: unknown): Record<string, string> | undefined => {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`"${key}" must name files by part: { "pane": "./dist/pane.js" }`);
    }
    const files: Record<string, string> = {};
    for (const [name, path] of Object.entries(value)) {
      // The built part sits beside the halves, under its own name.
      if (!LAZY_NAME.test(name) || name === "host" || name === "client") {
        throw new Error(`"${key}" cannot name a part "${name}" (lowercase letters, digits and "-", not host or client)`);
      }
      files[name] = rel(`${key}.${name}`, path)!;
    }
    return Object.keys(files).length > 0 ? files : undefined;
  };
  const lazy = relMap("lazy", s.lazy);
  let src: PluginManifest["src"];
  if (s.src !== undefined) {
    if (!s.src || typeof s.src !== "object") throw new Error('"src" must name host and/or client');
    const o = s.src as Record<string, unknown>;
    const srcLazy = relMap("src.lazy", o.lazy);
    src = {
      host: rel("src.host", o.host),
      client: rel("src.client", o.client),
      ...(srcLazy ? { lazy: srcLazy } : {}),
    };
  }
  if (!host && !client && !src?.host && !src?.client) {
    throw new Error("the manifest names neither a host nor a client half");
  }
  // The browser half is what asks for a part. Built from source, the parts
  // come from "src.lazy" alone, so one named in "lazy" only would be missing
  // from every build of the app's own.
  if (lazy && !client) throw new Error('"lazy" needs a "client" half to load it');
  if (src?.lazy && !src.client) throw new Error('"src.lazy" needs a "src.client" half to load it');
  const unbuilt = src?.client ? Object.keys(lazy ?? {}).find((name) => !src.lazy?.[name]) : undefined;
  if (unbuilt) throw new Error(`"lazy" names ${unbuilt}, and "src.lazy" has no source for it`);
  const paths = Array.isArray(s.paths)
    ? s.paths.filter((p): p is string => typeof p === "string" && p.startsWith("/"))
    : undefined;
  const permissions = Array.isArray(s.permissions)
    ? s.permissions.filter((p): p is string => typeof p === "string")
    : undefined;
  const provides = readServiceMap(s.provides, "provides");
  const requires = readServiceMap(s.requires, "requires");
  return {
    id,
    api: "1",
    displayName: typeof s.displayName === "string" && s.displayName ? s.displayName : id,
    description: typeof s.description === "string" ? s.description : "",
    // A plugin someone put in a folder is meant to run: on unless it says not.
    defaultEnabled: s.defaultEnabled !== false,
    ...(s.autoEnable === true ? { autoEnable: true } : {}),
    ...(paths?.length ? { paths } : {}),
    ...(typeof pkg.version === "string" ? { version: pkg.version } : {}),
    ...(minAppVersion ? { minAppVersion } : {}),
    ...(permissions ? { permissions } : {}),
    ...(provides ? { provides } : {}),
    ...(requires ? { requires } : {}),
    ...(host ? { host } : {}),
    ...(client ? { client } : {}),
    ...(lazy ? { lazy } : {}),
    ...(src ? { src } : {}),
  };
}

/** A relative path with no `..` segment and no drive or root. */
function isInsidePackage(path: string): boolean {
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path) || path.startsWith("\\")) return false;
  return !path.split(/[\\/]/).some((segment) => segment === "..");
}

/** Compare dotted versions numerically: negative when a < b, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/, "")
      .split("-")[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
