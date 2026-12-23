// The Markdown editor's extension point for images (specs/app/plugins
// .feature.md "A plugin adds a tool for the images in a text"): a plugin's
// browser half registers a tool that makes an image, changes one already in
// the text, or both. The editor puts its button in the toolbar and on the
// images it takes, opens its pane, and does the rest itself — uploading what
// the pane hands back, putting it at the caret or over the image it came
// from. The `excalidraw` plugin of the SpecDriven/plugins index, with its
// diagrams and its image markup, is the first to use it.

import type { ComponentType } from "react";
import { Registry } from "./tabs";

/** An image in the text: `![alt](src)`, or an `<img>` with the same two. */
export interface ToolImage {
  alt: string;
  src: string;
}

/** What a pane is opened on: a new image — from a picked file, maybe — or one in the text. */
export type ImageToolOpen = { mode: "new"; file?: File } | { mode: "edit"; image: ToolImage };

/**
 * What a pane hands back. A file is uploaded and shown under `alt`, or its
 * own name without the extension. A url of an image stored already is
 * pointed at as it is, and the image in the text keeps its alt.
 */
export type ImageToolResult = { file: File; alt?: string } | { url: string };

export interface ImageToolPaneProps {
  /** The same object for as long as the pane is open. */
  open: ImageToolOpen;
  /** Close the pane and put the image in the text. */
  onSave(result: ImageToolResult): void;
  /** Close the pane, the text unchanged. */
  onCancel(): void;
}

/** How a tool offers to change one image. */
export interface ImageToolOffer {
  /** The toolbar button's label, while the caret is in the image's link. */
  toolbar: string;
  /** The accessible name of the button on the image in an editable Preview. */
  label: string;
  /** That button's tooltip. */
  title: string;
}

export interface ImageTool {
  id: string;
  /** Where its button sits among the other tools'; ties by registration. */
  order: number;
  Icon: ComponentType<{ size?: number; "aria-hidden"?: "true" }>;
  /** The toolbar button's label for a new image; absent, the tool only changes images. */
  create?: string;
  /** Files that are no image but the tool turns into one: the image picker offers them too. */
  files?: {
    /** For the picker's `accept`, and its tooltip: `.excalidraw`. */
    accept: string;
    opens(fileName: string): boolean;
  };
  /** Whether the tool takes an image in the text, and as what; called as the text is drawn, so cheap. */
  offer(image: ToolImage): ImageToolOffer | null;
  /** The pane, over the editor; may be lazy. */
  Pane: ComponentType<ImageToolPaneProps>;
}

/** The registered image tools, in order. */
export const imageTools = new Registry<ImageTool>((t) => t.order);

declare module "../kernel" {
  interface Services {
    imageTools: Registry<ImageTool>;
  }
}
