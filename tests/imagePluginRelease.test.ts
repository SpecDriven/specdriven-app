// The releases the hosted image takes in as it is built (src/gateway/
// imagePlugins.ts, specs/app/plugins.feature.md "The hosted app loads the
// plugins its image carries"): downloaded at a pinned commit, held against a
// pinned checksum, and refused — which stops the build — when anything about
// one is not as pinned. Driven with zips made here.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGE_PLUGINS, installImagePlugins, releaseUrl, type ImagePlugin } from "../src/gateway/imagePlugins";
import { retiredManifest } from "../src/plugins/builtin/manifests";
import { SERVER_HALVES_FILE } from "../src/plugins/host/sources";
import { zipEntries } from "../src/plugins/host/zip";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specdriven-image-release-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** A release's zip, and the pin that goes with it. */
function release(manifest: Record<string, unknown> = {}, pin: Partial<ImagePlugin> = {}) {
  const text = (value: string) => new TextEncoder().encode(value);
  const zip = zipEntries([
    {
      path: "package.json",
      data: text(
        JSON.stringify({
          name: "drawing",
          version: "1.0.0",
          specdriven: { id: "drawing", api: "1", displayName: "Drawing", client: "./dist/client.js", ...manifest },
        }),
      ),
    },
    { path: "dist/client.js", data: text(`export default { name: "drawing", apply() {} };`) },
  ]);
  const plugin: ImagePlugin = {
    id: "drawing",
    version: "1.0.0",
    commit: "c0ffee",
    sha256: createHash("sha256").update(zip).digest("hex"),
    ...pin,
  };
  return { plugin, get: async () => new Response(zip as Uint8Array<ArrayBuffer>) };
}

test("a pinned release is downloaded at its commit and unpacked into a folder of its own", async () => {
  const { plugin, get } = release();
  const asked: string[] = [];
  await installImagePlugins(dir, [plugin], async (url) => {
    asked.push(url);
    return get();
  });
  expect(asked).toEqual([
    "https://raw.githubusercontent.com/SpecDriven/plugins/c0ffee/plugins/drawing/release/drawing-1.0.0.zip",
  ]);
  expect((await readdir(join(dir, "drawing"))).sort()).toEqual(["dist", "package.json"]);
});

test("a release that is not the pinned one stops the image's build, with nothing unpacked", async () => {
  const { plugin, get } = release({}, { sha256: "0".repeat(64) });
  await expect(installImagePlugins(dir, [plugin], get)).rejects.toThrow("drawing 1.0.0 is not the pinned release");
  expect(await readdir(dir)).toEqual([]);
  await expect(installImagePlugins(dir, [plugin], async () => new Response("", { status: 404 }))).rejects.toThrow("answered 404");
});

test("a release a worker would refuse stops the image's build", async () => {
  const refused: [Record<string, unknown>, Partial<ImagePlugin>, string][] = [
    [{ host: "./dist/host.js" }, {}, "has a server half"],
    [{ id: "other" }, {}, "says it is other 1.0.0"],
    [{}, { version: "1.0.1" }, "says it is drawing 1.0.0"],
    [{ minAppVersion: "999.0.0" }, {}, "needs SpecDriven 999.0.0 or newer"],
  ];
  for (const [manifest, pin, why] of refused) {
    const { plugin, get } = release(manifest, pin);
    await expect(installImagePlugins(dir, [plugin], get)).rejects.toThrow(why);
  }
});

test("the image takes them in where its workers look, and Excalidraw is one", async () => {
  const dockerfile = await readFile(join(import.meta.dir, "..", "Dockerfile.hosted"), "utf8");
  const folder = /SPECDRIVEN_IMAGE_PLUGINS=(\S+)/.exec(dockerfile)?.[1];
  // Under the app's folder: a confined worker reads nothing else of the image.
  expect(folder).toStartWith("/app/");
  expect(dockerfile).toContain(`RUN bun src/gateway/imagePlugins.ts ${folder}\n`);
  expect(IMAGE_PLUGINS.map((p) => p.id)).toEqual(["excalidraw", "roadmap", "tasks", "github-issues"]);
  // All but the drawings bring a server half.
  expect(IMAGE_PLUGINS.filter((p) => p.serverHalf).map((p) => p.id)).toEqual(["roadmap", "tasks", "github-issues"]);
  for (const plugin of IMAGE_PLUGINS) {
    expect(retiredManifest(plugin.id)?.autoInstall).toBeTruthy();
    expect(plugin.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(releaseUrl(plugin)).toMatch(/\/[0-9a-f]{40}\//);
  }
});

const listed = async () => JSON.parse(await readFile(join(dir, SERVER_HALVES_FILE), "utf8")) as string[];

test("a release whose row allows its server half is taken in, and named for the workers", async () => {
  const { plugin, get } = release({ host: "./dist/host.js" }, { serverHalf: true });
  await installImagePlugins(dir, [plugin], get);
  expect(await listed()).toEqual(["drawing"]);

  // A browser half alone is named by nobody.
  await rm(dir, { recursive: true, force: true });
  const plain = release();
  await installImagePlugins(dir, [plain.plugin], plain.get);
  expect(await listed()).toEqual([]);

  // The row and the release have to agree.
  const wrong = release({}, { serverHalf: true });
  await expect(installImagePlugins(dir, [wrong.plugin], wrong.get)).rejects.toThrow("has no built server half");
});
