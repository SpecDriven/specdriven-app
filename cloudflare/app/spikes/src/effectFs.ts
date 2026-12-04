// Spike B: the same SQLite file store as Effect's `FileSystem` service, so
// the app's storage core (src/server/persistence) runs on it as written. A
// failure keeps an errno-style `code` in its cause, which is what
// persistence/errors.ts reads off Node's own errors.

import { ByteSize, Effect, Layer, Option } from "effect";
import * as FileSystem from "effect/FileSystem";
import { systemError, type PlatformError, type SystemErrorTag } from "effect/PlatformError";
import { FsError, type SqlFiles } from "./sqlFs";

const TAGS: Record<FsError["code"], SystemErrorTag> = {
  ENOENT: "NotFound",
  EISDIR: "BadResource",
  ENOTDIR: "BadResource",
  EEXIST: "AlreadyExists",
  ENOTEMPTY: "BadResource",
};

function attempt<A>(method: string, path: string, work: () => A): Effect.Effect<A, PlatformError> {
  return Effect.try({
    try: work,
    catch: (cause) =>
      systemError({
        _tag: cause instanceof FsError ? TAGS[cause.code] : "Unknown",
        module: "FileSystem",
        method,
        pathOrDescriptor: path,
        cause,
      }),
  });
}

function info(files: SqlFiles, path: string): FileSystem.File.Info {
  const stat = files.stat(path);
  return {
    type: stat.isDirectory ? "Directory" : "File",
    mtime: Option.some(stat.mtime),
    atime: Option.none(),
    birthtime: Option.none(),
    dev: 0n,
    ino: Option.none(),
    mode: stat.mode,
    nlink: Option.none(),
    uid: Option.none(),
    gid: Option.none(),
    rdev: Option.none(),
    size: ByteSize.bytes(stat.size),
    blksize: Option.none(),
    blocks: Option.none(),
  };
}

/** The file system the storage core is given in a Durable Object. */
export function sqlFileSystem(files: SqlFiles): FileSystem.FileSystem {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return FileSystem.makeNoop({
    exists: (path) => Effect.sync(() => files.exists(path)),
    readFile: (path) => attempt("readFile", path, () => files.read(path)),
    readFileString: (path) => attempt("readFileString", path, () => decoder.decode(files.read(path))),
    writeFile: (path, data) => attempt("writeFile", path, () => files.write(path, data)),
    writeFileString: (path, data) => attempt("writeFileString", path, () => files.write(path, encoder.encode(data))),
    makeDirectory: (path, options) => attempt("makeDirectory", path, () => files.mkdir(path, options?.recursive ?? false)),
    readDirectory: (path) => attempt("readDirectory", path, () => files.list(path)),
    readDirectoryEntries: (path) =>
      attempt("readDirectoryEntries", path, () =>
        files.list(path).map((name) => ({
          name,
          type: files.stat(`${path}/${name}`).isDirectory ? ("Directory" as const) : ("File" as const),
        })),
      ),
    remove: (path, options) =>
      attempt("remove", path, () => files.remove(path, { recursive: options?.recursive ?? false, force: options?.force ?? false })),
    rename: (from, to) => attempt("rename", from, () => files.move(from, to)),
    chmod: (path, mode) => attempt("chmod", path, () => files.chmod(path, mode)),
    stat: (path) => attempt("stat", path, () => info(files, path)),
    lstat: (path) => attempt("lstat", path, () => info(files, path)),
  });
}

export const sqlFileSystemLayer = (files: SqlFiles): Layer.Layer<FileSystem.FileSystem> =>
  Layer.succeed(FileSystem.FileSystem, sqlFileSystem(files));
