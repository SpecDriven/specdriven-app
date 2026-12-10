// The spec folder as the specs MCP server reads and writes it
// (specs/agents/mcp-server-for-specs.feature.md "The answers follow the
// files"): the feature files and each folder's own files, read whole when
// the folder's fingerprint changes — one stat per file — and never again
// while it stands, so a call over an unchanged folder reads no file. Writes
// go to the feature file alone, whole, and the app takes them in as it takes
// any edit made on disk.
//
// Node APIs only, and nothing of the app's storage core: the desktop app
// runs the bundle as node, beside the app that owns the folder's documents.

import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import template from "../server/AGENTS.template.md" with { type: "text" };
import { CUSTOM_ATTRIBUTES_FILE, parseAttributeDefinitions } from "../server/customAttributes";
import { parseSettingsText } from "../server/settingsFormat";
import {
  FEATURE_ORDER_FILE,
  FOLDER_DISPLAY_NAME_FILE,
  FOLDER_ORDER_FILE,
  LEGACY_FOLDER_DISPLAY_NAME_FILE,
  SPECS_FOLDER,
  isFeatureFile,
  walk,
} from "../server/walk";
import { ToolError } from "./confluenceTools";
import { buildModel, type FolderMeta, type SpecModel } from "./specsModel";

/** The project's settings file in a spec folder, and the name it had before (src/server/members.ts). */
const PROJECT_SETTINGS_FILES = ["project-settings.yaml", "project-settings.json"] as const;

/** A folder's own files, beside its features. */
const FOLDER_FILES = [FOLDER_DISPLAY_NAME_FILE, LEGACY_FOLDER_DISPLAY_NAME_FILE, FOLDER_ORDER_FILE, FEATURE_ORDER_FILE] as const;

/** Whether a folder is a spec folder: it holds a `specs` folder of its own, not a link to one. */
export async function isSpecFolder(dir: string): Promise<boolean> {
  try {
    return (await lstat(join(dir, SPECS_FOLDER))).isDirectory();
  } catch {
    return false;
  }
}

/** A file's lines, trimmed, blank and repeated ones dropped. */
function listed(text: string | null): string[] {
  const out: string[] = [];
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !out.includes(line)) out.push(line);
  }
  return out;
}

export class SpecsStore {
  /** The spec folder, absolute; null when the server was started without one. */
  readonly dir: string | null;
  /** How many files have been read so far: an unchanged folder adds none. */
  reads = 0;
  private cached: { fingerprint: string; model: SpecModel } | null = null;

  constructor(dir: string | null | undefined) {
    this.dir = dir ? resolve(dir) : null;
  }

  /** The folder's own name: what its links name first. */
  get name(): string {
    return this.dir ? basename(this.dir) : "";
  }

  /** The folder, or the refusal that says in so many words why there is none. */
  private async folder(): Promise<string> {
    if (!this.dir) {
      throw new ToolError("No spec folder was named. Start the server with the folder's path: bun src/mcp/specs.ts <spec folder>.");
    }
    if (!(await isSpecFolder(this.dir))) {
      throw new ToolError(`${this.dir} is not a spec folder: it has no ${SPECS_FOLDER}/ folder of feature files. Name the folder that holds ${SPECS_FOLDER}/.`);
    }
    return this.dir;
  }

  private async read(path: string): Promise<string | null> {
    try {
      const text = await readFile(path, "utf8");
      this.reads++;
      return text;
    } catch {
      return null;
    }
  }

  /** The folder's model, rebuilt only when a file of it changed. */
  async model(): Promise<SpecModel> {
    const dir = await this.folder();
    const { files, folders } = await walk(dir);
    files.sort();
    const paths = [SPECS_FOLDER, ...folders.sort()];
    const watched = [...files, ...paths.flatMap((p) => FOLDER_FILES.map((f) => `${p}/${f}`))];
    const stats = await Promise.all(
      watched.map(async (f) => {
        try {
          const s = await stat(join(dir, f));
          return `${f}:${s.mtimeMs}:${s.size}`;
        } catch {
          return isFeatureFile(f) ? `${f}:gone` : "";
        }
      }),
    );
    const fingerprint = [...paths, ...stats.filter(Boolean)].join("|");
    if (this.cached?.fingerprint === fingerprint) return this.cached.model;

    const meta = new Map<string, FolderMeta>();
    for (const path of paths) {
      const at = (file: string) => this.read(join(dir, path, file));
      const named = listed((await at(FOLDER_DISPLAY_NAME_FILE)) ?? (await at(LEGACY_FOLDER_DISPLAY_NAME_FILE)))[0];
      meta.set(path, {
        ...(named ? { displayName: named } : {}),
        folderOrder: listed(await at(FOLDER_ORDER_FILE)),
        featureOrder: listed(await at(FEATURE_ORDER_FILE)),
      });
    }
    const texts = await Promise.all(files.map(async (fileName) => ({ fileName, text: await this.read(join(dir, fileName)) })));
    const model = buildModel({
      name: this.name,
      // A file deleted between the walk and the read is not there.
      files: texts.filter((f): f is { fileName: string; text: string } => f.text !== null),
      folders: meta,
    });
    this.cached = { fingerprint, model };
    return model;
  }

  /**
   * The folder's rules for whoever writes in it: its `AGENTS.md` — the
   * app's template while it has none (specs/agents/agents-md.feature.md) —
   * the custom attribute keys it defines and its members' names.
   */
  async conventions(): Promise<string> {
    const dir = await this.folder();
    const entries = await readdir(dir).catch(() => [] as string[]);
    const own = entries.find((e) => e.toLowerCase() === "agents.md");
    const parts = [(own ? await this.read(join(dir, own)) : null)?.trim() || template.trim()];

    const definitions = parseAttributeDefinitions((await this.read(join(dir, CUSTOM_ATTRIBUTES_FILE))) ?? "").list;
    if (definitions.length) {
      parts.push(
        `## Custom attribute keys in this folder\n\n${definitions.map((d) => `- \`${d.pattern}\` — ${d.label}, on a ${d.scope.join(" or a ")}`).join("\n")}`,
      );
    }
    const members = await this.members();
    if (members.length) {
      parts.push(`## Members of this project\n\nThe names an \`**Assigned:**\` line may use:\n\n${members.map((m) => `- ${m}`).join("\n")}`);
    }
    return `${parts.join("\n\n")}\n`;
  }

  /** The members the folder's project settings name. */
  private async members(): Promise<string[]> {
    for (const file of PROJECT_SETTINGS_FILES) {
      const path = join(this.dir!, file);
      const text = await this.read(path);
      if (text === null) continue;
      try {
        const settings = parseSettingsText(text, path) as { members?: unknown } | null;
        const list = Array.isArray(settings?.members) ? settings.members : [];
        const names = list.map((m) => (typeof m === "string" ? m : typeof (m as { name?: unknown })?.name === "string" ? (m as { name: string }).name : ""));
        return [...new Set(names.map((n) => n.trim()).filter(Boolean))];
      } catch {
        return [];
      }
    }
    return [];
  }

  /** A feature file's path on disk, or the refusal a path outside the spec tree gets. */
  private async pathOf(fileName: string): Promise<string> {
    const dir = await this.folder();
    const safe = fileName.split("/").every((s) => s !== "" && s !== "." && s !== "..");
    if (!safe || !fileName.startsWith(`${SPECS_FOLDER}/`) || !isFeatureFile(fileName)) {
      throw new ToolError(`${fileName} is not a feature file under ${SPECS_FOLDER}/.`);
    }
    return join(dir, fileName);
  }

  /** A feature file's text as it stands, or null without one. */
  async text(fileName: string): Promise<string | null> {
    return this.read(await this.pathOf(fileName));
  }

  /** Write a feature file whole: beside it first, then in its place, so no reader meets half of it. */
  async write(fileName: string, text: string): Promise<void> {
    const path = await this.pathOf(fileName);
    await mkdir(dirname(path), { recursive: true });
    const beside = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
    await writeFile(beside, text, "utf8");
    await rename(beside, path);
  }

  /** A feature file as git last committed it; null when there is no such copy, or no git. */
  async committed(fileName: string): Promise<string | null> {
    await this.pathOf(fileName);
    return new Promise((done) => {
      execFile(
        "git",
        ["-C", this.dir!, "show", `HEAD:${fileName}`],
        { encoding: "utf8", timeout: 10_000, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout) => done(error ? null : stdout),
      );
    });
  }
}
