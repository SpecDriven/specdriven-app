// specs/app/hosted-app.feature.md "The part that answers the internet is
// not root": the spawner (src/gateway/spawner.ts) is the one part of the
// hosted gateway that stays root, and the gateway asks it over a unix
// socket (src/gateway/spawnerSocket.ts). What asks may be a gateway someone
// has taken over, so these are about what the spawner refuses.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig } from "../src/gateway/config";
import { GATEWAY_UID, OS_UID_BASE } from "../src/gateway/limits";
import { proxyToWorker } from "../src/gateway/proxy";
import type { UserSecrets } from "../src/gateway/secrets";
import {
  checkRemove,
  checkReport,
  checkStart,
  checkStop,
  Spawner,
  type SpawnerApi,
  type StartRequest,
  type WorkerExit,
} from "../src/gateway/spawner";
import { connectSpawner, MAX_LINE, serveSpawner } from "../src/gateway/spawnerSocket";
import { prepareVolume, stateDirOf } from "../src/gateway/volume";
import { WorkerPool } from "../src/gateway/workers";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const KEY = "the-key-only-the-gateway-was-given";

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "sdsp-"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const start = (over: Record<string, unknown> = {}) => ({
  userId: A,
  uid: OS_UID_BASE + 7,
  instance: "abc123",
  env: { PATH: "/usr/bin", SPECDRIVEN_HOSTED: "1" },
  limits: { processes: 512, openFiles: 4096 },
  egressPort: 4100,
  ...over,
});

test("the spawner starts a worker only for a user id that is one and a uid that is a worker's", () => {
  expect(checkStart(start(), { requireUid: true })).toEqual(start() as StartRequest);
  for (const userId of ["../../etc", "", "aaaaaaaa", `${A}/..`, 7, null]) {
    expect(() => checkStart(start({ userId }))).toThrow("Not a user id");
  }
  // Never root, the gateway's own uid, an ordinary account or a fraction.
  for (const uid of [0, 1, 1000, GATEWAY_UID, OS_UID_BASE - 1, OS_UID_BASE + 0.5, -1, 2 ** 32, "200001"]) {
    expect(() => checkStart(start({ uid }), { requireUid: true })).toThrow("uid");
    expect(() => checkStop({ userId: A, uid }, { requireUid: true })).toThrow("uid");
    expect(() => checkReport({ userId: A, uid }, { requireUid: true })).toThrow("uid");
  }
  // An account deleted before it ever ran a worker has no uid; its folder may still go.
  expect(checkRemove({ userId: A, uid: null })).toEqual({ userId: A, uid: null });
  expect(() => checkRemove({ userId: A, uid: 0 })).toThrow("uid");
  expect(() => checkRemove({ userId: "../x", uid: null })).toThrow("Not a user id");
  // As root it never runs a worker as itself; one process for everything (development) may.
  expect(() => checkStart(start({ uid: null }), { requireUid: true })).toThrow("uid is required");
  expect(checkStart(start({ uid: null })).uid).toBeNull();
});

test("the spawner takes an environment of plain names and text, and caps and a port that are numbers in range", () => {
  for (const env of [{ "A=B": "x" }, { "": "x" }, { "A B": "x" }, { A: 1 }, { A: "a\0b" }, ["PATH=/bin"], null, "PATH=/bin"]) {
    expect(() => checkStart(start({ env }))).toThrow();
  }
  expect(() => checkStart(start({ env: { BIG: "x".repeat(600 * 1024) } }))).toThrow("too large");
  for (const limits of [{ processes: 0, openFiles: 4096 }, { processes: 512 }, { processes: "512", openFiles: 4096 }, null]) {
    expect(() => checkStart(start({ limits }))).toThrow();
  }
  for (const egressPort of [0, 70_000, "4100", 1.5]) expect(() => checkStart(start({ egressPort }))).toThrow("port");
  expect(checkStart(start({ egressPort: null })).egressPort).toBeNull();
  for (const instance of ["", "a b", "x".repeat(65), 7]) expect(() => checkStart(start({ instance }))).toThrow("instance");
  // Nothing in a request names a program or a path: what is not known is dropped.
  const extra = checkStart(start({ entry: "/tmp/evil.ts", cwd: "/etc", argv: ["sh"] })) as unknown as Record<string, unknown>;
  expect(Object.keys(extra).sort()).toEqual(["egressPort", "env", "instance", "limits", "uid", "userId"]);
  expect(checkReport({ userId: A, uid: null, settings: "yes", disk: true })).toEqual({ userId: A, uid: null, settings: false, disk: true });
});

/** A spawner that only writes down what it was asked. */
function recording() {
  const asked: [string, unknown][] = [];
  const listeners: ((exit: WorkerExit) => void)[] = [];
  const api: SpawnerApi = {
    start: async (req) => void asked.push(["start", req]),
    stop: async (req) => void asked.push(["stop", req]),
    remove: async (req) => void asked.push(["remove", req]),
    report: async (req) => {
      asked.push(["report", req]);
      return { running: true, residentMb: 12, settings: { file: "settings.yaml", text: "dataRepo: x\n" } };
    },
    onExit: (listener) => void listeners.push(listener),
  };
  return { api, asked, exit: (exit: WorkerExit) => listeners.forEach((l) => l(exit)) };
}

/** Send raw bytes to a socket and collect what comes back until it closes or goes quiet. */
function raw(path: string, bytes: string): Promise<{ answer: string; closed: boolean }> {
  return new Promise((resolve) => {
    const socket = net.connect(path);
    let answer = "";
    let closed = false;
    socket.on("data", (chunk) => (answer += chunk));
    socket.on("close", () => {
      closed = true;
      resolve({ answer, closed });
    });
    socket.on("error", () => {});
    socket.on("connect", () => socket.write(bytes));
    setTimeout(() => {
      socket.destroy();
      resolve({ answer, closed });
    }, 300);
  });
}

test("the spawner's socket answers only a connection that says the key, and only messages of its own kind", async () => {
  const path = join(dir, "proto", "spawner.sock");
  const { api, asked } = recording();
  const server = await serveSpawner(api, { path, key: KEY });
  try {
    // The socket is for its owner alone until a group is named.
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    // What a worker could make the gateway send here by linking its own
    // socket to this one: an HTTP request, however its body reads.
    const http = await raw(path, `POST /api/x HTTP/1.1\r\nHost: localhost\r\n\r\n{"hello":"${KEY}"}\n{"id":1,"op":"stop","req":{"userId":"${A}","uid":null}}\n`);
    expect(http).toEqual({ answer: "", closed: true });
    expect((await raw(path, `{"hello":"wrong"}\n`)).closed).toBe(true);
    // No key, no request.
    expect(await raw(path, `{"id":1,"op":"stop","req":{"userId":"${A}","uid":null}}\n`)).toEqual({ answer: "", closed: true });
    // After the key, a line that is no message ends it too.
    const garbled = await raw(path, `{"hello":"${KEY}"}\nnot json\n`);
    expect(garbled).toEqual({ answer: '{"hello":"ok"}\n', closed: true });
    expect(asked).toEqual([]);

    const gateway = await connectSpawner(path, KEY);
    await gateway.stop({ userId: A, uid: null });
    expect(asked).toEqual([["stop", { userId: A, uid: null }]]);
    // A request the spawner will not act on comes back as its reason, and the connection lives on.
    expect(gateway.start(start({ userId: "../../etc" }) as StartRequest)).rejects.toThrow("Not a user id");
    await gateway.start(start({ userId: "../../etc" }) as StartRequest).catch(() => {});
    expect((await gateway.report({ userId: A, uid: null, settings: true })).settings?.text).toBe("dataRepo: x\n");
    gateway.close();
  } finally {
    await server.close();
  }
});

// A worker fills its own settings file, which the spawner reads and sends
// on: whatever it holds must not cost the gateway its connection to the
// spawner, without which the whole service stops.
test("a settings file filled to break the spawner's connection fails that one answer and nothing else", async () => {
  const path = join(dir, "long", "spawner.sock");
  const { api } = recording();
  // A megabyte of control characters: six times as long once written as JSON.
  let text = "\u0001".repeat(1024 * 1024);
  api.report = async () => ({ running: true, residentMb: 1, settings: { file: "settings.yaml", text } });
  const server = await serveSpawner(api, { path, key: KEY });
  const gateway = await connectSpawner(path, KEY);
  try {
    const worst = await gateway.report({ userId: A, uid: null, settings: true });
    expect(worst.settings?.text.length).toBe(1024 * 1024);
    // Longer than any settings file the spawner reads: refused as an answer, and the connection lives.
    text = "\u0001".repeat(Math.ceil(MAX_LINE / 6) + 1);
    expect(gateway.report({ userId: A, uid: null, settings: true })).rejects.toThrow("too long");
    await gateway.report({ userId: A, uid: null, settings: true }).catch(() => {});
    text = "dataRepo: x\n";
    expect((await gateway.report({ userId: A, uid: null, settings: true })).settings?.text).toBe("dataRepo: x\n");
  } finally {
    gateway.close();
    await server.close();
  }
});

test("a wrong key is refused, a worker's end reaches the gateway, and a lost spawner is noticed", async () => {
  const path = join(dir, "events", "spawner.sock");
  const { api, exit } = recording();
  const server = await serveSpawner(api, { path, key: KEY });
  expect(connectSpawner(path, "not-the-key")).rejects.toThrow("spawner is gone");
  await connectSpawner(path, "not-the-key").catch(() => {});

  const gateway = await connectSpawner(path, KEY);
  const ended: WorkerExit[] = [];
  gateway.onExit((e) => ended.push(e));
  exit({ userId: A, instance: "abc123", code: 3 });
  await Bun.sleep(50);
  expect(ended).toEqual([{ userId: A, instance: "abc123", code: 3 }]);

  await server.close();
  await gateway.closed;
  expect(gateway.stop({ userId: A, uid: null })).rejects.toThrow("spawner is gone");
});

test("a worker started through the spawner's socket serves its person, and stops when asked", async () => {
  const dataDir = join(dir, "through-socket");
  const path = join(dir, "real", "spawner.sock");
  const spawner = new Spawner({ dataDir, entry: ENTRY, stdio: "ignore" });
  const server = await serveSpawner(spawner, { path, key: KEY });
  const gateway = await connectSpawner(path, KEY);
  const pool = new WorkerPool({
    dataDir,
    entry: ENTRY,
    idleMs: 60_000,
    secrets: async (): Promise<UserSecrets> => ({ github: null }),
    spawner: gateway,
    stdio: "ignore",
  });
  try {
    const worker = await pool.workerFor(A);
    const res = await proxyToWorker(new Request("http://localhost/api/state"), worker, { secure: false });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { hosted: boolean }).hosted).toBe(true);
    expect((await gateway.report({ userId: A, uid: null })).running).toBe(true);
    await pool.stop(A);
    expect(pool.isRunning(A)).toBe(false);
    expect((await gateway.report({ userId: A, uid: null })).running).toBe(false);
  } finally {
    await pool.stopAll();
    gateway.close();
    await spawner.stopAll();
    await server.close();
  }
}, 60_000);

test("a deleted account's folder goes once its worker is stopped, and never while it runs", async () => {
  const dataDir = join(dir, "removed");
  const path = join(dir, "removed-sock", "spawner.sock");
  const spawner = new Spawner({ dataDir, entry: ENTRY, stdio: "ignore" });
  const server = await serveSpawner(spawner, { path, key: KEY });
  const gateway = await connectSpawner(path, KEY);
  const pool = new WorkerPool({
    dataDir,
    entry: ENTRY,
    idleMs: 60_000,
    secrets: async (): Promise<UserSecrets> => ({ github: null }),
    spawner: gateway,
    stdio: "ignore",
  });
  const folder = join(dataDir, "users", A);
  try {
    await pool.workerFor(A);
    expect((await stat(folder)).isDirectory()).toBe(true);
    // Asked straight, the spawner refuses while the worker runs.
    await expect(gateway.remove({ userId: A, uid: null })).rejects.toThrow("worker is running");
    await expect(gateway.remove({ userId: "../..", uid: null })).rejects.toThrow("Not a user id");
    expect((await stat(join(folder, "root"))).isDirectory()).toBe(true);

    await pool.remove(A, null);
    expect(pool.isRunning(A)).toBe(false);
    expect(await stat(folder).catch(() => null)).toBeNull();
    expect((await gateway.report({ userId: A, uid: null })).running).toBe(false);
    // Already gone is no error.
    await pool.remove(A, null);
  } finally {
    await pool.stopAll();
    gateway.close();
    await spawner.stopAll();
    await server.close();
  }
}, 60_000);

test("the gateway's folder on the volume takes in the database and datastore an older volume kept beside it", async () => {
  const dataDir = join(dir, "volume");
  await mkdir(join(dataDir, "datastore", ".git"), { recursive: true });
  await writeFile(join(dataDir, "app.db"), "the accounts");
  await writeFile(join(dataDir, "app.db-wal"), "and what was not yet written into them");
  expect(readConfig({ SPECDRIVEN_DATA_DIR: dataDir }).stateDir).toBe(stateDirOf(dataDir));

  const state = await prepareVolume(dataDir, null);
  expect(state).toBe(join(dataDir, "gateway"));
  expect(await readFile(join(state, "app.db"), "utf8")).toBe("the accounts");
  expect(await readFile(join(state, "app.db-wal"), "utf8")).toBe("and what was not yet written into them");
  expect((await stat(join(state, "datastore", ".git"))).isDirectory()).toBe(true);
  expect(await Bun.file(join(dataDir, "app.db")).exists()).toBe(false);
  expect((await stat(state)).mode & 0o777).toBe(0o700);

  // A second start changes nothing, and never puts an older file over a newer one.
  await writeFile(join(dataDir, "app.db"), "a stray older copy");
  await prepareVolume(dataDir, null);
  expect(await readFile(join(state, "app.db"), "utf8")).toBe("the accounts");
});
