// The files the agent pane's "@" lists (specs/agents/agent-pane.feature.md
// "@ picks a file for the context"): the folder the session works in, then
// the open folder when that is another one — found by name the way the
// Files tab finds them (src/server/codeSearch.ts). Node APIs only: this
// module also runs under Electron (src/server/run.ts).

import { join, relative, resolve, sep } from "node:path";
import { findFiles, topFiles, type FileHit } from "./codeSearch";
import { insideFolder } from "./agent";

/** One file the popup offers. */
export interface AgentFileHit {
  /** What the message's refs carry: relative to the open folder when the
      file is in it, else its absolute path (src/server/agent.ts checkRefs). */
  ref: string;
  /** How the message's words name it: relative to the session's folder
      when the file is in it, else relative to the folder it was found in —
      short, as the line naming the message's files gives the agent the
      file's full path (src/server/agent.ts withRefs). */
  mention: string;
  /** Relative to the folder it was found in, as the list shows it. */
  path: string;
  name: string;
  /** The matched characters, as indexes into `path`. */
  indexes: number[];
  /** Found in the open folder, which is not the session's. */
  open?: true;
}

/** At most this many files from the session's folder, and from the open one. */
export const FOLDER_LIMIT = 20;
export const OPEN_LIMIT = 10;

const posix = (p: string) => p.split(sep).join("/");

/** The app's own store in a specifications folder (its Automerge documents,
    most of the folder's files): never something to hand an agent. */
const APP_STORE = ".specdriven/";

/** Room for the files left out, so a list cut at its limit stays full. */
const SLACK = 40;

/** `file` relative to `folder` when inside it, else in full. */
function named(folder: string, file: string): string {
  return insideFolder(folder, file) ? posix(relative(resolve(folder), file)) : file;
}

/**
 * The files whose name or path holds `query`, best first: the session
 * folder's, then the open folder's when it is another one, a file found in
 * both listed once. With nothing typed, the files nearest the top.
 */
export async function agentFiles(folder: string, open: string, query: string): Promise<AgentFileHit[]> {
  const find = async (root: string, limit: number) => {
    const { results } = await (query.trim() ? findFiles(root, query, limit + SLACK) : topFiles(root, limit + SLACK));
    return results.filter((hit) => !hit.path.startsWith(APP_STORE)).slice(0, limit);
  };
  const roots: { root: string; limit: number; open: boolean }[] = [{ root: resolve(folder), limit: FOLDER_LIMIT, open: false }];
  if (resolve(open) !== resolve(folder)) roots.push({ root: resolve(open), limit: OPEN_LIMIT, open: true });
  const found = await Promise.all(roots.map(async (r) => ({ ...r, hits: await find(r.root, r.limit) })));
  const seen = new Set<string>();
  const out: AgentFileHit[] = [];
  for (const { root, open: other, hits } of found) {
    for (const hit of hits as FileHit[]) {
      const file = join(root, hit.path);
      if (seen.has(file)) continue;
      seen.add(file);
      out.push({
        ref: named(open, file),
        mention: insideFolder(folder, file) ? named(folder, file) : hit.path,
        path: hit.path,
        name: hit.name,
        indexes: hit.indexes,
        ...(other ? { open: true as const } : {}),
      });
    }
  }
  return out;
}
