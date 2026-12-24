// The plugins the hosted image carries (docs/hosted-tenant-isolation.md
// "Plugins the image carries"). Dockerfile.hosted runs this as the image is
// built: each release below is downloaded, held against its checksum and
// unpacked into a folder of its own, which SPECDRIVEN_IMAGE_PLUGINS names for
// the workers (src/plugins/host/sources.ts imagePluginsHome).
//
// The versions are pinned, by commit and by checksum: a hosted worker never
// takes an update by itself, and what is in the image is what was reviewed
// here. To update one, copy its new release's version and sha256 from
// `plugins/<id>/release/releases.json` in SpecDriven/plugins, and a commit
// there that holds the zip.
//
// A plugin with a server half needs `serverHalf: true` as well: that code runs
// in every person's worker, with what a worker may do, so the row says that
// this release's was read for it. The ids go into the folder's own list
// (SERVER_HALVES_FILE), and a worker runs no other server half.

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { version as appVersion } from "../../package.json";
import { SERVER_HALVES_FILE, readPluginFolder } from "../plugins/host/sources";
import { unzipInto } from "../plugins/host/zip";

export interface ImagePlugin {
  id: string;
  version: string;
  /** The commit of SpecDriven/plugins the zip is taken at. */
  commit: string;
  sha256: string;
  /** This release has a server half, and it was reviewed to run in a worker. */
  serverHalf?: true;
}

export const IMAGE_PLUGINS: readonly ImagePlugin[] = [
  {
    id: "excalidraw",
    version: "1.0.0",
    commit: "d77adab57040b51aaaa2c5e0637c4454db34bbf1",
    sha256: "a321cc8367f52379a7169a74c8a213c8d2b0fb48727acdc861e3ebb4705aa357",
  },
  // Its server half is the app's own page folder, `pageFolderHost("roadmap")`,
  // and nothing else.
  {
    id: "roadmap",
    version: "1.0.0",
    commit: "0fa6e8c4e93a4a2b4452eb5b2f6130498a43fc85",
    sha256: "43626fd91ee2139f4e495b3c531000b48f027f150da04419eeb91a801c6865ea",
    serverHalf: true,
  },
  // Its server half is the app's own page folder, too, with a switch kept in
  // the plugin's own settings and the estimate of a task, which asks a model
  // through the app's AI service and answers 403 in a hosted worker.
  {
    id: "tasks",
    version: "1.0.0",
    commit: "0b540fa07c59907eb1dae7f945d19a4a5b2f239d",
    sha256: "57438ef93471d2c89e32e73ed3417940ed3f8d6931944be978012cdbec3f10c3",
    serverHalf: true,
  },
  // Its server half reads and writes the code repo's issues through the app's
  // own GitHub access (`readIssuesRepo`, `githubApi`), which picks the host
  // and the sign-in, and reads the images an issue embeds from the data folder.
  {
    id: "github-issues",
    version: "1.0.0",
    commit: "3e0b2ae541fe71374c64956ef057993da1218874",
    sha256: "01ad5c233c4d9063d64aa7d8ce54667177e401c69c18d2b651e412309dedf5a3",
    serverHalf: true,
  },
];

/** Where a pinned release is downloaded from. */
export function releaseUrl({ id, version, commit }: ImagePlugin): string {
  return `https://raw.githubusercontent.com/SpecDriven/plugins/${commit}/plugins/${id}/release/${id}-${version}.zip`;
}

/**
 * Put the plugins under `dir`, a folder each. Throws, and so fails the
 * image's build, for a release that cannot be had, is not the pinned one, or
 * that a worker would refuse — better here than on a person's page.
 */
export async function installImagePlugins(
  dir: string,
  plugins: readonly ImagePlugin[] = IMAGE_PLUGINS,
  get: (url: string) => Promise<Response> = (url) => fetch(url),
): Promise<void> {
  const serverHalves: string[] = [];
  for (const plugin of plugins) {
    const name = `${plugin.id} ${plugin.version}`;
    const url = releaseUrl(plugin);
    const res = await get(url);
    if (!res.ok) throw new Error(`${name} could not be downloaded: ${url} answered ${res.status}`);
    const zip = new Uint8Array(await res.arrayBuffer());
    const sum = createHash("sha256").update(zip).digest("hex");
    if (sum !== plugin.sha256) throw new Error(`${name} is not the pinned release: its sha256 is ${sum}, not ${plugin.sha256}`);
    const target = join(dir, plugin.id);
    await unzipInto(zip, target);
    const found = await readPluginFolder(target, "image", appVersion);
    if (!found || found.error) throw new Error(`${name} cannot be loaded: ${found?.error ?? "it has no package.json"}`);
    const { manifest } = found;
    if (manifest!.id !== plugin.id || manifest!.version !== plugin.version) {
      throw new Error(`${name} says it is ${manifest!.id} ${manifest!.version ?? "with no version"}`);
    }
    const hasServerHalf = !!(manifest!.host || manifest!.src?.host);
    if (hasServerHalf && !plugin.serverHalf) {
      throw new Error(`${name} has a server half, and its row does not say serverHalf: a worker would refuse it`);
    }
    if (plugin.serverHalf) {
      if (!manifest!.host) throw new Error(`${name} has no built server half, and its row says serverHalf`);
      serverHalves.push(plugin.id);
    }
    console.log(`${name} is in ${target}${plugin.serverHalf ? ", its server half allowed" : ""}`);
  }
  // Written even when it names none, and last: a build that failed allows nothing.
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, SERVER_HALVES_FILE), `${JSON.stringify(serverHalves)}\n`);
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: bun src/gateway/imagePlugins.ts <folder>");
    process.exit(2);
  }
  await installImagePlugins(resolve(dir));
}
