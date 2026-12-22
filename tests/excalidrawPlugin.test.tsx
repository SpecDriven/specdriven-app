// specs/editor/excalidraw-support.feature.md "Create new Excalidraw diagram":
// Excalidraw is a built-in plugin (src/plugins/builtin/excalidraw), on in a
// folder until switched off in Settings → Plugins. On, every editable
// Markdown editor's toolbar shows the diagram button that opens the pane;
// off, the editor is the plain one. A read-only body has nothing to draw
// into. The place it plugs into is tested in tests/imageTools.test.tsx.
//
// "Edit Excalidraw diagram": the plugin puts a button on each diagram
// already in the text, in the editable Preview, that reopens it in the pane.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { client, syncClientPlugins } from "../src/plugins/client/loader";
import { MarkdownEditor } from "../src/frontend/MarkdownEditor";
import { builtinManifests } from "../src/plugins/builtin/manifests";
import excalidraw from "../src/plugins/builtin/excalidraw/client";

// Built-ins another test file mounted stay mounted in this process; start
// from none, so on and off are this file's to say.
beforeAll(() => syncClientPlugins([]));

let switchOff: (() => Promise<void>) | null = null;

/** Switched on: the plugin's browser half mounted, as the loader does it. */
async function switchOn() {
  const scope = client.plugin(excalidraw);
  await scope.ready;
  switchOff = () => scope.dispose();
}

afterEach(async () => {
  await switchOff?.();
  switchOff = null;
});

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const BUTTON = 'aria-label="Excalidraw diagram"';

describe("the Excalidraw plugin", () => {
  test("is on in every folder that has not switched it off", () => {
    expect(builtinManifests.find((m) => m.id === "excalidraw")).toMatchObject({
      defaultEnabled: true,
      autoEnable: true,
    });
  });

  test("takes its buttons away when it is switched off", async () => {
    await switchOn();
    const el = <MarkdownEditor value="" onChange={() => {}} />;
    expect(html(el)).toContain(BUTTON);
    await switchOff!();
    switchOff = null;
    expect(html(el)).not.toContain(BUTTON);
  });
});

describe("the editor toolbar", () => {
  test("has no diagram button while the plugin is off", () => {
    expect(html(<MarkdownEditor value="" onChange={() => {}} />)).not.toContain(BUTTON);
  });

  test("shows the diagram button once the plugin is on", async () => {
    await switchOn();
    const markup = html(<MarkdownEditor value="" onChange={() => {}} />);
    expect(markup).toContain(BUTTON);
    // The pane itself is closed — and its library unloaded — until clicked.
    expect(markup).not.toContain("excalidraw-dialog");
  });

  test("never offers it on a read-only body", async () => {
    await switchOn();
    expect(html(<MarkdownEditor value="x" onChange={() => {}} readOnly />)).not.toContain(BUTTON);
  });
});

describe("a diagram already in the text", () => {
  const DIAGRAM = "![flow.excalidraw](/api/images/flow-excalidraw-1a2b3c4d.svg)";
  const SHOT = "![shot](/api/images/shot-1a2b3c4d.png)";
  const EDIT = 'aria-label="Edit diagram &quot;flow.excalidraw&quot;"';
  const preview = (value: string) =>
    html(<MarkdownEditor value={value} onChange={() => {}} initialTab="preview" />);

  test("carries an edit button in the editable preview once the plugin is on", async () => {
    await switchOn();
    const markup = preview(DIAGRAM);
    expect(markup).toContain(EDIT);
    expect(markup).toContain('class="md-img-edit"');
  });

  test("carries none while the plugin is off", () => {
    expect(preview(DIAGRAM)).not.toContain("md-img-edit");
  });

  test("carries none on a published (read-only) body", async () => {
    await switchOn();
    expect(html(<MarkdownEditor value={DIAGRAM} onChange={() => {}} readOnly />)).not.toContain(
      "md-img-edit",
    );
  });

  test("is the only image offered it — an ordinary one is just an image", async () => {
    await switchOn();
    const markup = preview(`${SHOT}\n\n${DIAGRAM}`);
    expect(markup).toContain(EDIT);
    expect(markup).not.toContain('aria-label="Edit diagram &quot;shot&quot;"');
  });
});

// specs/image-editor-markup.feature.md: from the same plugin, every other
// image stored in the data repo carries a button that opens it for markup —
// in the editable Preview, and in the toolbar with the caret in its link.
describe("an image to mark up", () => {
  const SHOT = "![shot](/api/images/shot-1a2b3c4d.png)";
  const DIAGRAM = "![flow.excalidraw](/api/images/flow-excalidraw-1a2b3c4d.svg)";
  const MARK_UP = 'aria-label="Mark up image &quot;shot&quot;"';
  const preview = (value: string) =>
    html(<MarkdownEditor value={value} onChange={() => {}} initialTab="preview" />);
  const write = (value: string) => html(<MarkdownEditor value={value} onChange={() => {}} />);

  test("carries a markup button in the editable preview once the plugin is on", async () => {
    await switchOn();
    const markup = preview(SHOT);
    expect(markup).toContain(MARK_UP);
    expect(markup).toContain('class="md-img-edit"');
  });

  test("carries none while the plugin is off", () => {
    expect(preview(SHOT)).not.toContain("Mark up image");
  });

  test("carries none on a published (read-only) body", async () => {
    await switchOn();
    expect(html(<MarkdownEditor value={SHOT} onChange={() => {}} readOnly />)).not.toContain(
      "Mark up image",
    );
  });

  test("is never a diagram, nor an image from elsewhere", async () => {
    await switchOn();
    const markup = preview(`${DIAGRAM}\n\n![web](https://example.com/web.png)`);
    expect(markup).toContain('aria-label="Edit diagram &quot;flow.excalidraw&quot;"');
    expect(markup).not.toContain("Mark up image");
  });

  test("is offered by the toolbar with the caret in its link", async () => {
    await switchOn();
    expect(write(`${SHOT}\n`)).toContain(MARK_UP);
    expect(write(`Given a policy\n\n${SHOT}\n`)).not.toContain("Mark up image");
    expect(write(`${DIAGRAM}\n`)).not.toContain("Mark up image");
  });

  test("is not offered by the toolbar while the plugin is off", () => {
    expect(write(`${SHOT}\n`)).not.toContain("Mark up image");
  });
});

// The toolbar's one diagram button does whichever the caret asks for. The
// caret moving is a DOM interaction; what the button becomes is decided by
// imageAt + isDiagram, covered in tests/excalidrawDiagram.test.ts. Here: the
// caret as the editor opens, at the start of the body.
describe("the toolbar's diagram button", () => {
  const write = (value: string) => html(<MarkdownEditor value={value} onChange={() => {}} />);

  test("draws a new diagram with the caret in ordinary text", async () => {
    await switchOn();
    const markup = write("Given a policy\n");
    expect(markup).toContain(BUTTON);
    expect(markup).not.toContain("Edit diagram");
  });

  test("edits the diagram the caret is in, naming it", async () => {
    await switchOn();
    const markup = write("![flow.excalidraw](/api/images/flow-excalidraw-1a2b3c4d.svg)\n");
    expect(markup).toContain('aria-label="Edit diagram &quot;flow&quot;"');
    expect(markup).not.toContain(BUTTON);
  });

  test("draws a new one when the caret is in an ordinary image", async () => {
    await switchOn();
    expect(write("![shot](/api/images/shot-1a2b3c4d.png)\n")).toContain(BUTTON);
  });

  test("is absent altogether while the plugin is off", () => {
    const markup = write("![flow.excalidraw](/api/images/flow-excalidraw-1a2b3c4d.svg)\n");
    expect(markup).not.toContain(BUTTON);
    expect(markup).not.toContain("Edit diagram");
  });
});

// "Import Excalidraw file": with the plugin on, the image picker takes
// `.excalidraw` files too — one picked opens the pane on it. Off, the picker
// is the plain image picker it was.
describe("the image picker", () => {
  const accept = (markup: string) => markup.match(/type="file"[^>]*accept="([^"]*)"/)?.[1];

  test("offers .excalidraw files once the plugin is on", async () => {
    await switchOn();
    expect(accept(html(<MarkdownEditor value="" onChange={() => {}} />))).toBe(
      "image/*,.excalidraw",
    );
  });

  test("takes only images while it is off", () => {
    expect(accept(html(<MarkdownEditor value="" onChange={() => {}} />))).toBe("image/*");
  });
});
