// specs/image-editor-markup.feature.md "The tools never cover the image":
// Excalidraw floats its tools over its canvas, and in the markup pane its
// shape properties panel sat on the image's left edge. The pane now gives
// the canvas a frame — a column and a strip the tools are moved out into —
// and opens with the whole image fitted into what is left.
//
// The frame is CSS written against Excalidraw's own class names, lengths and
// layout switch, none of which it promises to keep. So these read both
// stylesheets, and the library's constants, and check that the two still
// agree: an Excalidraw upgrade that widens the panel, renames a tool or
// moves its phone-layout width fails here rather than in front of an image.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FIT_MARGIN, fitToCanvas } from "../src/plugins/builtin/excalidraw/ui/markup";

const EXCALIDRAW = join(import.meta.dir, "../node_modules/@excalidraw/excalidraw/dist");

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const OURS = strip(readFileSync(join(import.meta.dir, "../src/frontend/index.css"), "utf8"));
const THEIRS = strip(readFileSync(join(EXCALIDRAW, "prod/index.css"), "utf8"));
const PANE = readFileSync(join(import.meta.dir, "../src/plugins/builtin/excalidraw/ui/MarkupPane.tsx"), "utf8");

/** The declarations of every rule whose selector list holds `selector`, later rules winning. */
function declarations(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = rule.exec(css))) {
    if (!m[1]!.split(",").some((s) => s.trim() === selector)) continue;
    for (const decl of m[2]!.split(";")) {
      const at = decl.indexOf(":");
      if (at > 0) out[decl.slice(0, at).trim()] = decl.slice(at + 1).trim();
    }
  }
  return out;
}

/** A length in px, at the 16px rem both stylesheets are written for. */
function px(length: string): number {
  const m = /^(-?[\d.]+)(rem|px)$/.exec(length.trim());
  if (!m) throw new Error(`not a length: ${length}`);
  return Number(m[1]) * (m[2] === "rem" ? 16 : 1);
}

/** One of Excalidraw's layout constants, from the code it ships. */
function constant(name: string): number {
  for (const file of readdirSync(join(EXCALIDRAW, "dev"))) {
    if (!file.endsWith(".js")) continue;
    const m = new RegExp(`\\b${name} = ([\\d.e]+);`).exec(readFileSync(join(EXCALIDRAW, "dev", file), "utf8"));
    if (m) return Number(m[1]);
  }
  throw new Error(`Excalidraw no longer has ${name}`);
}

const frame = declarations(OURS, ".markup-frame");
const column = px(frame["--markup-left"]!);
const stripAbove = px(frame["--markup-top"]!);

/** The image's box on the canvas, in canvas pixels, under a view. */
function onCanvas(image: { width: number; height: number }, canvas: { width: number; height: number }) {
  const { zoom, scrollX, scrollY } = fitToCanvas(image, canvas);
  const left = scrollX * zoom;
  const top = scrollY * zoom;
  return {
    zoom,
    left,
    top,
    right: canvas.width - (left + image.width * zoom),
    bottom: canvas.height - (top + image.height * zoom),
  };
}

describe("the image as the markup pane opens on it", () => {
  test("is whole and centred, a wide one reaching the margin at its sides", () => {
    const box = onCanvas({ width: 1600, height: 900 }, { width: 750, height: 568 });
    expect(box.left).toBeCloseTo(FIT_MARGIN);
    expect(box.right).toBeCloseTo(FIT_MARGIN);
    expect(box.top).toBeCloseTo(box.bottom);
    expect(box.top).toBeGreaterThan(FIT_MARGIN);
    expect(box.zoom).toBeCloseTo((750 - 2 * FIT_MARGIN) / 1600);
  });

  test("is whole and centred, a tall one reaching the margin above and below", () => {
    const box = onCanvas({ width: 700, height: 1400 }, { width: 750, height: 568 });
    expect(box.top).toBeCloseTo(FIT_MARGIN);
    expect(box.bottom).toBeCloseTo(FIT_MARGIN);
    expect(box.left).toBeCloseTo(box.right);
    expect(box.left).toBeGreaterThan(FIT_MARGIN);
  });

  test("is never shown larger than its own pixels", () => {
    const box = onCanvas({ width: 120, height: 80 }, { width: 750, height: 568 });
    expect(box.zoom).toBe(1);
    expect(box.left).toBeCloseTo((750 - 120) / 2);
    expect(box.top).toBeCloseTo((568 - 80) / 2);
  });

  test("stops at Excalidraw's smallest zoom in a canvas with no room for it", () => {
    expect(fitToCanvas({ width: 4000, height: 3000 }, { width: 20, height: 20 }).zoom).toBe(0.1);
    expect(fitToCanvas({ width: 4000, height: 3000 }, { width: 0, height: 0 }).zoom).toBe(0.1);
  });
});

describe("the frame around the markup canvas", () => {
  test("is what the pane puts its canvas in", () => {
    expect(PANE).toContain('className="excalidraw-body markup-body"');
    expect(PANE).toContain('className="markup-frame"');
    expect(declarations(OURS, ".markup-body").container).toBe("markup-body / size");
  });

  test("has a column that holds Excalidraw's properties panel and its margins", () => {
    const panel = declarations(THEIRS, ".excalidraw .App-menu__left");
    expect(panel.position).toBe("absolute");
    // The panel stands 1rem in from the column's edge, and 1rem off the canvas.
    expect(column).toBe(px(panel.width!) + 2 * 16);
  });

  test("is used only where the canvas inside it keeps Excalidraw's desktop layout", () => {
    // Excalidraw's phone layout: under 730px wide, or under 500px high while under 1000px wide.
    const narrow = constant("MQ_MAX_WIDTH_PORTRAIT");
    const short = constant("MQ_MAX_HEIGHT_LANDSCAPE");
    const wide = constant("MQ_MAX_WIDTH_LANDSCAPE");
    const query = /@container markup-body ([^{]+)\{/.exec(OURS)![1]!.trim();
    const rem = (n: number) => `${n / 16}rem`;
    expect(query).toBe(
      `(min-width: calc(${wide}px + ${rem(column)})) or ` +
        `((min-width: calc(${narrow}px + ${rem(column)})) and (min-height: calc(${short}px + ${rem(stripAbove)})))`,
    );
  });

  test("holds the canvas to the phone layout's width in a pane too small for the column", () => {
    const canvas = declarations(OURS, ".markup-frame .excalidraw.excalidraw-container");
    // The last rule wins in `declarations`: the one inside the container query.
    expect(canvas["max-width"]).toBe("none");
    const small = /\.markup-frame \.excalidraw\.excalidraw-container \{([^}]*)\}/.exec(OURS)![1]!;
    expect(small).toContain(`max-width: ${constant("MQ_MAX_WIDTH_PORTRAIT") - 1}px`);
    expect(small).toContain("overflow: visible");
  });

  test("moves only tools Excalidraw still has", () => {
    const moved = [
      ...OURS.matchAll(/\.markup-frame \.excalidraw(?:\.excalidraw--mobile)? (\.[\w-]+)/g),
    ].map((m) => m[1]!);
    expect(new Set(moved)).toEqual(
      new Set([
        ".FixedSideContainer_side_top",
        ".App-menu__left",
        ".HintViewer",
        ".layer-ui__wrapper__footer",
        ".layer-ui__wrapper__footer-right",
        ".mobile-misc-tools-container",
        ".App-bottom-bar",
      ]),
    );
    for (const tool of moved) expect(THEIRS).toContain(`.excalidraw ${tool}`);
    expect(THEIRS).toContain(".excalidraw--mobile.excalidraw");
  });
});
