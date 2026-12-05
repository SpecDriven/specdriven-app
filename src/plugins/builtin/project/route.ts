// The Project tab's urls (specs/app/project-plugin.feature.md "A file opens
// in the code editor"):
//
//   /project             the home view (the code repository's README.md when it has one)
//   /project/<path>      one file, its path relative to the code repository
//
// The views are the Files tab's (src/frontend/files/route.ts) — home, or one
// file — under a prefix of their own, since `/` is the specifications
// folder's home here.

import { prefixedFilesPath, parsePrefixedFilesRoute, type FilesView } from "../../../frontend/files/route";

export const PROJECT_PREFIX = "project";

/** The view a url names, or null when the url is not the tab's. */
export function parseProjectRoute(pathname: string): FilesView | null {
  return parsePrefixedFilesRoute(PROJECT_PREFIX, pathname);
}

/** The url of a view — the inverse of parseProjectRoute. */
export function projectPath(view: FilesView): string {
  return prefixedFilesPath(PROJECT_PREFIX, view);
}
