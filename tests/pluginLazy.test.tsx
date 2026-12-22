// A plugin's on-demand parts (specs/app/plugins.feature.md "A plugin loads
// part of its browser half on demand"): named in the manifest, built beside
// the halves over the app's React — also for a library that `require`s it —
// served at the plugin's revision and fetched by `config.load`.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";
import * as jsxDevRuntime from "react/jsx-dev-runtime";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { handleApi } from "../src/server/api";
import { readOnlyAllows } from "../src/server/readOnlyMode";
import { runPluginCli } from "../src/plugins/cli";
import { syncClientPlugins } from "../src/plugins/client/loader";
import { setBuildDisabled } from "../src/plugins/host/build";
import { lazyUrl, pluginStates, rebuildPlugin, stopWatching, syncPlugins } from "../src/plugins/host/loader";
import { pluginBuildHome, pluginsHome } from "../src/plugins/host/sources";
import { unzip } from "../src/plugins/host/zip";
import { parsePackageManifest } from "../src/plugins/manifest";
import { SDK_GLOBAL } from "../src/plugins/shared";
import * as sdk from "../src/plugins/sdk/client";

let home: string;
const realHome = process.env.SPECDRIVEN_HOME;
const g = globalThis as unknown as Record<string, unknown>;
const realSdk = g[SDK_GLOBAL];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "specdriven-lazy-home-"));
  process.env.SPECDRIVEN_HOME = home;
  // What the page publishes for the shims (src/plugins/client/sdk.ts), beside
  // what the host loader put there for the host halves.
  g[SDK_GLOBAL] = {
    ...(realSdk as object),
    modules: {
      ...(realSdk as { modules?: object } | undefined)?.modules,
      react: React,
      "react-dom": ReactDOM,
      "react-dom/client": ReactDOMClient,
      "react/jsx-runtime": jsxRuntime,
      "react/jsx-dev-runtime": jsxDevRuntime,
      "@specdriven/client": sdk,
    },
  };
});

afterEach(async () => {
  stopWatching();
  await syncClientPlugins([]);
  await syncPlugins({ plugins: { enabled: [] } }, { sources: true, dataDir: null });
  await syncPlugins({});
  setBuildDisabled(false);
  g[SDK_GLOBAL] = realSdk;
  await rm(home, { recursive: true, force: true });
  if (realHome === undefined) delete process.env.SPECDRIVEN_HOME;
  else process.env.SPECDRIVEN_HOME = realHome;
});

/**
 * A plugin whose browser half loads `pane` when asked. The part uses a
 * library that `require`s React, as Excalidraw's dependencies do, along
 * with imports of its own — by name, whole, and the JSX runtime.
 */
async function drawing(label = "drawn"): Promise<string> {
  const dir = join(pluginsHome(), "drawing");
  await mkdir(join(dir, "src"), { recursive: true });
  await mkdir(join(dir, "node_modules", "old-library"), { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: "drawing",
      version: "1.0.0",
      specdriven: {
        id: "drawing",
        api: "1",
        client: "./dist/client.js",
        lazy: { pane: "./dist/pane.js" },
        src: { client: "./src/client.tsx", lazy: { pane: "./src/pane.tsx" } },
      },
    }),
  );
  await writeFile(join(dir, "node_modules", "old-library", "package.json"), JSON.stringify({ name: "old-library", main: "index.js" }));
  await writeFile(
    join(dir, "node_modules", "old-library", "index.js"),
    `"use strict"; var React = require("react"); exports.Frame = React.memo(function Frame(props) { return React.createElement("figure", null, props.children); });`,
  );
  await writeFile(
    join(dir, "src", "client.tsx"),
    `export default { name: "drawing", apply(ctx: any, config: any) { (globalThis as any).drawingLoad = config.load; } };`,
  );
  await writeFile(
    join(dir, "src", "pane.tsx"),
    `import React, { useState } from "react";
    import * as Everything from "react";
    import { slugify } from "@specdriven/client";
    import { Frame } from "old-library";
    export const sameReact = React.memo === Everything.memo;
    export function Pane() { const [text] = useState(${JSON.stringify(label)}); return <Frame>{slugify(text + " Pane")}</Frame>; }`,
  );
  return dir;
}

const sync = () => syncPlugins({}, { sources: true, dataDir: null });
const row = () => pluginStates().find((p) => p.id === "drawing")!;
const get = (path: string, headers: Record<string, string> = {}) =>
  handleApi(new Request(`http://localhost${path}`, { headers }));

/** A served url as a file a test can import, as the page imports the url. */
async function asFile(url: string, name: string): Promise<string> {
  const file = join(home, name);
  await writeFile(file, await (await get(url))!.text());
  return pathToFileURL(file).href;
}

test("a part is built over the app's React, a library that requires it included, and loads when it is asked for", async () => {
  await drawing();
  await sync();
  expect(row()).toMatchObject({ active: true, lazy: { pane: lazyUrl("drawing", "pane", row().rev!) } });
  expect(row().error).toBeUndefined();
  // The library is in the part, and not in what every start loads.
  expect(await (await get(row().client!))!.text()).not.toContain("figure");
  const code = await (await get(row().lazy!.pane!))!.text();
  expect(code).toContain("figure");
  expect(code).not.toContain("sourceMappingURL");

  await syncClientPlugins([
    {
      ...row(),
      client: await asFile(row().client!, "client.mjs"),
      lazy: { pane: await asFile(row().lazy!.pane!, "pane.mjs") },
    },
  ]);
  const load = g.drawingLoad as (name: string) => Promise<{ Pane: React.ComponentType; sameReact: boolean }>;
  const { Pane, sameReact } = await load("pane");
  expect(sameReact).toBe(true);
  expect(renderToStaticMarkup(<Pane />)).toBe("<figure>drawn-pane</figure>");
  await expect(load("other")).rejects.toThrow('drawing names no "other" under "lazy" in its manifest');
  await expect(load("constructor")).rejects.toThrow("names no");
});

test("a part is served at the plugin's revision, and only one the manifest names", async () => {
  await drawing();
  await sync();
  const { rev, lazy } = row();
  const res = (await get(lazy!.pane!))!;
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect((await get(lazy!.pane!, { "if-none-match": `"${rev}"` }))!.status).toBe(304);
  expect((await get("/plugins/drawing/lazy/pane.js"))!.headers.get("cache-control")).toBe("no-cache");
  for (const path of [
    "/plugins/drawing/lazy/client.js",
    "/plugins/drawing/lazy/pane",
    "/plugins/drawing/lazy/constructor.js",
    "/plugins/drawing/lazy/..%2Fclient.js",
    "/plugins/nope/lazy/pane.js",
  ]) {
    expect((await get(path))!.status).toBe(404);
  }
  expect(readOnlyAllows("GET", "/plugins/:id/lazy/:file")).toBe(true);
});

test("an edit to a part's source is a new revision of the plugin", async () => {
  await drawing();
  await sync();
  const before = row();
  await drawing("redrawn");
  await rebuildPlugin("drawing");
  expect(row().rev).not.toBe(before.rev);
  expect(await (await get(row().lazy!.pane!))!.text()).toContain("redrawn");
  expect((await get(before.lazy!.pane!))!.headers.get("cache-control")).toBe("no-cache");
});

test("plugin build and release write the parts, and a runtime that cannot build loads them from dist/", async () => {
  const dir = await drawing();
  const lines: string[] = [];
  const io = { log: (l: string) => lines.push(l), error: (l: string) => lines.push(`! ${l}`) };
  expect(await runPluginCli(["release", dir], io)).toBe(0);
  expect(lines).toContain("  ✓ dist/pane.js");
  expect(lines.filter((l) => l.includes("the build wrote"))).toEqual([]);
  const zip = unzip(new Uint8Array(await readFile(join(dir, "release", "drawing-1.0.0.zip"))));
  expect(zip.map((e) => e.path)).toEqual(["dist/client.js", "dist/pane.js", "package.json"]);

  setBuildDisabled(true);
  await sync();
  expect(row().error).toBeUndefined();
  expect(await (await get(row().lazy!.pane!))!.text()).toBe(await readFile(join(dir, "dist", "pane.js"), "utf8"));
});

test("a part with a React of its own is refused, and still refused when it is looked at again", async () => {
  const dir = join(pluginsHome(), "drawing");
  await mkdir(join(dir, "dist"), { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "drawing", version: "1.0.0", specdriven: { id: "drawing", api: "1", client: "./dist/client.js", lazy: { pane: "./dist/pane.js" } } }),
  );
  await writeFile(join(dir, "dist", "client.js"), `export default { name: "drawing", apply() {} };`);
  await writeFile(join(dir, "dist", "pane.js"), `var ReactSharedInternals = {}; export const Pane = () => null;`);
  await syncPlugins({ plugins: { format: 2, enabled: ["drawing"], seen: ["drawing"] } }, { sources: true, dataDir: null });
  const refused = "pane: the browser bundle carries its own React";
  expect(row().error).toContain(refused);
  expect(row().lazy).toBeUndefined();
  // Looked at again with nothing changed, as the next start does: what was
  // copied to check it is gone, not taken for a build that passed.
  expect(await readdir(join(pluginBuildHome(), "drawing"))).toEqual([]);
  await rebuildPlugin("drawing");
  expect(row().error).toContain(refused);
  // Mended, it loads.
  await writeFile(join(dir, "dist", "pane.js"), `export const Pane = () => null;`);
  await rebuildPlugin("drawing");
  expect(row().error).toBeUndefined();
  expect(row().lazy).toBeDefined();
});

test("a manifest's parts are checked by their names, their files, and a browser half to load them", () => {
  const parse = (specdriven: Record<string, unknown>) => () =>
    parsePackageManifest({ name: "x", version: "1.0.0", specdriven: { id: "x", api: "1", ...specdriven } }, "0.5.0");
  const client = "./dist/client.js";
  expect(parse({ client, lazy: { pane: "./dist/pane.js" } })().lazy).toEqual({ pane: "./dist/pane.js" });
  expect(parse({ client, lazy: {} })().lazy).toBeUndefined();
  expect(parse({ client, lazy: "./dist/pane.js" })).toThrow('"lazy" must name files by part');
  expect(parse({ client, lazy: { pane: "../pane.js" } })).toThrow('"lazy.pane" must stay inside the package');
  for (const name of ["client", "host", "Pane", "../pane", "a.b"]) {
    expect(parse({ client, lazy: { [name]: "./dist/x.js" } })).toThrow(`cannot name a part "${name}"`);
  }
  expect(parse({ host: "./dist/host.js", lazy: { pane: "./dist/pane.js" } })).toThrow('"lazy" needs a "client" half');
  expect(parse({ client, src: { host: "./src/host.ts", lazy: { pane: "./src/pane.tsx" } } })).toThrow('"src.lazy" needs a "src.client" half');
  expect(parse({ client, lazy: { pane: "./dist/pane.js" }, src: { client: "./src/client.tsx" } })).toThrow(
    '"lazy" names pane, and "src.lazy" has no source for it',
  );
});
