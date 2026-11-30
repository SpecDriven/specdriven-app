import { describe, expect, test } from "bun:test";
import {
  GITHUB_COM,
  GITHUB_URL_PLACEHOLDER,
  NOT_GITHUB_HOSTS,
  githubHostOf,
  githubRepoLabel,
  githubRepoOfRemoteUrl,
  githubRepoOfWebUrl,
  mayBeGitHubHost,
  notGitHubUrl,
} from "../src/server/githubRepoUrl";

// specs/app/extract-specs-from-code.feature.md "Test links point at GitHub
// Enterprise too": the repository a project's test links point at is found
// from its origin remote, on github.com or on a GitHub Enterprise host —
// whose name says nothing, so any host not known to be something else may
// be one — and what the user types in the GitHub URL field is read the
// same way.

const ACME = { url: "https://github.acme.com/team/shop", host: "github.acme.com", owner: "team", name: "shop" };

describe("the GitHub repository a url names", () => {
  test("a git remote is read as the GitHub repository it would be, on any host", () => {
    expect(githubRepoOfRemoteUrl("git@github.com:acme/shop.git")).toEqual({
      url: "https://github.com/acme/shop",
      host: "github.com",
      owner: "acme",
      name: "shop",
    });
    expect(githubRepoOfRemoteUrl("https://github.acme.com/team/shop.git")).toEqual(ACME);
    expect(githubRepoOfRemoteUrl("git@github.acme.com:team/shop.git")).toEqual(ACME);
    expect(githubRepoOfRemoteUrl("  https://octo@GitHub.Acme.com/team/shop/  ")).toEqual(ACME);
    // An ssh remote's port is ssh's own, not the web's; an https one's is the web's.
    expect(githubRepoOfRemoteUrl("ssh://git@github.acme.com:2222/team/shop.git")).toEqual(ACME);
    expect(githubRepoOfRemoteUrl("https://github.acme.com:8443/team/shop.git")?.url).toBe("https://github.acme.com:8443/team/shop");
    expect(githubRepoOfRemoteUrl("https://www.github.com/acme/shop")?.host).toBe("github.com");
  });

  test("a remote that names no repository on a GitHub is not read as one", () => {
    // Known not to be GitHub, whatever the url looks like.
    expect(githubRepoOfRemoteUrl("git@gitlab.com:acme/shop.git")).toBeNull();
    expect(githubRepoOfRemoteUrl("https://bitbucket.org/acme/shop.git")).toBeNull();
    // GitHub has no paths deeper than owner/repo, and no plain http.
    expect(githubRepoOfRemoteUrl("https://git.acme.com/group/sub/shop.git")).toBeNull();
    expect(githubRepoOfRemoteUrl("http://github.acme.com/team/shop.git")).toBeNull();
    expect(githubRepoOfRemoteUrl("/srv/git/shop.git")).toBeNull();
    expect(githubRepoOfRemoteUrl("git@github.acme.com:shop.git")).toBeNull();
    expect(githubRepoOfRemoteUrl("https://github.acme.com/team/..")).toBeNull();
    expect(githubRepoOfRemoteUrl("")).toBeNull();
  });

  test("a typed GitHub url names its repository, whatever page of it was pasted", () => {
    expect(githubRepoOfWebUrl("https://github.acme.com/team/shop")).toEqual(ACME);
    expect(githubRepoOfWebUrl("  https://github.acme.com/team/shop.git  ")).toEqual(ACME);
    expect(githubRepoOfWebUrl("https://github.acme.com/team/shop/")).toEqual(ACME);
    expect(githubRepoOfWebUrl("https://github.acme.com/team/shop/tree/main/src")).toEqual(ACME);
    expect(githubRepoOfWebUrl("https://github.acme.com/team/shop/blob/main/a.test.ts#L3")).toEqual(ACME);
    expect(githubRepoOfWebUrl("github.acme.com/team/shop")).toEqual(ACME);
    expect(githubRepoOfWebUrl("https://github.com/acme/shop")?.url).toBe("https://github.com/acme/shop");
  });

  test("what is typed is no GitHub url without a host, an owner and a repository", () => {
    expect(githubRepoOfWebUrl("")).toBeNull();
    expect(githubRepoOfWebUrl("https://github.acme.com")).toBeNull();
    expect(githubRepoOfWebUrl("https://github.acme.com/team")).toBeNull();
    expect(githubRepoOfWebUrl("http://github.acme.com/team/shop")).toBeNull();
    expect(githubRepoOfWebUrl("https://gitlab.com/team/shop")).toBeNull();
    expect(githubRepoOfWebUrl("git@github.acme.com:team/shop.git")).toBeNull();
    // Without a scheme only a dotted name is a host: this is a path.
    expect(githubRepoOfWebUrl("team/shop/src")).toBeNull();
    expect(githubRepoOfWebUrl("the shop repository")).toBeNull();
  });

  test("a repository is named with its host when that is not github.com", () => {
    expect(githubRepoLabel(githubRepoOfWebUrl("https://github.com/acme/shop")!)).toBe("acme/shop on GitHub");
    expect(githubRepoLabel(ACME)).toBe("team/shop on github.acme.com");
    expect(notGitHubUrl("  shop  ")).toContain('Not a GitHub repository URL: "shop"');
    // The example the field and the refusal show is itself a url the field takes.
    expect(notGitHubUrl("shop")).toContain(GITHUB_URL_PLACEHOLDER);
    expect(githubRepoOfWebUrl(GITHUB_URL_PLACEHOLDER)?.host).toBe("github.example.com");
  });

  test("any host may be a GitHub but the ones known to be something else", () => {
    expect(mayBeGitHubHost("github.com")).toBe(true);
    expect(mayBeGitHubHost("git.corp.example")).toBe(true);
    expect(mayBeGitHubHost("GitLab.com")).toBe(false);
    expect(mayBeGitHubHost("www.bitbucket.org")).toBe(false);
    expect(mayBeGitHubHost("dev.azure.com:443")).toBe(false);
    for (const host of NOT_GITHUB_HOSTS) expect(mayBeGitHubHost(host)).toBe(false);
    expect(mayBeGitHubHost(GITHUB_COM)).toBe(true);
    expect(githubHostOf("WWW.GitHub.com")).toBe(GITHUB_COM);
    expect(githubHostOf("GitHub.Acme.com")).toBe("github.acme.com");
  });
});
