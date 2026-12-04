// Spike D driver: hashes a password the way the gateway does (Bun.password,
// argon2id), then has the Worker check it — right and wrong password, each
// implementation, alone and five at once.
//
//   bun drive/password.ts

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { call, measure } from "./lib";

const PASSWORD = "correct horse battery staple";
const hashes = {
  // What accounts.ts writes today: Bun's argon2id defaults (64 MiB, two passes).
  "64 MiB (today's hashes)": await Bun.password.hash(PASSWORD, { algorithm: "argon2id" }),
  // A lighter setting new hashes could use on Workers (OWASP's minimum).
  "19 MiB (proposed for new hashes)": await Bun.password.hash(PASSWORD, { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 }),
};

interface Answer {
  ok?: boolean;
  error?: string;
}

async function verify(implementation: string, password: string, hash: string): Promise<Answer> {
  return call<Answer>(`/password/verify?impl=${implementation}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password, hash }),
  });
}

const results: unknown[] = [];
for (const [setting, hash] of Object.entries(hashes)) {
  console.log(`\n== ${setting}: ${hash.slice(0, 31)}…`);
  for (const implementation of ["bundled-wasm", "pure-js", "runtime-wasm"]) {
    await verify(implementation, PASSWORD, hash); // first call pays for setting up
    const right = await measure(`${implementation}, right password`, () => verify(implementation, PASSWORD, hash));
    const wrong = await verify(implementation, "not the password", hash);
    const five = await measure(`${implementation}, five at once`, () =>
      Promise.all(Array.from({ length: 5 }, () => verify(implementation, PASSWORD, hash))),
    );
    const works = right.value.ok === true && wrong.ok === false && five.value.every((answer) => answer.ok === true);
    console.log(works ? "  ✓ accepts the right password, refuses a wrong one" : `  ✗ ${JSON.stringify({ right: right.value, wrong })}`);
    const { value: _one, ...one } = right;
    const { value: _five, ...many } = five;
    results.push({ setting, implementation, works, error: right.value.error, one, five: many });
  }
}

const out = resolve(import.meta.dir, "results");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "password.json"), `${JSON.stringify(results, null, 2)}\n`);
