// The name of the test a `[test: … ]` reference points at (specs/external-
// links/test-traceability.feature.md). A reference names a line in a file on
// GitHub — `…/QuoteHomeownersPolicyTest.java#L32` — and the editor stores
// the test function declared there as `[test: <name> : <url> ]`, so readers
// of the feature file (and GitHub, which shows the token verbatim) see which
// test it is without opening the code.
//
// The code is read through the GitHub REST API with the app's sign-in token
// (src/server/issues.ts), never from a local checkout — the test may live in
// any repository the token can see. The function name is found with a
// per-language line pattern, no parser: from the anchored line downward
// over annotations, decorators and comments to the declaration they
// precede, else upward to the nearest declaration the line sits inside.

import { GITHUB_COM, githubHostOf, mayBeGitHubHost } from "./githubRepoUrl";
import { GitHubError, githubText } from "./issues";
import { languageOf, testNameAt } from "./testDeclarations";

/** A GitHub file url with a line anchor, taken apart. */
export interface TestUrl {
  /** The GitHub Enterprise host the file is on; absent for github.com. */
  host?: string;
  owner: string;
  repo: string;
  /**
   * Everything between `blob/` and the anchor: the ref and the path, which
   * a url does not tell apart — a branch name may hold slashes.
   */
  segments: string[];
  line: number;
}

/**
 * The url a test reference must be: a GitHub `blob` url naming a line, on
 * github.com or a GitHub Enterprise host — any host not known to be
 * something else, since an Enterprise host has any name. A url without
 * `#L<n>` has no test to name, so the editor turns it away.
 */
export function parseTestUrl(url: string): TestUrl | null {
  const m = url
    .trim()
    .match(
      /^https:\/\/([A-Za-z0-9.-]+(?::\d+)?)\/([^/\s]+)\/([^/\s]+)\/blob\/([^#?\s]+?)\/?(?:\?[^#\s]*)?#L(\d+)(?:-L\d+)?$/,
    );
  if (!m || !mayBeGitHubHost(m[1]!)) return null;
  const segments = m[4]!.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  const host = githubHostOf(m[1]!);
  return { ...(host === GITHUB_COM ? {} : { host }), owner: m[2]!, repo: m[3]!, segments, line: Number(m[5]) };
}

/**
 * The file's text from GitHub. The url's ref and path are told apart by
 * trying: the first segment as the ref, then the first two, and so on —
 * the first split GitHub knows is the one. The last "not found" is
 * reported when none is.
 */
export async function fetchTestSource(target: TestUrl): Promise<string> {
  for (let split = 1; split < target.segments.length; split++) {
    const ref = target.segments.slice(0, split).join("/");
    const path = target.segments.slice(split).map(encodeURIComponent).join("/");
    try {
      return await githubText(
        `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents/${path}?ref=${encodeURIComponent(ref)}`,
        target.host,
      );
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) continue;
      throw e;
    }
  }
  // Worded for a file: the issues module's "no such repository or issue"
  // would mislead here.
  throw new GitHubError(
    `GitHub reports no such file, or the sign-in cannot see it: ${target.owner}/${target.repo} ${target.segments.join("/")}`,
    404,
  );
}

/** What a lookup answers: the name, or why there is none. */
export interface TestNameResult {
  name: string | null;
  /** One sentence for the editor's hint when `name` is null. */
  reason?: string;
}

/**
 * The name of the test a reference url points at. Every expected failure —
 * a url of the wrong shape, a language the patterns don't cover, no
 * declaration near the line, GitHub refusing or not finding the file —
 * comes back as a reason rather than an error: the editor keeps the link
 * and shows the reason under the field.
 */
export async function resolveTestName(url: string): Promise<TestNameResult> {
  const target = parseTestUrl(url);
  if (!target) return { name: null, reason: "Not a GitHub file url with a #L<line> anchor." };
  const file = target.segments[target.segments.length - 1]!;
  const language = languageOf(file);
  if (!language) {
    return { name: null, reason: `Test names are read from Java, Kotlin, TypeScript, JavaScript, Python and Go files, not ${file}.` };
  }
  let source: string;
  try {
    source = await fetchTestSource(target);
  } catch (e) {
    if (e instanceof GitHubError) return { name: null, reason: e.message };
    return { name: null, reason: `Could not read ${file} from GitHub: ${e instanceof Error ? e.message : String(e)}` };
  }
  const name = testNameAt(source, target.line, language);
  if (!name) return { name: null, reason: `No test declared at or around line ${target.line} of ${file}.` };
  return { name };
}
