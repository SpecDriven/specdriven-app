// What the drift passes need not look at again
// (specs/datastore/automerge-store.feature.md "A sync tick loads only the
// documents that changed").
//
// A drift pass (driftSync.ts importDrift, pages.ts importPageDrift) asks of
// every markdown file whether it still is its document's projection. Asking
// means loading the document — merging every chunk of its history — and a
// folder's histories only grow: a tick over seventy features spent more than
// a second on it, every minute and at every open, to find nothing to do.
//
// The answer cannot change while neither side does. The markdown is its text;
// the document is its chunk files, each named after the hash of its bytes, so
// the sorted names say what the document holds without loading it. A pass
// that found the two in agreement, and wrote nothing, records a fingerprint
// of both here; the next pass skips the file while the fingerprint holds.
// Only that outcome is recorded — a file that was imported, absorbed,
// repaired or healed is looked at in full once more, and recorded then.
//
// The fingerprints are kept per data folder, in memory and in a file under
// the app's home (`cache/drift/<hash of the folder's path>.json`), so the
// first tick after the app starts skips too. The file is a cache and nothing
// more: one that is missing, unreadable or from another app version reads as
// empty, and a write that fails is tried again at the next pass. The app
// version is part of every fingerprint as well — what counts as a projection
// may differ between two builds.
//
//   SPECDRIVEN_DRIFT_CACHE=0   every pass looks at every file, as before

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { version } from "../../../package.json";
import { STATE_DIR } from "../settingsModel";

interface Folder {
  /** File name → the fingerprint a pass last found it settled at. */
  prints: Map<string, string>;
  /** Something changed since the file was written. */
  dirty: boolean;
}

const folders = new Map<string, Promise<Folder>>();

/** Per folder: documents the passes looked at in full, and files they skipped, since the last take. */
const counts = new Map<string, { loaded: number; skipped: number }>();

function countsOf(dataDir: string): { loaded: number; skipped: number } {
  const key = resolve(dataDir);
  let held = counts.get(key);
  if (!held) {
    held = { loaded: 0, skipped: 0 };
    counts.set(key, held);
  }
  return held;
}

function enabled(): boolean {
  const v = (process.env.SPECDRIVEN_DRIFT_CACHE || "").trim().toLowerCase();
  return v !== "0" && v !== "false" && v !== "off";
}

function sha(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

/** Where a folder's fingerprints are kept between runs of the app. */
export function driftCacheFile(dataDir: string): string {
  const home = process.env.SPECDRIVEN_HOME || join(homedir(), STATE_DIR);
  return join(home, "cache", "drift", `${sha(resolve(dataDir)).slice(0, 16)}.json`);
}

async function read(dataDir: string): Promise<Folder> {
  const folder: Folder = { prints: new Map(), dirty: false };
  if (!enabled()) return folder;
  try {
    const saved = JSON.parse(await readFile(driftCacheFile(dataDir), "utf8")) as {
      version?: unknown;
      dir?: unknown;
      prints?: unknown;
    };
    // Another build's file, or — were two paths ever to share a name — another folder's.
    if (saved.version !== version || saved.dir !== resolve(dataDir)) return folder;
    if (saved.prints && typeof saved.prints === "object") {
      for (const [fileName, print] of Object.entries(saved.prints)) {
        if (typeof print === "string") folder.prints.set(fileName, print);
      }
    }
  } catch {
    // no file yet, or not one this app wrote
  }
  return folder;
}

function folderOf(dataDir: string): Promise<Folder> {
  const key = resolve(dataDir);
  let folder = folders.get(key);
  if (!folder) {
    folder = read(dataDir);
    folders.set(key, folder);
  }
  return folder;
}

/**
 * The fingerprint of a markdown file beside its document: `form` names the
 * kind of pair (a feature, a page, an archived page), `text` is the file's
 * content and `chunks` the document's chunk file names.
 */
export function driftPrint(form: string, text: string, chunks: readonly string[]): string {
  return sha([version, form, sha(text), ...chunks].join("\n"));
}

/**
 * True when a pass found this file settled at this fingerprint and nothing
 * changed since: the caller skips it. False sends the caller to look in
 * full — and to `settle` the file when it finds nothing to do. A document
 * with no chunk is never settled: it has yet to be made.
 */
export async function settled(
  dataDir: string,
  fileName: string,
  print: string,
  chunks: readonly string[],
): Promise<boolean> {
  const folder = await folderOf(dataDir);
  if (enabled() && chunks.length > 0 && folder.prints.get(fileName) === print) {
    countsOf(dataDir).skipped++;
    return true;
  }
  countsOf(dataDir).loaded++;
  // Whatever the pass does next, the old answer is gone until it settles anew.
  if (folder.prints.delete(fileName)) folder.dirty = true;
  return false;
}

/** Record that a pass looked at the file in full and found nothing to do. */
export async function settle(dataDir: string, fileName: string, print: string): Promise<void> {
  if (!enabled()) return;
  const folder = await folderOf(dataDir);
  if (folder.prints.get(fileName) === print) return;
  folder.prints.set(fileName, print);
  folder.dirty = true;
}

/**
 * Write the folder's fingerprints when a pass changed them. Never throws: a
 * cache that cannot be written costs the next start one full pass.
 */
export async function saveDriftCache(dataDir: string): Promise<void> {
  if (!enabled()) return;
  const folder = await folderOf(dataDir);
  if (!folder.dirty) return;
  const file = driftCacheFile(dataDir);
  try {
    await mkdir(dirname(file), { recursive: true });
    const body = JSON.stringify({ version, dir: resolve(dataDir), prints: Object.fromEntries(folder.prints) });
    // Whole or not at all: a reader never meets half a file.
    const partial = `${file}.${process.pid}.tmp`;
    await writeFile(partial, body);
    await rename(partial, file);
    folder.dirty = false;
  } catch {
    // tried again when the next pass ends
  }
}

/**
 * How many documents the passes over this folder looked at in full and how
 * many files they skipped since this was last asked — a sync tick's own
 * count, for its log line (reload.ts).
 */
export function takeDriftCounts(dataDir: string): { loaded: number; skipped: number } {
  const held = countsOf(dataDir);
  const taken = { ...held };
  held.loaded = 0;
  held.skipped = 0;
  return taken;
}

/** Forget what is held in memory, as a restart of the app does — for tests. */
export function forgetDriftCaches(): void {
  folders.clear();
  counts.clear();
}
