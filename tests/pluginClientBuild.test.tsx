// A plugin's browser half built over the app's React, however its own code
// and its libraries ask for React (specs/app/plugins.feature.md "A plugin is
// scaffolded, built and linked from the command line"): a default import of
// it once came out empty, and the plugin threw as it loaded.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { buildClient } from "../src/plugins/host/build";
import { SDK_GLOBAL } from "../src/plugins/shared";
import * as sdk from "../src/plugins/sdk/client";

const g = globalThis as unknown as Record<string, unknown>;
const realSdk = g[SDK_GLOBAL];
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specdriven-client-build-"));
  // What the page publishes for the shims (src/plugins/client/sdk.ts).
  g[SDK_GLOBAL] = {
    ...(realSdk as object),
    modules: {
      ...(realSdk as { modules?: object } | undefined)?.modules,
      react: React,
      "react-dom": ReactDOM,
      "react/jsx-runtime": jsxRuntime,
      "@specdriven/client": sdk,
    },
  };
});

afterEach(async () => {
  g[SDK_GLOBAL] = realSdk;
  await rm(dir, { recursive: true, force: true });
});

/** A library in the plugin's node_modules, its one file as given. */
async function library(name: string, file: string, source: string): Promise<void> {
  const at = join(dir, "node_modules", name);
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "package.json"), JSON.stringify({ name, main: file }));
  await writeFile(join(at, file), source);
}

/** Build a browser half and load what was written, as the page does. */
async function load<T>(source: string): Promise<T> {
  await writeFile(join(dir, "client.tsx"), source);
  await buildClient(join(dir, "client.tsx"), join(dir, "dist"));
  return (await import(pathToFileURL(join(dir, "dist", "client.js")).href)) as T;
}

test("a browser half that takes React's default export loads over the app's React", async () => {
  const built = await load<{ Pane: React.ComponentType; same: boolean[] }>(
    `import React, { memo } from "react";
    import * as Everything from "react";
    import ReactDOM, { createPortal } from "react-dom";
    import runtime, { jsx } from "react/jsx-runtime";
    export const same = [React.memo === memo, Everything.memo === memo, ReactDOM.createPortal === createPortal, runtime.jsx === jsx];
    export const Pane = memo(() => <p>{React.useState("drawn")[0]}</p>);`,
  );
  expect(built.same).toEqual([true, true, true, true]);
  expect(renderToStaticMarkup(<built.Pane />)).toBe("<p>drawn</p>");
});

test("a browser half's libraries share the app's React, one that requires it and one that imports it", async () => {
  // As under @xyflow/react: zustand takes the default export, and
  // use-sync-external-store requires React.
  await library(
    "old-library",
    "index.js",
    `"use strict"; var React = require("react"); exports.memo = React.memo; exports.Frame = function Frame(props) { return React.createElement("figure", null, props.children); };`,
  );
  await library("default-library", "index.mjs", `import React from "react"; export const Context = React.createContext("shared"); export const memo = React.memo;`);
  const built = await load<{ Pane: React.ComponentType; memos: unknown[] }>(
    `import { useContext } from "react";
    import { slugify } from "@specdriven/client";
    import { Context, memo } from "default-library";
    import { Frame, memo as required } from "old-library";
    export const memos = [memo, required];
    export function Pane() { return <Frame>{slugify(useContext(Context) + " React")}</Frame>; }`,
  );
  expect(built.memos).toEqual([React.memo, React.memo]);
  expect(renderToStaticMarkup(<built.Pane />)).toBe("<figure>shared-react</figure>");
});
