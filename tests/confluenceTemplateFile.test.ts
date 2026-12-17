// Automates specs/external-links/confluence-wiki.feature.md "The page's
// layout is a template, edited in Settings": the data repo's own template as
// a file in its `.specdriven/`, absent while the repo follows the built-in
// one.

import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFLUENCE_TEMPLATE } from "../src/plugins/builtin/confluence/server/template";
import {
  CONFLUENCE_TEMPLATE_FILE,
  publishTemplate,
  readConfluenceTemplate,
  writeConfluenceTemplate,
} from "../src/plugins/builtin/confluence/server/templateFile";

const OWN = "<h1>{{feature}}</h1>\n{{#scenarios}}\n<h2>{{name}}</h2>\n{{body}}\n{{/scenarios}}";

let dir: string;
const path = () => join(dir, CONFLUENCE_TEMPLATE_FILE);
const onDisk = async () => ((await Bun.file(path()).exists()) ? await Bun.file(path()).text() : null);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specdriven-confluence-template-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("the template lives in the data repo's .specdriven folder", () => {
  expect(CONFLUENCE_TEMPLATE_FILE).toBe(".specdriven/confluence-page-template.xhtml");
});

test("with no file, or an empty one, the data repo follows the built-in template", async () => {
  const builtIn = { file: CONFLUENCE_TEMPLATE_FILE, template: DEFAULT_CONFLUENCE_TEMPLATE, isDefault: true };
  expect(await readConfluenceTemplate(dir)).toEqual(builtIn);
  await mkdir(join(dir, ".specdriven"), { recursive: true });
  await writeFile(path(), "\n  \n");
  expect(await readConfluenceTemplate(dir)).toEqual(builtIn);
  expect(await publishTemplate(dir)).toEqual({ template: DEFAULT_CONFLUENCE_TEMPLATE });
});

test("a template of the repo's own is written tidied, into a folder made for it, and read back", async () => {
  const saved = await writeConfluenceTemplate(dir, `\r\n${OWN.replaceAll("\n", "\r\n")}\r\n\r\n`);
  expect(saved).toEqual({ file: CONFLUENCE_TEMPLATE_FILE, template: OWN, isDefault: false });
  expect(await onDisk()).toBe(`${OWN}\n`);
  expect(await readConfluenceTemplate(dir)).toEqual(saved);
  expect(await publishTemplate(dir)).toEqual({ template: OWN });
});

test("writing the built-in template removes the repo's own file, and a missing one is no error", async () => {
  await writeConfluenceTemplate(dir, OWN);
  expect((await writeConfluenceTemplate(dir, `${DEFAULT_CONFLUENCE_TEMPLATE}\n`)).isDefault).toBe(true);
  expect(await onDisk()).toBeNull();
  expect((await writeConfluenceTemplate(dir, "")).isDefault).toBe(true);
});

test("a template with a problem is never written", async () => {
  await writeConfluenceTemplate(dir, OWN);
  await expect(writeConfluenceTemplate(dir, "<h1>{{feature}}")).rejects.toThrow("Line 1: <h1> is never closed");
  expect(await onDisk()).toBe(`${OWN}\n`);
});

test("a file edited by hand into a problem reads with it, and is no template to publish with", async () => {
  await mkdir(join(dir, ".specdriven"), { recursive: true });
  await writeFile(path(), "<p>ok</p>\n{{author}}\n");
  expect(await readConfluenceTemplate(dir)).toEqual({
    file: CONFLUENCE_TEMPLATE_FILE,
    template: "<p>ok</p>\n{{author}}",
    isDefault: false,
    problem: "Line 2: {{author}} is not a placeholder",
  });
  const refused = await publishTemplate(dir);
  expect("error" in refused && refused.error).toContain("has a problem — Line 2: {{author}} is not a placeholder. Fix it in Settings → Confluence");
});
