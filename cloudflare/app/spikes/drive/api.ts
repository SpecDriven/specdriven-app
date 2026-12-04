// Spike C driver: sends the demo dataset to the full-API Worker and has the
// app's own routes answer from it, unchanged — reads, a save, a search —
// to list which work in the Workers runtime as they are and which do not.
// Run `bunx wrangler dev -c wrangler.api.jsonc --port 8798` first.
//
//   bun drive/api.ts

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const WORKER = process.env.SPIKE_API_WORKER ?? "http://127.0.0.1:8798";
const DEMO = resolve(import.meta.dir, "../../../../demo-data");

const files: Record<string, string> = {};
const walk = (rel: string): void => {
  for (const entry of readdirSync(join(DEMO, rel))) {
    const path = rel ? `${rel}/${entry}` : entry;
    if (statSync(join(DEMO, path)).isDirectory()) walk(path);
    else files[path] = readFileSync(join(DEMO, path)).toString("base64");
  }
};
walk("");
const feature = Object.keys(files).find((path) => path.startsWith("specs/") && path.endsWith(".feature.md"))!;

interface Answer {
  method: string;
  path: string;
  status: number | string | null;
  ms: number;
  bytes?: number;
  text: string;
}

async function run(calls: { method: string; path: string; body?: unknown }[]): Promise<Answer[]> {
  const res = await fetch(`${WORKER}/spike/with-data`, { method: "POST", body: JSON.stringify({ files, calls }) });
  if (!res.ok) throw new Error(`the Worker answered ${res.status}: ${(await res.text()).slice(0, 1000)}`);
  return (await res.json()) as Answer[];
}

// A save as the editor sends one: the file's text with a sentence added under its title.
const first = encodeURIComponent(feature);
const SENTENCE = "Saved inside a Worker.";
const edited = readFileSync(join(DEMO, feature), "utf8").replace(/^(# .*\n)/, `$1\n${SENTENCE}\n`);

const answers = await run([
  { method: "GET", path: "/api/state" },
  { method: "GET", path: "/api/features" },
  { method: "GET", path: `/api/features/${first}` },
  { method: "PUT", path: `/api/features/${first}`, body: { content: edited, save: true } },
  { method: "GET", path: `/api/features/${first}` },
  { method: "GET", path: "/api/data/tables/features" },
  { method: "GET", path: "/api/search?q=claim" },
  { method: "GET", path: "/api/readme" },
  { method: "GET", path: "/api/project-settings" },
  { method: "GET", path: "/api/images" },
  { method: "GET", path: "/api/data/tables" },
  { method: "GET", path: "/api/repo-access" },
  { method: "PUT", path: "/api/readme", body: { content: "# Demo\n\nSaved inside a Worker.\n" } },
  { method: "GET", path: "/api/readme" },
  { method: "POST", path: "/api/reload" },
  { method: "GET", path: "/api/plugins/marketplaces" },
  { method: "GET", path: "/api/logs" },
]);

let passed = 0;
for (const answer of answers) {
  const ok = typeof answer.status === "number" && answer.status < 400;
  if (ok) passed++;
  console.log(`${ok ? "✓" : "✗"} ${answer.method} ${answer.path} → ${answer.status} (${answer.ms} ms, ${answer.bytes ?? 0} bytes)`);
  if (!ok) console.log(`    ${answer.text.split("\n").slice(0, 6).join("\n    ")}`);
}
console.log(`\n${passed} of ${answers.length} calls answered`);
const reads = answers.filter((answer) => answer.method === "GET" && answer.path === `/api/features/${first}`);
const kept = reads.length === 2 && !reads[0]!.text.includes(SENTENCE) && reads[1]!.text.includes(SENTENCE);
console.log(`${kept ? "✓" : "✗"} the saved sentence is in the feature when it is read again`);

const out = resolve(import.meta.dir, "results");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "api.json"), `${JSON.stringify(answers.map((a) => ({ ...a, text: a.text.slice(0, 600) })), null, 2)}\n`);
