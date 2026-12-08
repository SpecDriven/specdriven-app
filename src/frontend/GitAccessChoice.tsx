// Settings → Git & GitHub's Git access (specs/app/user-info-settings.feature.md
// "Git access"): where git's GitHub credentials come from — git on this
// computer (the default wherever git is installed), the GitHub CLI, a
// personal access token, or the GitHub account sign-in, which is offered
// only while the "GitHub account" switch is on. The server maps the choice
// onto a git engine (src/server/git/access.ts).

export type GitAccess = "git" | "gh" | "token" | "account";

/**
 * The access the radios show: the server's answer, else git on this
 * computer where git is installed, else the token. The GitHub CLI is never
 * shown unasked.
 */
export function accessShown(value: unknown, gitInstalled: boolean, accountOffered: boolean): GitAccess {
  if (value === "git" || value === "gh" || value === "token") return value;
  if (value === "account") return accountOffered ? "account" : "token";
  return gitInstalled ? "git" : "token";
}

export function GitAccessChoice({
  value,
  gitInstalled,
  ghInstalled,
  accountOffered,
  disabled = false,
  onPick,
}: {
  value: GitAccess;
  gitInstalled: boolean;
  ghInstalled: boolean;
  /** The "GitHub account" switch is on. */
  accountOffered: boolean;
  disabled?: boolean;
  onPick: (access: GitAccess) => void;
}) {
  const option = (
    access: GitAccess,
    label: React.ReactNode,
    hint: React.ReactNode,
    unavailable = false,
  ) => (
    <label className={`git-access-option${unavailable ? " unavailable" : ""}`}>
      <input
        type="radio"
        name="git-access"
        value={access}
        checked={value === access}
        disabled={disabled || unavailable}
        onChange={() => onPick(access)}
      />
      <span className="git-access-text">
        <span className="git-access-label">{label}</span>
        <span className="git-access-hint">{hint}</span>
      </span>
    </label>
  );
  return (
    <fieldset className="git-access" aria-label="Git access">
      <legend className="git-access-legend">Git access</legend>
      {option(
        "git",
        "Git on this computer",
        gitInstalled
          ? "git signs in the way it already does here — a credential helper or an SSH key. Nothing else to install."
          : "git is not installed — the app's built-in git is used instead, with a personal access token.",
        !gitInstalled,
      )}
      {option(
        "gh",
        "GitHub CLI (gh)",
        ghInstalled ? (
          <>
            gh supplies the credentials and clones, on top of git on this computer, for the accounts
            signed in with <code>gh auth login</code>.
          </>
        ) : (
          <>
            Not installed — get it from{" "}
            <a href="https://cli.github.com" target="_blank" rel="noreferrer">
              cli.github.com
            </a>
            .
          </>
        ),
        !ghInstalled,
      )}
      {option(
        "token",
        "GitHub Personal Access Token",
        "A token you paste below, for github.com or a GitHub Enterprise host.",
      )}
      {accountOffered &&
        option("account", "GitHub account sign-in", "Sign in to GitHub in the browser or with a device code. Preview.")}
    </fieldset>
  );
}
