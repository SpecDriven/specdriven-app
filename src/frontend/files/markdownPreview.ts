// A markdown file's Preview in the Files and Project tabs (specs/app/
// project-plugin.feature.md "A markdown file has a Preview"). A README in a
// code repository names other files by their place beside it —
// `docs/setup.md`, `./img/logo.png`, `/LICENSE` from the repository's top,
// as GitHub reads them — so the preview shows those links as the tab's own
// urls and loads those images from the repository; a web address, a mail
// link or a `#` heading link is left as written.

/** Whether a file is markdown, and so offers a Preview. */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

/** A url with a scheme (`https:`, `mailto:`), protocol-relative (`//`), or only a `#` fragment. */
const NOT_A_REPO_PATH = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

/**
 * The repository path a url written in `file` names — relative to the
 * file's folder, or from the repository's top when it starts with `/` —
 * with any `#fragment`; null when it names no file of the repository. A
 * `..` past the top stays at the top.
 */
export function repoTarget(file: string, written: string): { path: string; hash: string } | null {
  const url = written.trim();
  if (!url || NOT_A_REPO_PATH.test(url)) return null;
  const folder = file.split("/").slice(0, -1).join("/");
  let resolved: URL;
  try {
    resolved = new URL(url, `http://repo/${folder ? `${folder}/` : ""}`);
  } catch {
    return null;
  }
  let path: string;
  try {
    path = decodeURIComponent(resolved.pathname);
  } catch {
    path = resolved.pathname;
  }
  path = path.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!path) return null;
  return { path, hash: resolved.hash };
}

/**
 * The url the preview of `file` shows a link or an image with: a file of
 * the repository as the tab's url (`hrefOf`) or as the files route that
 * serves its image (`imageUrl`); anything else — and a link, when there are
 * no tab urls to give it — as written.
 */
export function previewUrl(
  file: string,
  written: string,
  kind: "link" | "image",
  hrefOf: ((path: string) => string) | undefined,
  imageUrl: (path: string) => string,
): string {
  const target = repoTarget(file, written);
  if (!target) return written;
  if (kind === "image") return imageUrl(target.path);
  return hrefOf ? hrefOf(target.path) + target.hash : written;
}

/**
 * A heading as a `#fragment` names it, the way GitHub does: lower case,
 * punctuation dropped, spaces as hyphens — `## Getting started!` is
 * `#getting-started`.
 */
export function headingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/** The heading a `#fragment` link of the preview points at, if the text has it. */
export function headingFor<T extends { textContent: string | null }>(fragment: string, headings: Iterable<T>): T | null {
  let want = fragment.replace(/^#/, "");
  try {
    want = decodeURIComponent(want);
  } catch {
    // a malformed escape: taken as written
  }
  want = want.toLowerCase();
  for (const h of headings) if (headingSlug(h.textContent ?? "") === want) return h;
  return null;
}
