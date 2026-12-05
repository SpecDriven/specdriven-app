// Where the files stores and the pane ask for a repository's files. Two
// sets of routes serve the same answers (src/server/filesRoutes.ts): the
// core's, for a code repository opened in place of a specifications folder,
// and the Project plugin's, for a specifications folder's own code
// repository. One of the two tabs is mounted at a time — the client loader
// leaves the built-in plugins out while a code repository is open — so the
// app's one store reads from whichever tab mounted last.

/** The core's routes: the open code repository. */
export const FILES_API = "/api/files";

let base = FILES_API;

/** The url of one of the files routes: `/dir?path=…`, `/file?path=…`, `/search?…`. */
export function filesApi(path: string): string {
  return `${base}${path}`;
}

/** Point the stores at a set of files routes; the mounting tab's call. */
export function setFilesApi(next: string): void {
  base = next;
}
