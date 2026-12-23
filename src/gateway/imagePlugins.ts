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

import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { version as appVersion } from "../../package.json";
import { readPluginFolder } from "../plugins/host/sources";
import { unzipInto } from "../plugins/host/zip";

export interface ImagePlugin {
  id: string;
  version: string;
  /** The commit of SpecDriven/plugins the zip is taken at. */
  commit: string;
  sha256: string;
}

export const IMAGE_PLUGINS: readonly ImagePlugin[] = [
  {
    id: "excalidraw",
    version: "1.0.0",
    commit: "d77adab57040b51aaaa2c5e0637c4454db34bbf1",
    sha256: "a321cc8367f52379a7169a74c8a213c8d2b0fb48727acdc861e3ebb4705aa357",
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
    if (manifest!.host || manifest!.src?.host) throw new Error(`${name} has a server half, which a hosted worker does not run`);
    console.log(`${name} is in ${target}`);
  }
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: bun src/gateway/imagePlugins.ts <folder>");
    process.exit(2);
  }
  await installImagePlugins(resolve(dir));
}
