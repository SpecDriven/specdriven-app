// Spike: a file tree kept in a Durable Object's SQLite database, shaped the
// way the app's data repo is on disk. One synchronous core (`SqlFiles`) and,
// over it, the face just-git wants (`gitFileSystem`). Written against the two
// calls it needs, like cloudflare/sync-server/src/storage.ts, so bun:sqlite
// can stand in for it in tests.

import type { FileStat, FileSystem } from "just-git";

/** The part of a Durable Object's `ctx.storage` the file store uses. */
export interface SqlStore {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
  transactionSync<T>(work: () => T): T;
}

/** The most one row holds; a larger file is cut into rows of this size. */
export const ROW_BYTES = 1024 * 1024;

const FILE = 0;
const DIR = 1;

export class FsError extends Error {
  constructor(
    readonly code: "ENOENT" | "EISDIR" | "ENOTDIR" | "EEXIST" | "ENOTEMPTY",
    readonly path: string,
  ) {
    super(`${code}: ${path}`);
  }
}

/** An absolute path with `.`, `..` and doubled slashes resolved. */
export function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

function parentOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at <= 0 ? "/" : path.slice(0, at);
}

function bytesOf(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value === null || value === undefined) return new Uint8Array(0);
  throw new Error("A stored file is not binary");
}

interface Row {
  kind: number;
  mode: number;
  size: number;
  mtime: number;
}

export class SqlFiles {
  readonly #sql: SqlStore;
  /**
   * The clock a Worker sees stands still between I/O, so two writes in one
   * turn would carry the same time, and git's index takes an unchanged time
   * for an unchanged file. Each write is stamped later than the last.
   */
  #lastMtime = 0;

  constructor(sql: SqlStore) {
    this.#sql = sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, parent TEXT NOT NULL, kind INTEGER NOT NULL, mode INTEGER NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, data BLOB)",
    );
    sql.exec("CREATE INDEX IF NOT EXISTS files_parent ON files (parent)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS file_chunks (path TEXT NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (path, seq))",
    );
    sql.exec(
      "INSERT OR IGNORE INTO files (path, parent, kind, mode, size, mtime, data) VALUES ('/', '', 1, 16877, 0, 0, NULL)",
    );
    const last = sql.exec("SELECT max(mtime) AS at FROM files").toArray()[0]?.at;
    this.#lastMtime = typeof last === "number" ? last : 0;
  }

  #stamp(): number {
    this.#lastMtime = Math.max(Date.now(), this.#lastMtime + 1);
    return this.#lastMtime;
  }

  #row(path: string): Row | null {
    const row = this.#sql.exec("SELECT kind, mode, size, mtime FROM files WHERE path = ?", path).toArray()[0];
    return row ? (row as unknown as Row) : null;
  }

  exists(path: string): boolean {
    return this.#row(normalize(path)) !== null;
  }

  stat(path: string): FileStat {
    const at = normalize(path);
    const row = this.#row(at);
    if (!row) throw new FsError("ENOENT", at);
    return {
      isFile: row.kind === FILE,
      isDirectory: row.kind === DIR,
      isSymbolicLink: false,
      mode: row.mode,
      size: row.size,
      mtime: new Date(row.mtime),
    };
  }

  read(path: string): Uint8Array {
    const at = normalize(path);
    const row = this.#sql.exec("SELECT kind, size, data FROM files WHERE path = ?", at).toArray()[0];
    if (!row) throw new FsError("ENOENT", at);
    if (row.kind !== FILE) throw new FsError("EISDIR", at);
    if (row.data !== null) return bytesOf(row.data);
    const whole = new Uint8Array(Number(row.size));
    let offset = 0;
    for (const chunk of this.#sql.exec("SELECT data FROM file_chunks WHERE path = ? ORDER BY seq", at).toArray()) {
      const part = bytesOf(chunk.data);
      whole.set(part, offset);
      offset += part.byteLength;
    }
    return whole;
  }

  write(path: string, content: Uint8Array): void {
    const at = normalize(path);
    const parent = this.#row(parentOf(at));
    if (!parent) throw new FsError("ENOENT", parentOf(at));
    if (parent.kind !== DIR) throw new FsError("ENOTDIR", parentOf(at));
    const had = this.#row(at);
    if (had && had.kind === DIR) throw new FsError("EISDIR", at);
    const mode = had?.mode ?? 0o100644;
    this.#sql.transactionSync(() => {
      this.#sql.exec("DELETE FROM file_chunks WHERE path = ?", at);
      const inline = content.byteLength <= ROW_BYTES ? content : null;
      this.#sql.exec(
        "INSERT INTO files (path, parent, kind, mode, size, mtime, data) VALUES (?, ?, 0, ?, ?, ?, ?) ON CONFLICT (path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, data = excluded.data",
        at,
        parentOf(at),
        mode,
        content.byteLength,
        this.#stamp(),
        inline,
      );
      if (inline) return;
      for (let seq = 0; seq * ROW_BYTES < content.byteLength; seq++) {
        this.#sql.exec(
          "INSERT INTO file_chunks (path, seq, data) VALUES (?, ?, ?)",
          at,
          seq,
          content.subarray(seq * ROW_BYTES, (seq + 1) * ROW_BYTES),
        );
      }
    });
  }

  mkdir(path: string, recursive: boolean): void {
    const at = normalize(path);
    const had = this.#row(at);
    if (had) {
      if (had.kind === DIR && recursive) return;
      throw new FsError("EEXIST", at);
    }
    const parent = this.#row(parentOf(at));
    if (!parent) {
      if (!recursive) throw new FsError("ENOENT", parentOf(at));
      this.mkdir(parentOf(at), true);
    } else if (parent.kind !== DIR) {
      throw new FsError("ENOTDIR", parentOf(at));
    }
    this.#sql.exec(
      "INSERT INTO files (path, parent, kind, mode, size, mtime, data) VALUES (?, ?, 1, 16877, 0, ?, NULL)",
      at,
      parentOf(at),
      this.#stamp(),
    );
  }

  list(path: string): string[] {
    const at = normalize(path);
    const row = this.#row(at);
    if (!row) throw new FsError("ENOENT", at);
    if (row.kind !== DIR) throw new FsError("ENOTDIR", at);
    const skip = at === "/" ? 1 : at.length + 1;
    return this.#sql
      .exec("SELECT path FROM files WHERE parent = ? ORDER BY path", at)
      .toArray()
      .map((entry) => String(entry.path).slice(skip));
  }

  remove(path: string, options: { recursive: boolean; force: boolean }): void {
    const at = normalize(path);
    const row = this.#row(at);
    if (!row) {
      if (options.force) return;
      throw new FsError("ENOENT", at);
    }
    if (row.kind === DIR && !options.recursive && this.list(at).length > 0) throw new FsError("ENOTEMPTY", at);
    this.#sql.transactionSync(() => {
      for (const table of ["files", "file_chunks"]) {
        this.#sql.exec(`DELETE FROM ${table} WHERE path = ? OR (path >= ? AND path < ?)`, at, `${at}/`, `${at}0`);
      }
    });
  }

  /** Move a file or a whole directory: one transaction, so a reader sees the old tree or the new. */
  move(from: string, to: string): void {
    const src = normalize(from);
    const dest = normalize(to);
    if (!this.#row(src)) throw new FsError("ENOENT", src);
    if (!this.#row(parentOf(dest))) throw new FsError("ENOENT", parentOf(dest));
    const cut = src.length + 1;
    this.#sql.transactionSync(() => {
      this.remove(dest, { recursive: true, force: true });
      this.#sql.exec(
        "UPDATE files SET path = ? || substr(path, ?), parent = ? || substr(parent, ?) WHERE path >= ? AND path < ?",
        dest,
        cut,
        dest,
        cut,
        `${src}/`,
        `${src}0`,
      );
      this.#sql.exec("UPDATE files SET path = ?, parent = ?, mtime = ? WHERE path = ?", dest, parentOf(dest), this.#stamp(), src);
      this.#sql.exec(
        "UPDATE file_chunks SET path = ? || substr(path, ?) WHERE path = ? OR (path >= ? AND path < ?)",
        dest,
        cut,
        src,
        `${src}/`,
        `${src}0`,
      );
    });
  }

  chmod(path: string, mode: number): void {
    const at = normalize(path);
    const row = this.#row(at);
    if (!row) throw new FsError("ENOENT", at);
    // Permission bits only; what kind of entry it is stays.
    this.#sql.exec("UPDATE files SET mode = ? WHERE path = ?", (row.mode & ~0o7777) | (mode & 0o7777), at);
  }

  /** How much the store holds, for the spike's report. */
  totals(prefix = "/"): { files: number; directories: number; bytes: number } {
    const at = normalize(prefix);
    const lower = at === "/" ? "/" : `${at}/`;
    const upper = at === "/" ? "0" : `${at}0`;
    const row = this.#sql
      .exec(
        "SELECT sum(kind = 0) AS files, sum(kind = 1) AS directories, sum(size) AS bytes FROM files WHERE path >= ? AND path < ?",
        lower,
        upper,
      )
      .toArray()[0];
    return { files: Number(row?.files ?? 0), directories: Number(row?.directories ?? 0), bytes: Number(row?.bytes ?? 0) };
  }
}

/** The store as just-git reads and writes it. No links: a link is checked out as a plain file. */
export function gitFileSystem(files: SqlFiles): FileSystem {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  return {
    readFile: async (path) => decoder.decode(files.read(path)),
    readFileBuffer: async (path) => files.read(path),
    async writeFile(path, content) {
      // just-git expects a write under a directory it just made to work; so does nodeFs.ts.
      files.mkdir(parentOf(normalize(path)), true);
      files.write(path, typeof content === "string" ? encoder.encode(content) : content);
    },
    exists: async (path) => files.exists(path),
    stat: async (path) => files.stat(path),
    mkdir: async (path, options) => files.mkdir(path, options?.recursive ?? false),
    readdir: async (path) => files.list(path),
    rm: async (path, options) => files.remove(path, { recursive: options?.recursive ?? false, force: options?.force ?? false }),
    chmod: async (path, mode) => files.chmod(path, mode),
    mv: async (src, dest) => files.move(src, dest),
  };
}
