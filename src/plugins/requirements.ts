// What a plugin provides and requires (specs/app/plugins.feature.md "A
// plugin says which services it needs", docs/ADR/0001-shared-services-for
// -plugins.md): a shared service is a kernel service with a contract and a
// major version. A plugin's manifest names the services it provides and the
// ones it requires; the loader mounts a plugin only once what it requires
// is there, and says what it waits for until then. Pure — the loaders, the
// marketplace and the Plugins page all read it.

/** A service key to the contract's version: `{ "ai": "1" }`. */
export type ServiceMap = Record<string, string>;

/** A service key as the kernel names it: `ai`, `importReaders`. */
export const SERVICE_KEY_PATTERN = /^[a-z][A-Za-z0-9]{0,39}$/;

const VERSION_PATTERN = /^\d{1,4}(\.\d{1,4}){0,2}$/;

/**
 * A manifest's `provides` or `requires` as a service map; undefined when it
 * names none. Throws, with the sentence Settings → Plugins shows, for one
 * that is no map of service to version.
 */
export function readServiceMap(raw: unknown, field: "provides" | "requires"): ServiceMap | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(`"${field}" must map a service to its version`);
  const out: ServiceMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const version = typeof value === "number" ? String(value) : value;
    if (!SERVICE_KEY_PATTERN.test(key) || typeof version !== "string" || !VERSION_PATTERN.test(version)) {
      throw new Error(`"${field}" must map a service to its version: ${JSON.stringify({ [key]: value })}`);
    }
    out[key] = version;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** A version's major: the contract a consumer was written against. */
export const majorOf = (version: string): number => Number.parseInt(version, 10);

/** A plugin as far as its services go: one row of the profile, or of a marketplace. */
export interface ServiceParty {
  id: string;
  displayName?: string;
  provides?: ServiceMap;
  requires?: ServiceMap;
  /** Some source has it on this device. */
  installed?: boolean;
  /** On in the folder asked about. */
  enabled?: boolean;
  /** Mounted, applied, and its services there. */
  active?: boolean;
}

/** Why a plugin's requirement is not met: it waits (and may yet mount), or it never can as things are. */
export type Unmet = { waiting: string } | { refused: string };

const nameOf = (p: ServiceParty) => p.displayName || p.id;

/**
 * Whether what a plugin requires is there, by the services the app provides
 * itself and the other plugins. The first requirement not met is the one
 * said: one sentence, naming what would meet it.
 */
export function unmet(requires: ServiceMap | undefined, app: ServiceMap, others: readonly ServiceParty[]): Unmet | null {
  for (const [service, want] of Object.entries(requires ?? {})) {
    const fromApp = app[service];
    if (fromApp !== undefined) {
      if (majorOf(fromApp) === majorOf(want)) continue;
      return {
        refused:
          majorOf(want) > majorOf(fromApp)
            ? `Needs the ${service} service ${want}; this app provides ${fromApp} — update the app`
            : `Needs the ${service} service ${want}; this app provides ${fromApp} — update the plugin`,
      };
    }
    const providers = others.filter((p) => p.provides?.[service] !== undefined);
    const fitting = providers.filter((p) => majorOf(p.provides![service]!) === majorOf(want));
    if (fitting.some((p) => p.active)) continue;
    const on = fitting.find((p) => p.enabled && p.installed !== false);
    if (on) return { waiting: `Waiting for the ${service} service — ${nameOf(on)} is on but has not started` };
    const off = fitting.find((p) => p.installed !== false);
    if (off) return { waiting: `Waiting for the ${service} service — switch on ${nameOf(off)}` };
    const other = providers[0];
    if (other) {
      return {
        refused: `Needs the ${service} service ${want}; ${nameOf(other)} provides ${other.provides![service]}`,
      };
    }
    return { waiting: `Waiting for the ${service} service — install a plugin that provides it` };
  }
  return null;
}

/**
 * The plugins to switch on with one: the installed providers, off in this
 * folder, of what it requires and nothing on provides — and theirs in turn.
 * Providers first, the way they must mount.
 */
export function providersToEnable(id: string, parties: readonly ServiceParty[], app: ServiceMap): string[] {
  const out: string[] = [];
  const visit = (party: ServiceParty | undefined, seen: Set<string>) => {
    if (!party || seen.has(party.id)) return;
    seen.add(party.id);
    for (const [service, want] of Object.entries(party.requires ?? {})) {
      if (app[service] !== undefined) continue;
      const fits = (p: ServiceParty) =>
        p.id !== party.id && p.provides?.[service] !== undefined && majorOf(p.provides[service]!) === majorOf(want);
      if (parties.some((p) => fits(p) && (p.enabled || out.includes(p.id)))) continue;
      const provider = parties.find((p) => fits(p) && p.installed !== false);
      if (!provider) continue;
      visit(provider, seen);
      if (!out.includes(provider.id)) out.push(provider.id);
    }
  };
  visit(parties.find((p) => p.id === id), new Set());
  return out.filter((x) => x !== id);
}

/**
 * The plugins on in this folder that would wait if one were switched off:
 * each requires a service that it provides and no other plugin that is on
 * does.
 */
export function dependentsOf(id: string, parties: readonly ServiceParty[], app: ServiceMap): ServiceParty[] {
  const provider = parties.find((p) => p.id === id);
  const provided = Object.keys(provider?.provides ?? {}).filter((service) => app[service] === undefined);
  if (provided.length === 0) return [];
  return parties.filter((p) => {
    if (p.id === id || !p.enabled) return false;
    return Object.entries(p.requires ?? {}).some(([service, want]) => {
      if (!provided.includes(service)) return false;
      return !parties.some(
        (other) =>
          other.id !== id &&
          other.id !== p.id &&
          other.enabled &&
          other.provides?.[service] !== undefined &&
          majorOf(other.provides[service]!) === majorOf(want),
      );
    });
  });
}

/** Ids in an order that mounts a provider before what requires it; otherwise as given. */
export function mountOrder(ids: readonly string[], manifestOf: (id: string) => Pick<ServiceParty, "provides" | "requires"> | undefined): string[] {
  const out: string[] = [];
  const visiting = new Set<string>();
  const visit = (id: string) => {
    if (out.includes(id) || visiting.has(id)) return;
    visiting.add(id);
    for (const service of Object.keys(manifestOf(id)?.requires ?? {})) {
      for (const other of ids) {
        if (other !== id && manifestOf(other)?.provides?.[service] !== undefined) visit(other);
      }
    }
    visiting.delete(id);
    out.push(id);
  };
  for (const id of ids) visit(id);
  return out;
}

/** What is said before a provider is switched off or removed while others need it. */
export function dependentsSentence(provider: string, dependents: readonly ServiceParty[]): string {
  const names = dependents.map(nameOf);
  const listed = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return `${listed} ${names.length > 1 ? "need" : "needs"} ${provider} and will wait until it is back.`;
}
