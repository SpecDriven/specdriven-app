// Git engine facade (git-operations.md). Callers keep one
// function surface; behind it, the Git engine setting picks which engine
// carries the operation out and who supplies the GitHub credentials. Two
// engines run the system `git` binary — the GitHub CLI engine adds gh's
// credential helper and `gh repo clone` on top — and the third is git
// implemented in JavaScript, bundled with the app and always available.

import type { Attributes } from "@opentelemetry/api";
import { rm } from "node:fs/promises";
import { getAuth } from "../auth";
import { isHostedMode } from "../hostedMode";
import { elapsedMs, getLogger, withSpan } from "../telemetry";
import type { GitBackend, PathMove, PullOptions, PullResult, SyncResult, WriteAccess } from "./backend";
import { cliBackend, cliGitAvailable, remoteStop } from "./cli";
import { ghAvailable, ghBackend, resetGhCache } from "./gh";
import { jsBackend } from "./js";
import { currentGitAccess, registerEngineLookup } from "./access";
import { REFUSED_PUSH_HINT, rememberSigned, signatureRefusal } from "./signing";

export type { PathMove, PullOptions, PullResult, SyncResult, WriteAccess } from "./backend";
export { cliGitAvailable } from "./cli";
export { ghAccount, ghAccountInUse, ghAvailable, ghHosts, ghSignedIn } from "./gh";
export type { GhAccount } from "./gh";
export { jsGitAvailable } from "./js";
export { currentGitAccess, effectiveGitAccess, normalizeGitAccess, setAppSignIn, usesAppSignIn } from "./access";
export type { GitAccess, NonGhAccess } from "./access";
export { isRepoRoot } from "./repoRoot";
export {
  normalizeSignedCommitRepos,
  parseRepoScope,
  onSignedRepoLearned,
  setSignedCommitRepos,
  signingReason,
  signsCommitsIn,
} from "./signing";
export type { SigningReason } from "./signing";
export {
  checkSigningPassphrase,
  clearSigningPassphrase,
  passphraseRefusal,
  saveSigningPassphrase,
  signingPassphrase,
} from "./signingKey";

export type GitEngine = "cli" | "gh" | "js";

/** The engine a stored or posted value names; null for anything else. */
export function normalizeGitEngine(value: unknown): GitEngine | null {
  return value === "cli" || value === "gh" || value === "js" ? value : null;
}

// The engine chosen in Settings; null means "decide from what is installed".
let chosen: GitEngine | null = null;

/** Apply the engine chosen in Settings; null returns to the default. */
export function setGitEngine(engine: GitEngine | null): void {
  chosen = engine;
  // Settings is also where a mid-session `gh auth login` gets noticed.
  resetGhCache();
}

/**
 * The engine in effect: the Settings choice, else the system git where this
 * machine has one, and failing that the bundled engine, which needs
 * nothing. The GitHub CLI is never picked unasked: it is a Git access the
 * user chooses (src/server/git/access.ts).
 */
export function currentEngine(): GitEngine {
  // A hosted worker (src/server/hostedMode.ts) never uses gh: its
  // credentials would be the container's, not the signed-in user's.
  if (isHostedMode()) return chosen === "js" || !cliGitAvailable() ? "js" : "cli";
  if (chosen) return chosen;
  return cliGitAvailable() ? "cli" : "js";
}

registerEngineLookup(currentEngine);

// A stand-in backend a test installs in place of every engine, for tests
// whose subject is not git (tests/helpers/fakeGit.ts). Never set by the app.
let substitute: GitBackend | null = null;

/** Route every git operation to `standIn` until called with null. For tests only. */
export function substituteGitBackend(standIn: GitBackend | null): void {
  substitute = standIn;
}

/**
 * The backend every operation runs on. An engine explicitly chosen in
 * Settings but no longer installed is an error, not a silent swap to
 * another one.
 */
function backend(): GitBackend {
  if (substitute) return substitute;
  switch (currentEngine()) {
    case "js":
      return jsBackend;
    case "gh":
      if (!ghAvailable()) {
        throw new Error(
          "GitHub CLI selected but no gh found — install it, or pick another Git access in Settings",
        );
      }
      if (!cliGitAvailable()) {
        throw new Error(
          "GitHub CLI selected but no git found — install git, or pick Personal Access Token as the Git access in Settings",
        );
      }
      return ghBackend;
    default:
      if (!cliGitAvailable()) {
        throw new Error(
          "System git selected but no git found — pick the Git access again in Settings to use the built-in engine",
        );
      }
      return cliBackend;
  }
}

const log = getLogger("git");

function gitAttrs(repoDir: string): Attributes {
  return { "git.engine": currentEngine(), "specdriven.dir": repoDir };
}

/**
 * Span + logs around one git operation that commits or talks to the remote —
 * the whole sync surface funnels through here. Read-only helpers (stage
 * versions, diffs, …) stay untraced; they run inside these spans anyway.
 */
async function traced<T>(
  op: string,
  repoDir: string,
  run: () => Promise<T>,
  outcome: (result: T) => Attributes,
): Promise<T> {
  // Quiet: the line below says how long it took, whether slow or not.
  return withSpan(
    `git.${op}`,
    gitAttrs(repoDir),
    async (span) => {
      const started = performance.now();
      const result = await run();
      const attrs = outcome(result);
      span.setAttributes(attrs);
      log.debug(op, { "specdriven.dir": repoDir, ...attrs, "git.duration_ms": elapsedMs(started) });
      return result;
    },
    { quiet: true },
  );
}

const syncOutcome = (result: SyncResult): Attributes => ({
  "git.pushed": result.pushed,
  "git.message": result.message,
});

// Why each data folder's saved changes are not reaching its remote, while
// they are not (git-operations.md "a push that fails is shown, and tried
// again"). A failed push leaves its commits on this computer, where nothing
// used to say so: the tick's result went to the log and nowhere else. Held
// in memory only — the first tick after a start finds the stranded commits
// and tries them again, which sets it afresh.
const pushProblems = new Map<string, string>();

/** Why a folder's saved changes are not reaching the remote; null while they are. */
export function pushProblem(repoDir: string): string | null {
  return pushProblems.get(repoDir) ?? null;
}

/**
 * Keep a folder's push problem in step with one operation's result: a push
 * that went through clears it, one that failed sets it — once, as a warning
 * in the log, rather than on every tick that finds the same thing — and a
 * result that tried no push leaves it be, unless `settles` says the
 * operation looked at everything there was to push (the tick's own sync).
 */
function notePush(repoDir: string, result: SyncResult, settles = false): SyncResult {
  if (result.failure) {
    // A remote that wants signatures says so here first: said in the app's
    // own words after git's, and acted on (signAfterRefusal below).
    const unsigned = !isHostedMode() && signatureRefusal(result.failure);
    const failure = unsigned ? `${result.failure} — ${REFUSED_PUSH_HINT}` : result.failure;
    if (pushProblems.get(repoDir) !== failure) {
      log.warn(`push failed: ${failure}`, { "specdriven.dir": repoDir });
      // A push turned down may be the first word that this computer can no
      // longer write there: the remote is asked again, for the page to hear.
      if (!unsigned) void writeAccessOf(repoDir, { fresh: true });
    }
    pushProblems.set(repoDir, failure);
    if (unsigned) void signAfterRefusal(repoDir);
  } else if (result.pushed || settles) {
    // A push that went through is the remote's own answer.
    const known = accessAnswers.get(repoDir);
    if (result.pushed && known && known.access.kind !== "writable") {
      accessAnswers.set(repoDir, { ...known, access: { kind: "writable" }, at: Date.now() });
    }
    if (pushProblems.delete(repoDir)) log.info("saved changes reach the remote again", { "specdriven.dir": repoDir });
  }
  return result;
}

// The folders whose waiting commits are being signed after a refusal: the
// push that follows may be refused again — the host does not know the key —
// and must not start the same work over.
const signing = new Set<string>();

/**
 * What a push refused for want of a signature leads to (signing.ts): the
 * repository is remembered as one whose commits are signed, the commits
 * that wait are signed again (resign.ts), and — when that signed any — they
 * are pushed at once rather than at the next sync. Where nothing could be
 * signed the push problem stands, in the words above.
 */
async function signAfterRefusal(repoDir: string): Promise<void> {
  if (signing.has(repoDir)) return;
  signing.add(repoDir);
  try {
    const url = await rememberSigned(repoDir);
    const resign = backend().resign;
    const signed = resign ? await resign(repoDir) : 0;
    log.info(`the remote only takes signed commits: signing from now on, ${signed} waiting commit(s) signed again`, {
      "specdriven.dir": repoDir,
      ...(url ? { "git.url": url } : {}),
    });
    if (signed > 0) await push(repoDir);
  } catch (e) {
    log.warn(`could not sign the commits waiting to be pushed: ${(e as Error).message}`, { "specdriven.dir": repoDir });
  } finally {
    signing.delete(repoDir);
  }
}

/** Resolves once no refused push is being acted on — for tests. */
export async function signingSettled(): Promise<void> {
  while (signing.size > 0) await new Promise((resolve) => setTimeout(resolve, 10));
}

// Whether each data folder's remote takes pushes from this computer
// (git-operations.md "a spec folder that cannot be pushed to opens read
// only"). Asked of the remote when a folder opens and again now and then —
// access can be granted, a remote added — and remembered with who asked: a
// change of engine, of Git access or of the signed-in account makes the
// answer one about somebody else, and it is asked again.
interface AccessAnswer {
  access: WriteAccess;
  at: number;
  asker: string;
}
const accessAnswers = new Map<string, AccessAnswer>();
const accessAsking = new Map<string, Promise<WriteAccess>>();

/**
 * How long an answer stands before the folder is asked again: a check that
 * found nothing out is tried again soon; one the remote gave, or the
 * repository's own config, after a few minutes.
 */
const ACCESS_RECHECK_MS: Record<WriteAccess["kind"], number> = {
  writable: 10 * 60_000,
  denied: 3 * 60_000,
  unknown: 60_000,
};

/** Who a write check is asked as: the engine, the Git access and the signed-in account. */
async function accessAsker(): Promise<string> {
  const auth = await getAuth().catch(() => null);
  return `${currentEngine()}|${currentGitAccess()}|${auth ? `${auth.login}@${auth.host ?? ""}` : ""}`;
}

function askWriteAccess(repoDir: string, asker: string): Promise<WriteAccess> {
  const asking = accessAsking.get(repoDir);
  if (asking) return asking;
  const asked = traced(
    "write_access",
    repoDir,
    async (): Promise<WriteAccess> => {
      try {
        return await backend().writeAccess(repoDir);
      } catch (e) {
        return { kind: "unknown", reason: (e as Error).message };
      }
    },
    (access) => ({ "git.write_access": access.kind }),
  ).then((access) => {
    const before = accessAnswers.get(repoDir)?.access.kind;
    if (before !== access.kind && access.kind === "denied") {
      log.warn(`the folder opens read only: ${access.reason}`, {
        "specdriven.dir": repoDir,
      });
    }
    accessAnswers.set(repoDir, { access, at: Date.now(), asker });
    accessAsking.delete(repoDir);
    return access;
  });
  accessAsking.set(repoDir, asked);
  return asked;
}

/**
 * Whether a folder's remote takes pushes from here. The answer last given,
 * while it stands; else the remote is asked — waited for with `wait`, which
 * the page does when a folder opens, and in the background otherwise, the
 * answer standing in until the new one arrives (null before the first).
 * `fresh` asks again whatever the last answer was: "Check again".
 */
export async function writeAccessOf(
  repoDir: string,
  { wait = false, fresh = false }: { wait?: boolean; fresh?: boolean } = {},
): Promise<WriteAccess | null> {
  const asker = await accessAsker();
  const known = accessAnswers.get(repoDir);
  const current = known && known.asker === asker ? known : null;
  if (!fresh && current && Date.now() - current.at < ACCESS_RECHECK_MS[current.access.kind]) return current.access;
  const asked = askWriteAccess(repoDir, asker);
  return wait ? asked : (current?.access ?? null);
}

/**
 * Why a folder is read only (git-operations.md "a spec folder that cannot
 * be pushed to opens read only") — the remote turned this computer down —
 * or null while it may be edited: an answer that found nothing out is no
 * reason to stop anyone, and a folder with no remote is kept on this
 * computer only (issue #505).
 */
export function readOnlyReason(access: WriteAccess | null): Extract<WriteAccess, { kind: "denied" }> | null {
  return access?.kind === "denied" ? access : null;
}

/** Forget every answer — for tests. */
export function forgetWriteAccess(): void {
  accessAnswers.clear();
}

/**
 * Pull a folder. `askedAt` is when the sync this pull belongs to was asked
 * for: a remote command on the folder that was stopped since then — the
 * sync waited behind the one that ran it — has already found what this pull
 * would ask, that the remote does not answer. The pull then says the same
 * without waiting out the limit a second time (specs: git operations, "a
 * git command that hangs is stopped").
 *
 * `commitSaved` is for a data folder: a merge refused because it would
 * write over edits not committed yet is tried again with them committed
 * (backend.ts PullOptions).
 */
export async function pull(
  repoDir: string,
  { askedAt, commitSaved }: PullOptions & { askedAt?: number } = {},
): Promise<PullResult> {
  const stopped = remoteStop(repoDir);
  const stop = stopped && askedAt !== undefined && stopped.at >= askedAt ? stopped : null;
  const pulling =
    stop
      ? async () => ({ ok: false, conflictedFiles: await backend().conflictedFiles(repoDir), message: stop.message })
      : () => backend().pull(repoDir, { commitSaved });
  return traced("pull", repoDir, pulling, (result) => ({
    "git.pull.ok": result.ok,
    "git.pull.conflicted_files": result.conflictedFiles.length,
    "git.message": result.message,
  }));
}

export async function push(repoDir: string): Promise<SyncResult> {
  return notePush(repoDir, await traced("push", repoDir, () => backend().push(repoDir), syncOutcome));
}

export async function theirsVersion(repoDir: string, relPath: string): Promise<string | null> {
  return backend().theirsVersion(repoDir, relPath);
}

export async function conflictedFiles(repoDir: string): Promise<string[]> {
  return backend().conflictedFiles(repoDir);
}

export async function stageVersion(
  repoDir: string,
  relPath: string,
  stage: 1 | 2 | 3,
): Promise<string | null> {
  return backend().stageVersion(repoDir, relPath, stage);
}

export async function diffNames(
  repoDir: string,
  from: string,
  to: string,
  pathspec: string,
): Promise<string[]> {
  return backend().diffNames(repoDir, from, to, pathspec);
}

export async function existsIn(repoDir: string, ref: string, relPath: string): Promise<boolean> {
  return backend().existsIn(repoDir, ref, relPath);
}

export async function resolveConflict(
  repoDir: string,
  relPath: string,
  content: string,
  alsoAdd?: string[],
): Promise<SyncResult> {
  return withSpan(
    "git.resolve_conflict",
    { ...gitAttrs(repoDir), "specdriven.file": relPath },
    async (span) => {
      const result = notePush(repoDir, await backend().resolveConflict(repoDir, relPath, content, alsoAdd));
      span.setAttributes(syncOutcome(result));
      log.info(`resolved conflict on ${relPath}`, { "git.pushed": result.pushed });
      return result;
    },
  );
}

export async function syncSavedChanges(repoDir: string): Promise<SyncResult> {
  let result: SyncResult;
  try {
    result = await traced("sync_saved_changes", repoDir, () => backend().syncSavedChanges(repoDir), syncOutcome);
  } catch (e) {
    // A commit that failed — above all one that could not be signed
    // (signing.ts) — leaves what was saved in the working tree, where it
    // reaches the remote no more than a commit that was not pushed. The page
    // is told the same way, and hears it is over from the sync that commits.
    const reason = (e as Error).message;
    if (pushProblems.get(repoDir) !== reason) log.warn(reason, { "specdriven.dir": repoDir });
    pushProblems.set(repoDir, reason);
    throw e;
  }
  // A conflict being resolved pushes nothing and says nothing about what is
  // waiting; any other answer has looked at everything there was to push.
  return notePush(repoDir, result, !result.message.startsWith("merge conflict in progress"));
}

export async function moveAndPush(
  repoDir: string,
  fromPath: string,
  toPath: string,
  message: string,
  extraMoves?: PathMove[],
): Promise<SyncResult> {
  const result = await traced(
    "move_and_push",
    repoDir,
    () => backend().moveAndPush(repoDir, fromPath, toPath, message, extraMoves),
    (result) => ({ ...syncOutcome(result), "git.from": fromPath, "git.to": toPath }),
  );
  return notePush(repoDir, result);
}

export async function removeAndPush(
  repoDir: string,
  paths: string | string[],
  message: string,
  alsoAdd?: string[],
): Promise<SyncResult> {
  const result = await traced(
    "remove_and_push",
    repoDir,
    () => backend().removeAndPush(repoDir, paths, message, alsoAdd),
    syncOutcome,
  );
  return notePush(repoDir, result);
}

export async function commitAndPush(
  repoDir: string,
  paths: string | string[],
  message: string,
): Promise<SyncResult> {
  return notePush(
    repoDir,
    await traced("commit_and_push", repoDir, () => backend().commitAndPush(repoDir, paths, message), syncOutcome),
  );
}

/**
 * Commit the whole working tree and make the first push of `branch`, which
 * then tracks the remote's — what initializing a marketplace in an empty
 * repository does (specs/app/plugins.feature.md "An empty repository is
 * initialized as a marketplace").
 */
export async function commitAllAndPublish(repoDir: string, branch: string, message: string): Promise<SyncResult> {
  return traced(
    "commit_all_and_publish",
    repoDir,
    () => backend().commitAllAndPublish(repoDir, branch, message),
    (result) => ({ ...syncOutcome(result), "git.branch": branch }),
  );
}

export async function hasUpstream(repoDir: string): Promise<boolean> {
  return backend().hasUpstream(repoDir);
}

export async function checkoutRef(repoDir: string, ref: string): Promise<string> {
  return traced("checkout_ref", repoDir, () => backend().checkoutRef(repoDir, ref), (commit) => ({
    "git.ref": ref,
    "git.commit": commit,
  }));
}

export async function headCommit(repoDir: string): Promise<string> {
  return backend().headCommit(repoDir);
}

export async function clone(url: string, dir: string): Promise<void> {
  return withSpan("git.clone", { ...gitAttrs(dir), "git.url": url }, async () => {
    log.info(`cloning ${url}`, { "specdriven.dir": dir });
    await backend().clone(url, dir);
  });
}

/** One way of cloning, as the fallback chain names it in its errors. */
export interface CloneMethod {
  readonly label: string;
  clone(url: string, dir: string): Promise<void>;
}

/**
 * The ways a plugin repository is cloned, in the order they are tried
 * (specs/app/plugins.feature.md "A plugin repository is cloned by the first
 * way that works"): the system git, then the git bundled with the app, then
 * the GitHub CLI. Whichever this machine lacks is left out; the bundled one
 * is always there. A hosted worker never uses gh — its credentials would be
 * the container's, not the signed-in user's.
 */
export function cloneMethods(): CloneMethod[] {
  if (substitute) return [{ label: "git", clone: substitute.clone.bind(substitute) }];
  const methods: CloneMethod[] = [];
  if (cliGitAvailable()) methods.push({ label: "system git", clone: cliBackend.clone });
  methods.push({ label: "built-in git", clone: jsBackend.clone });
  if (!isHostedMode() && ghAvailable() && cliGitAvailable()) {
    methods.push({ label: "GitHub CLI", clone: ghBackend.clone });
  }
  return methods;
}

/**
 * Clone through each method in turn until one works. A failed attempt's
 * leftovers are removed before the next one starts, so `dir` must not exist
 * beforehand. When every method fails the error names each with its reason.
 */
export async function cloneThrough(methods: readonly CloneMethod[], url: string, dir: string): Promise<void> {
  const failures: string[] = [];
  for (const method of methods) {
    try {
      await method.clone(url, dir);
      if (failures.length) log.info(`cloned ${url} with ${method.label} after: ${failures.join("; ")}`);
      return;
    } catch (e) {
      const reason = (e as Error).message;
      log.warn(`cloning ${url} with ${method.label} failed: ${reason}`, { "specdriven.dir": dir });
      // Each engine opens with the same "Could not clone <url>: "; say it once.
      const prefix = `Could not clone ${url}: `;
      const why = reason.startsWith(prefix) ? reason.slice(prefix.length) : reason;
      failures.push(methods.length > 1 ? `${method.label}: ${why.trim()}` : reason);
      await rm(dir, { recursive: true, force: true });
    }
  }
  if (methods.length === 1) throw new Error(failures[0]);
  throw new Error(`Could not clone ${url} — ${failures.join("; ") || "no git available"}`);
}

/**
 * Clone a plugin repository — a marketplace or a plugin's own — whatever the
 * Git access setting says: the system git, the bundled git, the GitHub CLI,
 * each tried when the one before it fails.
 */
export async function clonePluginRepo(url: string, dir: string): Promise<void> {
  return withSpan("git.clone_plugin_repo", { "specdriven.dir": dir, "git.url": url }, () =>
    cloneThrough(cloneMethods(), url, dir),
  );
}
