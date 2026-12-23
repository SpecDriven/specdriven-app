// A settings write as the changes its writer made. A writer reads the
// settings, changes some of them — often over several slow steps: a folder
// is cloned, a plugin installed — and writes them back; written whole, they
// would undo whatever another writer stored in between (a plugin's own
// settings, another window's folder list). `mergeChanges` puts only what
// the writer changed onto the settings as they are now.

type Json = unknown;

const isRecord = (value: Json): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Two settings values hold the same thing; key order does not count. */
export function sameSetting(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => sameSetting(item, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  if (keys.length !== Object.keys(b).filter((key) => b[key] !== undefined).length) return false;
  return keys.every((key) => sameSetting(a[key], b[key]));
}

/**
 * `now` with the changes from `before` to `after`: a key the writer set or
 * removed is set or removed, a key it left alone stays as `now` has it. An
 * object is gone into key by key, so two writers of one section (the
 * plugins' lists per folder, the plugins' own settings per plugin) keep
 * each other's keys; a list is one value, and the later writer's stands.
 * Nothing given is changed.
 */
export function mergeChanges<T extends object>(now: T, before: T, after: T): T {
  const out = { ...now } as Record<string, Json>;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const was = (before as Record<string, Json>)[key];
    const is = (after as Record<string, Json>)[key];
    if (sameSetting(was, is)) continue;
    if (is === undefined) delete out[key];
    else if (isRecord(was) && isRecord(is) && isRecord(out[key])) out[key] = mergeChanges(out[key] as Record<string, Json>, was, is);
    else out[key] = is;
  }
  return out as T;
}
