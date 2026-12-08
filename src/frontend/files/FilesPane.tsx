// The Files tab's pane (specs/app/code-repo-mode.feature.md "A file opens in
// a plain text editor", "Open the file in IntelliJ IDEA"): the file's path
// as a trail, whether it is saved, the "Open in IntelliJ" button, and the
// plain editor. Edits save on the autosave interval, at once on ⌘S, and
// when the file is left; a file changed on disk is not overwritten — the
// pane asks whether to reload it or save over it. A markdown file has a
// Preview beside its editor (specs/app/project-plugin.feature.md "A markdown
// file has a Preview").

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { MouseEvent, RefObject } from "react";
import { ExternalLink } from "lucide-react";
import { Breadcrumbs, type Crumb } from "../Breadcrumbs";
import { toast } from "../Toasts";
import { Tooltip } from "../Tooltip";
import { renderMarkdown } from "../markdown";
import { FindBar } from "../find/FindBar";
import { findMatches, firstFrom } from "../find/findText";
import { useFind, useFindInDom } from "../find/useFind";
import { filesApi } from "./api";
import { CodeEditor } from "./CodeEditor";
import { files, isDirty, type FilesState, type OpenFile } from "./filesStore";
import { headingFor, isMarkdownPath, previewUrl } from "./markdownPreview";
import { baseName, type FilesView } from "./route";

/** The tab's urls, for the links a markdown Preview shows and follows. */
export interface FilesLinks {
  /** The url of a view. */
  hrefOf(view: FilesView): string;
  /** The view a url's path names, or null when it is not the tab's. */
  match(pathname: string): FilesView | null;
  /** Show a view, as the tab's own links do. */
  open(view: FilesView): void;
}

/** Which of a markdown file's two views shows: the last one picked, for the session. */
let markdownView: "write" | "preview" = "write";

/** The pane's status words for the open file. */
export function saveStatus(open: OpenFile): string {
  if (open.status === "loading") return "Opening…";
  if (open.status === "error") return "";
  if (open.conflict) return "Changed on disk";
  if (open.saving) return "Saving…";
  if (open.error) return "Not saved";
  return isDirty(open) ? "Unsaved" : "Saved";
}

/**
 * Ask the server to open a file in IntelliJ IDEA; null on success, else the
 * message for the toast (with the symlink to make when `idea` is missing).
 */
export async function openFileInIdea(path: string, line?: number): Promise<string | null> {
  try {
    const res = await fetch(filesApi("/open-in-idea"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(line === undefined ? { path } : { path, line }),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return typeof body?.error === "string" ? body.error : `Could not open IntelliJ (${res.status})`;
  } catch (e) {
    return (e as Error).message;
  }
}

/** The repository's README at its top, if the listing has one. */
export function readmeOf(state: FilesState): string | null {
  const top = state.dirs[""];
  if (!top || "error" in top) return null;
  return top.entries.find((e) => e.kind === "file" && /^readme\.md$/i.test(e.name))?.path ?? null;
}

/** The trail's folders: one crumb per folder the file sits in. */
function folderCrumbs(path: string): Crumb[] {
  return path
    .split("/")
    .slice(0, -1)
    .map((name) => ({ label: name }));
}

export function FilesPane({
  path,
  repoCrumb,
  autosaveSeconds,
  canOpenInIdea,
  tabTitle = "Files",
  links,
}: {
  /** The file to show, or null for home with no README. */
  path: string | null;
  repoCrumb: Crumb;
  autosaveSeconds: number;
  /** Whether the IntelliJ button is offered (not on a shared server). */
  canOpenInIdea: boolean;
  /** The tab the pane belongs to, as its empty view names it. */
  tabTitle?: string;
  /** The tab's urls; a markdown Preview's links to other files follow them. */
  links?: FilesLinks;
}) {
  const state = useSyncExternalStore(files.subscribe, files.getState, files.getState);
  const line = useRef(1);
  const [opening, setOpening] = useState(false);
  const [view, setView] = useState(markdownView);
  const pick = (next: "write" | "preview") => {
    markdownView = next;
    setView(next);
  };
  // A search result opens the file at its line: in the editor, where the
  // line is.
  const gotoHere = state.goto?.path === path ? state.goto.seq : null;
  useEffect(() => {
    if (gotoHere !== null) setView("write");
  }, [gotoHere]);

  // Find in the file (specs/editor/common-editor.feature.md "Find in the
  // text"): ⌘F opens the bar over the editor, or over a markdown file's
  // Preview. A new query starts on the first match at or after the caret.
  const shownFile = state.open?.path === path && state.open.status === "ready" ? state.open : null;
  const text = shownFile?.content ?? "";
  const inPreview = path !== null && isMarkdownPath(path) && view === "preview";
  const editorRoot = useRef<HTMLDivElement>(null);
  const previewPane = useRef<HTMLDivElement>(null);
  const caret = useRef(0);
  const find = useFind(editorRoot, (query) =>
    inPreview ? 0 : firstFrom(findMatches(text.replaceAll("\r\n", "\n"), query), caret.current),
  );
  const finding = find.state;
  const sourceQuery = inPreview ? "" : (finding?.query ?? "");
  const sourceMatches = useMemo(
    () => (sourceQuery ? findMatches(text.replaceAll("\r\n", "\n"), sourceQuery).length : 0),
    [sourceQuery, text],
  );
  const previewMatches = useFindInDom(previewPane, inPreview ? finding : null, text);
  // Another file is another text: the bar does not follow.
  const closeFind = find.close;
  useEffect(() => {
    caret.current = 0;
    closeFind();
  }, [path, closeFind]);

  // The file the view names: opened (saving the one it replaces), its
  // folders opened in the tree; and saved when the view leaves it.
  const shown = useRef(path);
  shown.current = path;
  useEffect(() => {
    if (path === null) return;
    line.current = 1;
    void files.reveal(path);
    void files.open(path);
    // ...and again when the tab is pointed at another repository (the
    // Project tab, after Project settings named another): the same path is
    // a file of the new one.
  }, [path, state.root]);
  useEffect(() => () => void files.close(shown.current ?? undefined), []);

  // Autosave (specs/editor/editor-autosave.feature.md): a tick saves what
  // changed; a file in conflict waits for the user's choice.
  useEffect(() => {
    const id = setInterval(() => void files.save(), autosaveSeconds * 1000);
    return () => clearInterval(id);
  }, [autosaveSeconds]);

  if (path === null) {
    return (
      <>
        <header className="editor-bar page-header">
          <Breadcrumbs items={[repoCrumb]} />
        </header>
        <p className="empty files-empty">Pick a file in the {tabTitle} tab.</p>
      </>
    );
  }

  const open = state.open?.path === path ? state.open : null;
  const markdown = isMarkdownPath(path);
  const previewing = markdown && view === "preview";
  const openInIdea = async () => {
    setOpening(true);
    const error = await openFileInIdea(path, open?.status === "ready" ? line.current : undefined);
    setOpening(false);
    if (error) toast.error(error);
  };
  const status = open ? saveStatus(open) : "";
  // Closing the find bar hands the focus back to the text being edited.
  const closeFindToText = () => {
    find.close();
    if (!previewing) editorRoot.current?.querySelector<HTMLElement>(".cm-content")?.focus();
  };

  return (
    <>
      <header className="editor-bar page-header files-head">
        <Breadcrumbs
          items={[repoCrumb, ...folderCrumbs(path)]}
          tail={<span className="crumb current plain">{baseName(path)}</span>}
        />
        <div className="editor-actions page-actions">
          {status && (
            <span className={`save-indicator${open && (isDirty(open) || open.conflict || open.error) && !open.saving ? " unsaved" : ""}`}>
              {status}
            </span>
          )}
          {canOpenInIdea && (
            <Tooltip label="Open this file in IntelliJ IDEA, at the cursor's line">
              <button type="button" className="btn btn-ghost files-idea" disabled={opening} onClick={() => void openInIdea()}>
                <ExternalLink size={14} aria-hidden="true" /> Open in IntelliJ
              </button>
            </Tooltip>
          )}
        </div>
      </header>
      {open?.conflict && (
        <div className="files-notice" role="alert">
          <span>This file changed on disk since it was opened. Your edits are not saved yet.</span>
          <button type="button" className="btn btn-secondary" onClick={() => void files.reload()}>
            Reload from disk
          </button>
          <button type="button" className="btn btn-danger" onClick={() => void files.save({ force: true })}>
            Save over it
          </button>
        </div>
      )}
      {open && !open.conflict && open.status === "ready" && open.error && (
        <div className="files-notice" role="alert">
          <span>{open.error}</span>
        </div>
      )}
      {!open || open.status === "loading" ? (
        <p className="empty files-empty">Opening…</p>
      ) : open.status === "error" ? (
        <p className="empty files-empty">
          {open.error}
          {(open.errorStatus === 413 || open.errorStatus === 415) && canOpenInIdea && " — it can still be opened in IntelliJ."}
        </p>
      ) : (
        <div
          ref={editorRoot}
          className="md-editor files-editor"
          // Esc in the text closes an open find bar before anything else hears it.
          onKeyDownCapture={(e) => {
            if (e.key !== "Escape" || !finding) return;
            if (!(e.target instanceof Element) || !e.target.closest(".md-source, .md-preview")) return;
            e.preventDefault();
            e.stopPropagation();
            closeFindToText();
          }}
        >
          {markdown && (
            <div className="md-toolbar">
              <div className="md-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!previewing}
                  className={previewing ? "" : "active"}
                  onClick={() => pick("write")}
                >
                  Write
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewing}
                  className={previewing ? "active" : ""}
                  onClick={() => pick("preview")}
                >
                  Preview
                </button>
              </div>
            </div>
          )}
          <FindBar
            find={find}
            count={previewing ? previewMatches : sourceMatches}
            onClose={closeFindToText}
          />
          {previewing ? (
            <MarkdownPreview path={path} text={open.content} links={links} pane={previewPane} />
          ) : (
            <CodeEditor
              path={path}
              value={open.content}
              onChange={(text) => files.edit(text)}
              onSave={() => void files.save()}
              onCaretLine={(n) => {
                line.current = n;
              }}
              caret={caret}
              find={finding}
              goto={state.goto?.path === path ? state.goto : null}
              onWentTo={(seq) => files.wentTo(seq)}
            />
          )}
        </div>
      )}
    </>
  );
}

/**
 * A markdown file rendered as the page Preview renders a page. A link or an
 * image naming another file of the repository is that file: a link opens it
 * on the tab, an image is loaded from the repository.
 */
function MarkdownPreview({
  path,
  text,
  links,
  pane,
}: {
  path: string;
  text: string;
  links?: FilesLinks;
  /** The rendered text's element, for the find bar to search. */
  pane?: RefObject<HTMLDivElement | null>;
}) {
  const hrefOf = links?.hrefOf;
  const rendered = useMemo(
    () =>
      renderMarkdown(text, {
        // A README's own HTML — a centred logo, <details>, <kbd> — as GitHub shows it.
        html: true,
        url: (written, kind) =>
          previewUrl(
            path,
            written,
            kind,
            hrefOf && ((target) => hrefOf({ path: target })),
            (target) => filesApi(`/image?path=${encodeURIComponent(target)}`),
          ),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a tab's urls are the same from render to render
    [path, text, hrefOf],
  );
  // A link to a file of the repository opens it here, not in a new window
  // — unless a modifier key asks for one; a `#heading` link scrolls to it.
  const follow = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as Element).closest?.("a");
    const href = a?.getAttribute("href");
    if (href?.startsWith("#")) {
      // A table of contents: the heading it names, in this file.
      e.preventDefault();
      const heading = headingFor(href, e.currentTarget.querySelectorAll("h1, h2, h3, h4, h5, h6"));
      heading?.scrollIntoView({ block: "start" });
      return;
    }
    if (!links || !href || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) return;
    const target = links.match(url.pathname);
    if (!target || target.path === null) return;
    e.preventDefault();
    links.open(target);
  };
  return (
    <div ref={pane} className="md-preview files-preview" onClick={follow}>
      {rendered ?? <p className="md-empty">Nothing to preview.</p>}
    </div>
  );
}
