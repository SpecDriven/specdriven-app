// Git access (specs/app/user-info-settings.feature.md "Git access"): where
// git's GitHub credentials come from, picked in Settings → Git & GitHub.
//
// - "git": git on this computer — system git with the credentials it
//   already has (a credential helper, an SSH key). The app adds none, and
//   its own token is not used. The default wherever git is installed.
// - "gh": the GitHub CLI — the gh engine, gh's credential helper for every
//   host gh is logged in to; the app's own token is not used.
// - "token": a personal access token pasted into the app, on system git (or
//   the built-in engine where git is not installed).
// - "account": the app's browser or device-code sign-in, on the same
//   engines — offered only while the "GitHub account" switch is on.
//
// The engine already says whether it is "gh"; what this module adds is what
// the other engines stand for — git's own credentials or one of the app's
// two sign-ins — so a failed operation can name the one the user actually
// chose. Kept free of imports from the engines so cli.ts can ask it without
// an import cycle.

export type GitAccess = "git" | "gh" | "token" | "account";

/** What an engine other than gh stands for. */
export type NonGhAccess = Exclude<GitAccess, "gh">;

/** The access a stored or posted value names; null for anything else. */
export function normalizeGitAccess(value: unknown): GitAccess | null {
  return value === "git" || value === "gh" || value === "token" || value === "account" ? value : null;
}

/**
 * The access in effect for a settings file. The engine decides "gh"; on the
 * others "account" holds only while the GitHub account switch is on, so
 * turning the switch off falls back to the token without losing the choice.
 * Git on this computer needs system git: it is what a file that names no
 * access gets there, and on the built-in engine — no git installed — the
 * token stands in.
 */
export function effectiveGitAccess(engine: string, stored: unknown, githubAccount: boolean): GitAccess {
  if (engine === "gh") return "gh";
  if (stored === "account") return githubAccount ? "account" : "token";
  if (stored === "token") return "token";
  return engine === "cli" ? "git" : "token";
}

// What a non-gh engine stands for, as applied from the settings file. The
// token until Settings are applied: a process that never applies any — a
// script, a test — uses a token it was given.
let appSignIn: NonGhAccess = "token";

/** Apply what Settings chose for the system git and built-in engines. */
export function setAppSignIn(kind: NonGhAccess): void {
  appSignIn = kind;
}

// The engine in effect, registered by src/server/git/index.ts.
let engineInEffect: () => string = () => "cli";

/** Called once by the engine facade so this module can ask without importing it. */
export function registerEngineLookup(lookup: () => string): void {
  engineInEffect = lookup;
}

/** The Git access in effect right now. */
export function currentGitAccess(): GitAccess {
  const engine = engineInEffect();
  if (engine === "gh") return "gh";
  // Git on this computer is system git's: any other engine is the token's.
  return appSignIn === "git" && engine !== "cli" ? "token" : appSignIn;
}

/**
 * Whether the app's own sign-in is the one in use — the token or the
 * account sign-in. Under the GitHub CLI and under git on this computer it
 * is not: a token the app still holds is left out of git, the user chip,
 * commit authorship and the Issues tab.
 */
export function usesAppSignIn(): boolean {
  const access = currentGitAccess();
  return access === "token" || access === "account";
}
