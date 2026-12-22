// Excalidraw's browser half (specs/editor/excalidraw-support.feature.md,
// specs/image-editor-markup.feature.md): two tools for the images in a
// Markdown text. The diagram tool draws a new one, edits one already in the
// text and opens a `.excalidraw` file; the markup tool draws boxes and
// arrows over any other image stored in the data folder. The editor uploads
// what they hand back (src/plugins/client/imageTools.ts).

import { Suspense, lazy, useMemo, type ReactNode } from "react";
import { PencilRuler, SquarePen } from "lucide-react";
import type { Context, ImageTool, ImageToolPaneProps, Plugin } from "../../sdk/client";
import { manifest } from "./manifest";
import { diagramName, isDiagram, isExcalidrawFile } from "./ui/diagram";
import { canMarkUp } from "./ui/markup";

// Loaded lazily, so a bundler that splits can keep the library out of the
// main bundle until something is drawn.
const ExcalidrawPane = lazy(() => import("./ui/ExcalidrawPane").then((m) => ({ default: m.ExcalidrawPane })));
const MarkupPane = lazy(() => import("./ui/MarkupPane").then((m) => ({ default: m.MarkupPane })));

function WhileLoading({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="dialog-backdrop">
          <div className="dialog">Loading Excalidraw…</div>
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

function DiagramToolPane({ open, onSave, onCancel }: ImageToolPaneProps) {
  // One object while the pane is open: a new one makes it read the diagram
  // again, over whatever was drawn since.
  const edit = useMemo(
    () =>
      open.mode === "edit"
        ? { url: open.image.src, name: diagramName(open.image.alt, open.image.src) }
        : undefined,
    [open],
  );
  return (
    <WhileLoading>
      <ExcalidrawPane
        edit={edit}
        importFile={open.mode === "new" ? open.file : undefined}
        // Under the file's name, which carries the diagram's: renamed in
        // the pane, the link is renamed too.
        onInsert={(file) => onSave({ file })}
        onCancel={onCancel}
      />
    </WhileLoading>
  );
}

function MarkupToolPane({ open, onSave, onCancel }: ImageToolPaneProps) {
  if (open.mode !== "edit") return null;
  const { alt, src } = open.image;
  return (
    <WhileLoading>
      <MarkupPane
        src={src}
        alt={alt}
        // The image keeps its alt: it is the same picture, marked up.
        onSave={(result) => onSave("file" in result ? { file: result.file, alt } : result)}
        onCancel={onCancel}
      />
    </WhileLoading>
  );
}

const diagramTool: ImageTool = {
  id: "excalidraw-diagram",
  order: 10,
  Icon: PencilRuler,
  create: "Excalidraw diagram",
  files: { accept: ".excalidraw", opens: isExcalidrawFile },
  offer: ({ alt, src }) =>
    isDiagram(alt, src)
      ? {
          toolbar: `Edit diagram "${diagramName(alt, src)}"`,
          label: alt ? `Edit diagram "${alt}"` : "Edit diagram",
          title: "Edit this diagram in Excalidraw",
        }
      : null,
  Pane: DiagramToolPane,
};

const markupTool: ImageTool = {
  id: "excalidraw-markup",
  order: 20,
  Icon: SquarePen,
  offer: ({ alt, src }) => {
    if (!canMarkUp(alt, src)) return null;
    const label = alt ? `Mark up image "${alt}"` : "Mark up image";
    return { toolbar: label, label, title: "Mark up this image" };
  },
  Pane: MarkupToolPane,
};

const plugin: Plugin<Context> = {
  name: manifest.id,
  inject: ["imageTools"],
  apply(ctx) {
    for (const tool of [diagramTool, markupTool]) {
      ctx.effect(() => ctx.need("imageTools").add(tool));
    }
  },
};

export default plugin;
