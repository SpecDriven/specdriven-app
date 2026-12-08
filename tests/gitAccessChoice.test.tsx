// Settings → Git & GitHub's Git access (specs/app/user-info-settings.feature.md
// "Git access"): radios for git on this computer, the GitHub CLI, a
// personal access token and — only while the GitHub account switch is on —
// the account sign-in. None is marked as recommended. Static markup of
// GitAccessChoice.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { accessShown, GitAccessChoice } from "../src/frontend/GitAccessChoice";

const noop = () => {};
const radios = (markup: string) => [...markup.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map((m) => m[0]);
const values = (inputs: string[]) => inputs.map((i) => i.match(/value="(\w+)"/)![1]);

test("git on this computer, the GitHub CLI and the token are radios, and none is recommended", () => {
  const markup = renderToStaticMarkup(
    <GitAccessChoice value="git" gitInstalled={true} ghInstalled={true} accountOffered={false} onPick={noop} />,
  );
  const inputs = radios(markup);
  expect(values(inputs)).toEqual(["git", "gh", "token"]);
  expect(inputs[0]).toContain('checked=""');
  expect(inputs.filter((i) => i.includes('disabled=""'))).toEqual([]);
  expect(markup).toContain("Git on this computer");
  expect(markup).toContain("GitHub CLI (gh)");
  expect(markup).toContain("GitHub Personal Access Token");
  expect(markup).not.toMatch(/recommended/i);
  expect(markup).not.toContain("GitHub account sign-in");
});

test("with the GitHub account switch on, the account sign-in is the last radio", () => {
  const markup = renderToStaticMarkup(
    <GitAccessChoice value="account" gitInstalled={true} ghInstalled={true} accountOffered={true} onPick={noop} />,
  );
  const inputs = radios(markup);
  expect(values(inputs)).toEqual(["git", "gh", "token", "account"]);
  expect(inputs[3]).toContain('checked=""');
  expect(markup).toContain("GitHub account sign-in");
});

test("without gh installed its radio is disabled and says where to get it", () => {
  const markup = renderToStaticMarkup(
    <GitAccessChoice value="git" gitInstalled={true} ghInstalled={false} accountOffered={false} onPick={noop} />,
  );
  const inputs = radios(markup);
  expect(inputs[1]).toContain('disabled=""');
  expect(inputs[0]).not.toContain('disabled=""');
  expect(markup).toContain("cli.github.com");
});

test("without git installed the git on this computer radio is disabled and names the built-in git", () => {
  const markup = renderToStaticMarkup(
    <GitAccessChoice value="token" gitInstalled={false} ghInstalled={false} accountOffered={false} onPick={noop} />,
  );
  const inputs = radios(markup);
  expect(inputs[0]).toContain('disabled=""');
  expect(inputs[2]).toContain('checked=""');
  expect(markup).toContain("git is not installed");
  expect(markup).toContain("built-in git");
});

test("the radios show git on this computer by default where git is installed, else the token", () => {
  expect(accessShown(null, true, false)).toBe("git");
  expect(accessShown(null, false, false)).toBe("token");
  expect(accessShown("git", true, false)).toBe("git");
  expect(accessShown("gh", true, false)).toBe("gh");
  expect(accessShown("token", true, false)).toBe("token");
  // The account sign-in only while its switch is on.
  expect(accessShown("account", true, true)).toBe("account");
  expect(accessShown("account", true, false)).toBe("token");
});
