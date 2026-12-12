// The data repo's own Confluence page template
// (specs/external-links/confluence-wiki.feature.md "The page's layout is a
// template, edited in Settings"): one file in the data repo's `.specdriven/`,
//
//   .specdriven/confluence-page-template.xhtml
//
// which Settings → Confluence edits and every publish from the repo lays its
// page out by (./confluenceTemplate.ts). No file stands for the built-in
// template, so a repo that never changed it follows the app's. Saves land in
// the working tree only, like the agents' model lists (./agentModels.ts);
// the reload cron's sync stages, commits and pushes the file, so the team
// publishes with one layout.

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_CONFLUENCE_TEMPLATE, isDefaultTemplate, templateProblem, tidyTemplate } from "./confluenceTemplate";
import { readTextFile, writeTextFile } from "./fsx";

/** The template's file, relative to the data repo. */
export const CONFLUENCE_TEMPLATE_FILE = ".specdriven/confluence-page-template.xhtml";

/** The template a data repo publishes with, as Settings shows it. */
export interface ConfluenceTemplate {
  /** The file the repo's own template is kept in, relative to the repo. */
  file: string;
  /** The template: the repo's own, or the built-in one when it keeps none. */
  template: string;
  /** Whether that is the built-in one. */
  isDefault: boolean;
  /** What is wrong with the repo's own template — one edited by hand, say — when something is. */
  problem?: string;
}

/** The data repo's template: its own file's, or the built-in one when the file is missing or empty. */
export async function readConfluenceTemplate(dataDir: string): Promise<ConfluenceTemplate> {
  const text = await readTextFile(join(dataDir, CONFLUENCE_TEMPLATE_FILE));
  if (isDefaultTemplate(text)) {
    return { file: CONFLUENCE_TEMPLATE_FILE, template: DEFAULT_CONFLUENCE_TEMPLATE, isDefault: true };
  }
  const template = tidyTemplate(text!);
  const problem = templateProblem(template);
  return { file: CONFLUENCE_TEMPLATE_FILE, template, isDefault: false, ...(problem ? { problem } : {}) };
}

/**
 * Keep a template as the data repo's own, and answer what it now publishes
 * with. The built-in template, or nothing, removes the file — the repo is
 * back to following the app's. Throws on a template with a problem, which
 * is never written.
 */
export async function writeConfluenceTemplate(dataDir: string, text: string): Promise<ConfluenceTemplate> {
  const path = join(dataDir, CONFLUENCE_TEMPLATE_FILE);
  if (isDefaultTemplate(text)) {
    await rm(path, { force: true });
  } else {
    const template = tidyTemplate(text);
    const problem = templateProblem(template);
    if (problem) throw new Error(problem);
    await writeTextFile(path, `${template}\n`);
  }
  return readConfluenceTemplate(dataDir);
}

/**
 * The template to publish with, or why the repo's own cannot be used: a
 * publish is refused rather than laid out some other way than the repo
 * asks for.
 */
export async function publishTemplate(dataDir: string): Promise<{ template: string } | { error: string }> {
  const { template, problem } = await readConfluenceTemplate(dataDir);
  if (!problem) return { template };
  return {
    error: `The page template (${CONFLUENCE_TEMPLATE_FILE}) has a problem — ${problem}. Fix it in Settings → Confluence, or reset it to the default there.`,
  };
}
