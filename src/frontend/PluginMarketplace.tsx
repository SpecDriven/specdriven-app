// Plugins → Marketplaces (specs/app/plugins.feature.md "The
// marketplace is a git repository with an index", "A plugin from the
// marketplace is installed with consent"): the git urls this machine reads,
// each cloned or pulled through the app's git engine when the list is
// opened or refreshed, and every plugin an index lists with its name,
// version, category and description — marked when installed, with Update,
// Reinstall or Remove beside it. Install shows what the manifest declares
// and a note that the plugin runs with the app's own rights, and fetches
// nothing into the profile until the user confirms. Reinstall — and Install
// of a plugin whose id is installed already, from this marketplace or one
// that was removed and added back under another name — says what it
// replaces and swaps a fresh copy in on confirmation. The hosted demo lists its
// marketplaces, open from the start, and offers none of the actions.
//
// A plugin released in versions ("Any released version of a plugin can be
// installed", "A plugin rolled back to an older version stays there until
// the user updates it") has a version chip beside its actions: its menu
// lists every version the marketplace holds, newest first, the ones this
// app cannot run greyed with the reason. Before an install it picks what
// Install fetches; on an installed plugin, picking one switches to it at
// once. A plugin put on an older version says it is held, and Update names
// the version it would move to.
//
// Tags ("Plugins are classified by tags, and the experimental ones are
// listed when asked for"): a row shows the tags its index gives it, each tag
// in a colour of its own, and every tag the marketplaces use sits above the
// lists as a filter. Picking tags — above, or on a row — narrows the lists
// to the plugins that carry all of them. A plugin tagged experimental is
// not listed until that tag is picked, unless it is installed or is the
// plugin the user came looking for.

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDown } from "lucide-react";
import type { PluginStatus } from "../plugins/client/loader";
import type { MarketplaceIndex, MarketplaceRef, PluginRelease } from "../plugins/marketplace";
import {
  EXPERIMENTAL_TAG,
  compareVersions,
  isDefaultMarketplace,
  isExperimental,
  isPrerelease,
  listedTags,
  marketplaceNameFor,
  marketplaceOfRecord,
  releaseOf,
  shownByTags,
  tagHue,
} from "../plugins/marketplace";
import { appServices } from "../plugins/builtin/manifests";
import { dependentsOf, dependentsSentence } from "../plugins/requirements";
import { Menu, type MenuItem } from "./Menu";
import type { ConfirmOptions, PromptOptions } from "./ModalPrompts";

interface MarketplaceStatus extends MarketplaceRef {
  index?: MarketplaceIndex;
  error?: string;
}

interface InstallPreview {
  id: string;
  displayName: string;
  description: string;
  version: string;
  permissions: string[];
  ref?: string;
  /** What is installed under the id now, which a confirmation replaces. */
  replaces?: { id: string; version?: string; marketplace?: string; name?: string };
  /** The shared services it provides and requires. */
  provides?: Record<string, string>;
  requires?: Record<string, string>;
  /** The plugins installed with it: each provides a service it requires. */
  providers?: InstallPreview[];
  /** The services it requires that nothing installed or listed provides. */
  unprovided?: string[];
}

export interface PluginMarketplaceProps {
  marketplaces: MarketplaceRef[];
  plugins: PluginStatus[];
  patchSettings(patch: Record<string, unknown>): Promise<boolean>;
  prompt(opts: PromptOptions): Promise<string | null>;
  confirm(opts: ConfirmOptions): Promise<boolean>;
  /**
   * A plugin the profile lists but nothing provides (a built-in that moved
   * to the marketplace): Browse opens, the rows of that name are marked and
   * scrolled to, so installing it is one click and its consent away.
   */
  wanted?: string | null;
  /**
   * Browse only (the hosted demo): the list is open from the start and
   * nothing is installed, updated, removed, refreshed or added.
   */
  readOnly?: boolean;
  /** Re-read the plugins after an install, update or removal. */
  onChanged(): Promise<void>;
}

async function call(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `${res.status} ${res.statusText}`);
  return data;
}

const post = (url: string, body: unknown) =>
  call(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Put an installed plugin on one of its released versions — an older one rolls it back. */
export const switchPluginVersion = (id: string, version: string): Promise<unknown> =>
  post(`/api/plugins/${encodeURIComponent(id)}/update`, { version });

/** The version Install and Update mean: the newest the server says this app can run. */
export function newestOffered(releases: readonly PluginRelease[]): PluginRelease | undefined {
  return releases.find((r) => !r.refusal && !isPrerelease(r.version));
}

/**
 * The version menu's rows, newest first: each with its date and notes, or
 * why this app cannot run it — then it cannot be picked. A withdrawn
 * version is listed only while it is the one installed.
 */
export function versionItems(
  releases: readonly PluginRelease[],
  current: string | undefined,
  pick: (version: string) => void,
): MenuItem[] {
  const isCurrent = (r: PluginRelease) => current !== undefined && compareVersions(r.version, current) === 0;
  return releases
    .filter((r) => r.yanked === undefined || isCurrent(r))
    .map((r) => ({
      id: r.version,
      label: `v${r.version}`,
      description: r.refusal
        ? r.refusal.replace(/^version \S+ /, "")
        : [r.date, r.notes].filter(Boolean).join(" · ") || undefined,
      checked: isCurrent(r),
      disabled: r.refusal !== undefined && !isCurrent(r),
      title: r.refusal ?? r.notes,
      onSelect: () => pick(r.version),
    }));
}

/**
 * A tag as a chip that filters by it, pressed while picked. `hue` is its
 * colour (src/plugins/marketplace.ts tagHue); `experimental` has none and
 * is drawn in the warning colour.
 */
export function TagChip({
  tag,
  hue,
  picked,
  onToggle,
}: {
  tag: string;
  hue?: number;
  picked: boolean;
  onToggle(tag: string): void;
}) {
  const experimental = tag === EXPERIMENTAL_TAG;
  return (
    <button
      type="button"
      className={`chip plugin-tag${experimental ? " tag-experimental" : ""}${picked ? " on" : ""}`}
      style={experimental || hue === undefined ? undefined : ({ "--tag-hue": String(hue) } as CSSProperties)}
      aria-pressed={picked}
      title={
        picked
          ? `Stop filtering by ${tag}`
          : experimental
            ? "List the experimental plugins: not finished, and may change or go"
            : `List only the plugins tagged ${tag}`
      }
      onClick={() => onToggle(tag)}
    >
      {tag}
    </button>
  );
}

/** The consent text: what the plugin is and what installing it means. */
export function consentBody(preview: InstallPreview, marketplace: string): string {
  const lines = [preview.description || `${preview.id} from ${marketplace}.`];
  lines.push(
    preview.permissions.length
      ? `Permissions it declares: ${preview.permissions.join(", ")}.`
      : "It declares no permissions.",
  );
  lines.push(
    "This is a third-party plugin. It runs inside SpecDriven with the app's own rights: your files, your git and GitHub access, this machine." +
      (preview.ref ? ` It is pinned to ${preview.ref} and is not updated on its own.` : " It is not updated on its own."),
  );
  // What it requires and nothing installed provides: the plugins that come
  // with it, each with what it declares, and the services nothing offers.
  for (const provider of preview.providers ?? []) {
    const services = Object.keys(provider.provides ?? {}).filter((service) => preview.requires?.[service] !== undefined);
    const what = services.length ? `the ${services.join(" and ")} service${services.length > 1 ? "s" : ""}` : "a service";
    lines.push(
      `It needs ${what}, which ${provider.displayName}${provider.version ? ` v${provider.version}` : ""} provides: ${provider.displayName} is installed with it. ` +
        (provider.permissions.length
          ? `Permissions ${provider.displayName} declares: ${provider.permissions.join(", ")}.`
          : `${provider.displayName} declares no permissions.`),
    );
  }
  for (const service of preview.unprovided ?? []) {
    lines.push(
      `It needs the ${service} service, which nothing installed and nothing in ${marketplace} provides. Installed, it waits until a plugin that provides the service is installed and on.`,
    );
  }
  if (preview.replaces) {
    const was = preview.replaces;
    const from = was.marketplace ? ` from ${was.marketplace}` : "";
    lines.push(
      `${was.id}${was.version ? ` v${was.version}` : ""}${from} is installed already. Its folder under ~/.specdriven/plugins is replaced by this fresh copy; its files in the data folder stay.`,
    );
  }
  return lines.join("\n\n");
}

export function PluginMarketplace({
  marketplaces,
  plugins,
  wanted = null,
  readOnly = false,
  patchSettings,
  prompt,
  confirm,
  onChanged,
}: PluginMarketplaceProps) {
  const [open, setOpen] = useState(readOnly);
  const [statuses, setStatuses] = useState<MarketplaceStatus[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The row whose version menu is open, and the version picked for a plugin not installed yet.
  const [versionMenu, setVersionMenu] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});
  // The tags the lists are narrowed to; none lists everything but the experimental.
  const [pickedTags, setPickedTags] = useState<string[]>([]);
  // The last row's menu opens past the end of the page: bring it into view.
  useEffect(() => {
    if (versionMenu === null) return;
    document.querySelector(".plugin-version-menu")?.scrollIntoView?.({ block: "nearest" });
  }, [versionMenu]);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    setRefreshing(refresh);
    setError(null);
    try {
      const data = await call(`/api/plugins/marketplaces${refresh ? "?refresh=1" : ""}`);
      setStatuses(Array.isArray(data.marketplaces) ? (data.marketplaces as MarketplaceStatus[]) : []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  const key = marketplaces.map((m) => `${m.name}=${m.source}`).join("\n");
  // Refresh pressed before the list was opened: the opening read pulls.
  const refreshOnOpen = useRef(false);
  useEffect(() => {
    if (!open) return;
    const refresh = refreshOnOpen.current;
    refreshOnOpen.current = false;
    void load(refresh);
  }, [open, key, load]);
  const refresh = () => {
    if (open) {
      void load(true);
    } else {
      refreshOnOpen.current = true;
      setOpen(true);
    }
  };

  // Asked for a plugin by name: browse, and bring its row into view once listed.
  useEffect(() => {
    if (wanted) setOpen(true);
  }, [wanted]);
  const listedWanted =
    wanted !== null && (statuses ?? []).some((m) => m.index?.plugins.some((row) => row.name === wanted));
  useEffect(() => {
    if (!wanted || !listedWanted) return;
    document
      .querySelector(`.plugin-market-row[data-plugin="${CSS.escape(wanted)}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [wanted, listedWanted]);

  /** The installed plugin an index row corresponds to, by its install record. */
  const installedFor = (marketplace: string, name: string): PluginStatus | undefined =>
    plugins.find(
      (p) => p.install?.name === name && marketplaceOfRecord(p.install, marketplaces)?.name === marketplace,
    );

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const install = (marketplace: string, name: string, version?: string) =>
    run(`${marketplace}/${name}`, async () => {
      const staged = await post("/api/plugins/install", { marketplace, name, step: "stage", ...(version ? { version } : {}) });
      const preview = staged.preview as InstallPreview;
      const verb = preview.replaces ? "Reinstall" : "Install";
      const ok = await confirm({
        title: `${verb} ${preview.displayName}${preview.version ? ` ${preview.version}` : ""}?`,
        body: consentBody(preview, marketplace),
        confirmLabel: verb,
      });
      if (!ok) {
        await post("/api/plugins/install", { marketplace, name, step: "cancel" });
        return;
      }
      await post("/api/plugins/install", {
        marketplace,
        name,
        step: "confirm",
        ...(version ? { version } : {}),
        ...(preview.replaces ? { replace: true } : {}),
      });
      await onChanged();
    });

  const switchTo = (plugin: PluginStatus, version: string) =>
    run(plugin.id, async () => {
      await switchPluginVersion(plugin.id, version);
      await onChanged();
    });

  const update = (plugin: PluginStatus) =>
    run(plugin.id, async () => {
      await post(`/api/plugins/${encodeURIComponent(plugin.id)}/update`, {});
      await onChanged();
    });

  const remove = (plugin: PluginStatus) =>
    run(plugin.id, async () => {
      // Removed for every folder: whichever installed plugin needs it would wait.
      const installed = plugins.filter((p) => p.installed !== false).map((p) => ({ ...p, enabled: true }));
      const dependents = dependentsOf(plugin.id, installed, appServices);
      const ok = await confirm({
        title: `Remove ${plugin.displayName ?? plugin.id}?`,
        body:
          "Its tab, routes and shortcuts go now, and its folder under ~/.specdriven/plugins is deleted. Its files in the data folder stay." +
          (dependents.length ? `\n\n${dependentsSentence(plugin.displayName ?? plugin.id, dependents)}` : ""),
        confirmLabel: "Remove",
      });
      if (!ok) return;
      await call(`/api/plugins/${encodeURIComponent(plugin.id)}`, { method: "DELETE" });
      await onChanged();
    });

  const addMarketplace = async () => {
    const result = await prompt({
      title: "Add a marketplace",
      hint: "The git url of a repository with a marketplace.json at its root.",
      placeholder: "https://github.com/SpecDriven/plugins",
      confirmLabel: "Add",
    });
    const source = result?.trim();
    if (source) await addSource(source);
  };

  /** Put a git url on the list, under a name no other marketplace has. */
  const addSource = async (source: string, preferred?: string) => {
    let name = preferred ?? marketplaceNameFor(source);
    if (!name) {
      setError(`Cannot make a marketplace name out of ${source}`);
      return;
    }
    if (marketplaces.some((m) => m.source === source)) return;
    const base = name;
    for (let n = 2; marketplaces.some((m) => m.name === name); n++) name = `${base}-${n}`;
    await patchSettings({ plugins: { marketplaces: [...marketplaces, { name, source }] } });
  };

  // specs/app/plugins.feature.md "An empty repository is initialized as a
  // marketplace": the server clones it, writes the index, README and CI and
  // pushes main; only then is it added to the list, and the list opened.
  const initializeMarketplace = async () => {
    const result = await prompt({
      title: "Initialize a marketplace",
      hint: "The git url of a repository you have already created, empty — a private one for your company's plugins, say. The app writes marketplace.json, a README and the CI checks into it, pushes them to main and adds it here.",
      placeholder: "https://github.com/acme/specdriven-plugins",
      confirmLabel: "Initialize",
    });
    const source = result?.trim();
    if (!source) return;
    await run("initialize", async () => {
      const data = await post("/api/plugins/marketplaces/init", { source });
      const made = data.marketplace as MarketplaceRef;
      await addSource(made.source, made.name);
      setOpen(true);
    });
  };

  const removeMarketplace = (name: string) =>
    patchSettings({ plugins: { marketplaces: marketplaces.filter((m) => m.name !== name) } });

  const statusFor = (name: string) => statuses?.find((s) => s.name === name);

  // The tags to filter by are the ones the listed marketplaces use; a tag
  // picked before a Refresh took it away no longer narrows anything.
  const listed = open ? marketplaces.map((m) => statusFor(m.name)) : [];
  const tags = listedTags(listed.map((status) => status?.index));
  const filter = pickedTags.filter((tag) => tags.includes(tag));
  const toggleTag = (tag: string) =>
    setPickedTags((all) => (all.includes(tag) ? all.filter((t) => t !== tag) : [...all, tag]));
  // A tag's colour is its place in that list, so it is the same on every row.
  const tagChip = (tag: string) => (
    <TagChip key={tag} tag={tag} hue={tagHue(tags.indexOf(tag))} picked={filter.includes(tag)} onToggle={toggleTag} />
  );
  /** Listed whatever `experimental` says: installed, or asked for by name. */
  const kept = (marketplace: string, row: MarketplaceIndex["plugins"][number]) =>
    installedFor(marketplace, row.name) !== undefined || row.name === wanted;
  const shown = (marketplace: string, row: MarketplaceIndex["plugins"][number]) =>
    shownByTags(row, filter, kept(marketplace, row));
  // What picking `experimental` would add to the lists as they are narrowed now.
  const experimentalHidden = filter.includes(EXPERIMENTAL_TAG)
    ? 0
    : listed.reduce(
        (count, status) =>
          count +
          (status?.index?.plugins ?? []).filter(
            (row) => isExperimental(row) && !shown(status!.name, row) && shownByTags(row, filter, true),
          ).length,
        0,
      );

  const renderRow = (marketplace: string, row: MarketplaceIndex["plugins"][number]) => {
    const installed = installedFor(marketplace, row.name);
    const id = `${marketplace}/${row.name}`;
    const working = busy === id || (installed !== undefined && busy === installed.id);
    // Released in versions: the chip names the version, and its menu the others.
    const releases = row.releases?.length ? row.releases : undefined;
    const newest = releases ? newestOffered(releases) : undefined;
    const has = installed?.version ?? installed?.install?.version;
    const current = installed ? has : (picked[id] ?? newest?.version);
    const withdrawn = releases && has !== undefined && releaseOf(releases, has)?.yanked !== undefined;
    const behind = newest !== undefined && has !== undefined && compareVersions(newest.version, has) > 0;
    const movable = newest !== undefined && (behind || (withdrawn && compareVersions(newest.version, has!) !== 0));
    const meta = (
      releases
        ? [
            readOnly && row.version ? `v${row.version}` : "",
            row.category ?? "",
            installed
              ? "Installed" +
                (readOnly && has ? ` (v${has})` : "") +
                (withdrawn ? " · withdrawn" : installed.install?.held ? " · held" : "")
              : "",
          ]
        : [
            row.version ? `v${row.version}` : "",
            row.category ?? "",
            installed
              ? "Installed" +
                (installed.install?.version && installed.install.version !== row.version
                  ? ` (v${installed.install.version})`
                  : "")
              : "",
          ]
    ).filter(Boolean);
    const versionChip = releases && (
      <span className="chip-anchor plugin-version-anchor">
        <button
          type="button"
          className="chip plugin-version-chip"
          aria-haspopup="menu"
          aria-expanded={versionMenu === id}
          aria-label={`Version of ${row.name}`}
          title={
            installed
              ? "Switch to another released version — an older one is held there until you update"
              : "Pick the version Install fetches"
          }
          disabled={working}
          onClick={() => setVersionMenu((open) => (open === id ? null : id))}
        >
          {current ? `v${current}` : "No version"}
          <ChevronDown size={12} aria-hidden="true" />
        </button>
        <Menu
          open={versionMenu === id}
          onClose={() => setVersionMenu((open) => (open === id ? null : open))}
          label={`Versions of ${row.name}`}
          className="chip-menu chip-menu-end plugin-version-menu"
          containerSelector=".plugin-version-anchor"
          items={versionItems(releases, current, (version) => {
            if (!installed) setPicked((all) => ({ ...all, [id]: version }));
            else if (has === undefined || compareVersions(version, has) !== 0) void switchTo(installed, version);
          })}
        />
      </span>
    );
    return (
      <div
        className={`plugin-market-row${row.name === wanted && !installed ? " wanted" : ""}`}
        key={row.name}
        data-plugin={row.name}
      >
        <span className="settings-row-label">
          <span className="plugin-row-name">
            {row.name}
            {meta.length > 0 && <span className="plugin-row-meta">{meta.join(" · ")}</span>}
            {row.tags && row.tags.length > 0 && (
              <span className="plugin-row-tags" role="group" aria-label={`Tags of ${row.name}`}>
                {row.tags.map(tagChip)}
              </span>
            )}
          </span>
          {row.description && <span className="settings-row-hint">{row.description}</span>}
          {row.releasesError && (
            <span className="settings-row-hint plugin-row-error" role="alert">
              {row.releasesError}
            </span>
          )}
        </span>
        {readOnly ? null : installed ? (
          <span className="plugin-market-row-actions">
            {versionChip}
            {releases ? (
              movable && (
                <button
                  type="button"
                  className="link"
                  disabled={working}
                  title={
                    behind
                      ? "Fetch the newest version this app can run; a held plugin is let go"
                      : "The installed version was withdrawn: move to the newest one that was not"
                  }
                  onClick={() => void update(installed)}
                >
                  {`${behind ? "Update" : "Move"} to v${newest!.version}`}
                </button>
              )
            ) : (
              <button type="button" className="link" disabled={working} onClick={() => void update(installed)}>
                Update
              </button>
            )}
            <button
              type="button"
              className="link"
              disabled={working}
              title={
                releases
                  ? "Unpack the installed version afresh and replace the installed folder"
                  : "Fetch a fresh copy at the ref the index names and replace the installed folder"
              }
              onClick={() =>
                void install(marketplace, row.name, releases && has && releaseOf(releases, has) ? has : undefined)
              }
            >
              {working ? "Reinstalling…" : "Reinstall"}
            </button>
            <button type="button" className="link" disabled={working} onClick={() => void remove(installed)}>
              Remove
            </button>
          </span>
        ) : (
          <span className="plugin-market-row-actions">
            {versionChip}
            <button
              type="button"
              className="link"
              disabled={working || (releases !== undefined && current === undefined)}
              onClick={() => void install(marketplace, row.name, releases ? current : undefined)}
            >
              {working ? "Installing…" : "Install"}
            </button>
          </span>
        )}
      </div>
    );
  };

  // One block per marketplace: its name, owner and url with Remove, then —
  // once browsed — the plugins its index lists. Adding and refreshing sit
  // above them all.
  return (
    <div className="plugin-marketplaces" data-testid="plugin-marketplaces">
      <div className="settings-row plugin-market-toolbar">
        <span className="settings-row-label">
          {readOnly ? (
            <span className="settings-row-hint">
              The demo installed its marketplace plugins when it started. Installing, updating and removing them is
              off in the hosted demo.
            </span>
          ) : marketplaces.length === 0 ? (
            <span className="settings-row-hint">None yet — add the git url of one to browse its plugins.</span>
          ) : (
            <span className="settings-row-hint">
              {marketplaces.length} configured
              {open ? "" : " — Browse plugins to see what they list."}
            </span>
          )}
          {error && (
            <span className="settings-row-hint plugin-row-error" role="alert">
              {error}
            </span>
          )}
          {open && loading && statuses === null && <span className="settings-row-hint">Reading the marketplaces…</span>}
          {open && wanted && statuses !== null && !loading && !listedWanted && (
            <span className="settings-row-hint plugin-row-error" role="alert">
              No marketplace here lists {wanted}. Add the one that does, or Refresh.
            </span>
          )}
        </span>
        {!readOnly && (
          <span className="plugin-market-row-actions">
            {!open && (
              <button
                type="button"
                className="link"
                disabled={marketplaces.length === 0}
                onClick={() => setOpen(true)}
              >
                Browse plugins
              </button>
            )}
            <button
              type="button"
              className="link"
              title="Pull every marketplace again — one whose copy can no longer be pulled is cloned afresh"
              disabled={loading || marketplaces.length === 0}
              onClick={refresh}
            >
              {loading && refreshing ? "Refreshing…" : "Refresh"}
            </button>
            <button type="button" className="link" disabled={busy !== null} onClick={() => void addMarketplace()}>
              Add marketplace…
            </button>
            <button
              type="button"
              className="link"
              title="Turn a repository you created empty into a marketplace: index, README and CI, pushed to main"
              disabled={busy !== null}
              onClick={() => void initializeMarketplace()}
            >
              {busy === "initialize" ? "Initializing…" : "Initialize marketplace…"}
            </button>
          </span>
        )}
      </div>
      {tags.length > 0 && (
        <div className="plugin-tag-filter" role="group" aria-label="Filter by tag" data-testid="plugin-tag-filter">
          <span className="settings-row-hint">Tags</span>
          {tags.map(tagChip)}
          {filter.length > 0 && (
            <button type="button" className="link" onClick={() => setPickedTags([])}>
              Clear
            </button>
          )}
          {experimentalHidden > 0 && (
            <span className="settings-row-hint plugin-tag-filter-note">
              {experimentalHidden === 1
                ? "1 experimental plugin is not listed"
                : `${experimentalHidden} experimental plugins are not listed`}{" "}
              — pick the experimental tag to see {experimentalHidden === 1 ? "it" : "them"}.
            </span>
          )}
        </div>
      )}
      {marketplaces.map((m) => {
        const status = open ? statusFor(m.name) : undefined;
        const index = status?.index;
        const rows = index ? index.plugins.filter((row) => shown(m.name, row)) : [];
        return (
          <div className="plugin-market" key={m.name} data-marketplace={m.name}>
            <div className="plugin-market-head">
              <span className="settings-row-label">
                <span className="plugin-market-title">
                  {index?.name ?? m.name}
                  {index?.owner && (
                    <span className="plugin-row-meta">
                      by{" "}
                      {index.owner.url ? (
                        <a href={index.owner.url} target="_blank" rel="noreferrer">
                          {index.owner.name}
                        </a>
                      ) : (
                        index.owner.name
                      )}
                    </span>
                  )}
                </span>
                <code className="plugin-market-source" title={m.source}>
                  {m.source}
                </code>
              </span>
              {!readOnly && (
                <span className="plugin-market-row-actions">
                  {/* The SpecDriven marketplace stays (specs/app/plugins.feature.md
                      "The SpecDriven marketplace cannot be removed"). */}
                  {isDefaultMarketplace(m) ? (
                    <span className="settings-row-hint" title="The SpecDriven marketplace is always on the list">
                      Default
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="link"
                      aria-label={`Remove marketplace ${m.name}`}
                      onClick={() => void removeMarketplace(m.name)}
                    >
                      Remove
                    </button>
                  )}
                </span>
              )}
            </div>
            {status?.error && (
              <span className="settings-row-hint plugin-row-error" role="alert">
                {status.error}
              </span>
            )}
            {index && index.plugins.length === 0 && (
              <span className="settings-row-hint">This marketplace lists no plugins yet.</span>
            )}
            {index && index.plugins.length > 0 && rows.length === 0 && (
              <span className="settings-row-hint">
                {filter.length > 0
                  ? `None of its plugins is tagged ${filter.join(" and ")}.`
                  : "Its plugins are experimental, and not listed until that tag is picked."}
              </span>
            )}
            {rows.length > 0 && <div className="plugin-market-list">{rows.map((row) => renderRow(m.name, row))}</div>}
          </div>
        );
      })}
    </div>
  );
}
