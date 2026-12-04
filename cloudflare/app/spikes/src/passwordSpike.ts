// Spike D: checking a password against an argon2id hash made by Bun.password
// (src/gateway/accounts.ts), inside a Worker. Three ways, because the first
// one tried may not be allowed there: a Worker cannot compile WebAssembly
// from bytes at run time, only load a module that was part of its bundle.

import { argon2id as nobleArgon2id } from "@noble/hashes/argon2";
import setupArgon2id from "argon2id/lib/setup.js";
import { argon2Verify } from "hash-wasm";
// @ts-expect-error a .wasm import is a WebAssembly.Module in a Worker bundle
import simdWasm from "argon2id/dist/simd.wasm";
// @ts-expect-error as above
import plainWasm from "argon2id/dist/no-simd.wasm";

export type Implementation = "bundled-wasm" | "pure-js" | "runtime-wasm";

interface Parsed {
  memoryKib: number;
  passes: number;
  parallelism: number;
  salt: Uint8Array;
  tag: Uint8Array;
}

function unbase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

/** `$argon2id$v=19$m=65536,t=2,p=1$<salt>$<tag>`, the form Bun.password writes. */
export function parseHash(hash: string): Parsed {
  const parts = hash.split("$");
  if (parts.length !== 6 || parts[1] !== "argon2id" || parts[2] !== "v=19") throw new Error("not an argon2id v19 hash");
  const settings = Object.fromEntries(parts[3]!.split(",").map((pair) => pair.split("=") as [string, string]));
  return {
    memoryKib: Number(settings.m),
    passes: Number(settings.t),
    parallelism: Number(settings.p),
    salt: unbase64(parts[4]!),
    tag: unbase64(parts[5]!),
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

type Compute = Awaited<ReturnType<typeof setupArgon2id>>;
let bundled: Promise<Compute> | null = null;

/** The WebAssembly build, instantiated once from the modules in the bundle. */
function bundledArgon2id(): Promise<Compute> {
  bundled ??= setupArgon2id(
    async (imports) => ({ instance: await WebAssembly.instantiate(simdWasm as WebAssembly.Module, imports as WebAssembly.Imports) }) as never,
    async (imports) => ({ instance: await WebAssembly.instantiate(plainWasm as WebAssembly.Module, imports as WebAssembly.Imports) }) as never,
  );
  return bundled;
}

export async function verifyPassword(implementation: Implementation, password: string, hash: string): Promise<boolean> {
  const parsed = parseHash(hash);
  const bytes = new TextEncoder().encode(password);
  switch (implementation) {
    case "bundled-wasm": {
      const compute = await bundledArgon2id();
      const tag = compute({
        password: bytes,
        salt: parsed.salt,
        parallelism: parsed.parallelism,
        passes: parsed.passes,
        memorySize: parsed.memoryKib,
        tagLength: parsed.tag.byteLength,
      });
      return sameBytes(tag, parsed.tag);
    }
    case "pure-js":
      return sameBytes(
        nobleArgon2id(bytes, parsed.salt, { m: parsed.memoryKib, t: parsed.passes, p: parsed.parallelism, dkLen: parsed.tag.byteLength }),
        parsed.tag,
      );
    case "runtime-wasm":
      return argon2Verify({ password, hash });
  }
}
