// The images in a Markdown text as the editor finds and repoints them
// (src/frontend/markdown.tsx): what an image tool stands on (specs/app/
// plugins.feature.md "A plugin adds a tool for the images in a text"). The
// first tool to do so draws diagrams, and those are the images here.
import { describe, expect, test } from "bun:test";
import { imageAt, imageAtOffset, imageRefs, setImageSrc } from "../src/frontend/markdown";

// The toolbar's diagram button acts on the link the caret is in, so what
// counts as "in" one matters.
describe("the image under the caret", () => {
  const LINK = "![flow.excalidraw](/api/images/flow-excalidraw-1a2b3c4d.svg)";
  const BODY = `ab\n\n${LINK}\n\ncd`;
  const START = BODY.indexOf("!");
  const END = START + LINK.length;

  test("is found from anywhere inside the link, both ends included", () => {
    for (const at of [START, START + 1, START + 20, END - 1, END]) {
      const hit = imageAt(BODY, at);
      expect(hit?.index).toBe(0);
      expect(hit?.ref.src).toBe("/api/images/flow-excalidraw-1a2b3c4d.svg");
    }
  });

  test("is nothing when the caret is in ordinary text", () => {
    expect(imageAt(BODY, 0)).toBeNull();
    expect(imageAt(BODY, START - 1)).toBeNull();
    expect(imageAt(BODY, END + 1)).toBeNull();
    expect(imageAt(BODY, BODY.length)).toBeNull();
  });

  test("gives the index the rest of the editing works in", () => {
    const two = `${LINK} ${LINK}`;
    expect(imageAt(two, 1)?.index).toBe(0);
    expect(imageAt(two, LINK.length + 2)?.index).toBe(1);
  });

  test("finds an <img> tag the same way", () => {
    const tag = '<img src="/api/images/flow-excalidraw-1a2b3c4d.svg" alt="flow.excalidraw">';
    expect(imageAt(tag, 5)?.ref.alt).toBe("flow.excalidraw");
    expect(imageAt(`x ${tag}`, 0)).toBeNull();
  });

  test("reads a CRLF source at the offsets the editor works in", () => {
    // The editor's own offsets are LF, as imageRefs and setImageSrc are.
    const crlf = `ab\r\n\r\n${LINK}`;
    expect(imageAt(crlf, "ab\n\n".length + 1)?.index).toBe(0);
  });

  // The editor parses once per edit and looks up on every caret move; the
  // two halves must agree.
  test("is the same answer whether the refs are parsed here or passed in", () => {
    const refs = imageRefs(BODY);
    for (const at of [0, START, START + 9, END, END + 3, BODY.length]) {
      expect(imageAtOffset(refs, at)).toEqual(imageAt(BODY, at));
    }
  });
});

// The saved diagram replaces the one it was opened from, in place, keeping
// the size that image was given.
describe("saving over the diagram in the text", () => {
  const OLD = "/api/images/flow-excalidraw-11111111.svg";
  const NEW = "/api/images/flow-excalidraw-22222222.svg";

  test("repoints the nth image, leaving the rest of the text alone", () => {
    const body = `Before\n\n![flow.excalidraw](${OLD})\n\nAfter`;
    expect(setImageSrc(body, 0, NEW, "flow.excalidraw")).toBe(
      `Before\n\n![flow.excalidraw](${NEW})\n\nAfter`,
    );
  });

  test("repoints only that one when the text holds several", () => {
    const body = `![a.excalidraw](${OLD}) ![shot](/api/images/shot-1a2b3c4d.png) ![b.excalidraw](${OLD})`;
    expect(setImageSrc(body, 2, NEW, "b.excalidraw")).toBe(
      `![a.excalidraw](${OLD}) ![shot](/api/images/shot-1a2b3c4d.png) ![b.excalidraw](${NEW})`,
    );
  });

  test("keeps a width the image was given, as the tag it was written in", () => {
    const body = `<img src="${OLD}" alt="flow.excalidraw" width="320">`;
    expect(setImageSrc(body, 0, NEW, "flow.excalidraw")).toBe(
      `<img src="${NEW}" alt="flow.excalidraw" width="320">`,
    );
  });

  test("changes nothing when that image is no longer there", () => {
    const body = "Nothing to see";
    expect(setImageSrc(body, 0, NEW, "flow.excalidraw")).toBe(body);
  });
});
