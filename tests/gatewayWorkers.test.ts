// The hosted gateway's workers (src/gateway/workers.ts): the real app
// server, one per user, each in its own folders on its own socket, started
// on first use with an environment built from scratch — the gateway's own
// keys never reach it — and stopped when unused.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSettings } from "./helpers/settingsFile";
import { isWorkerUid } from "../src/gateway/endProcesses";
import { DEFAULT_LIMITS, systemTool } from "../src/gateway/limits";
import { LAUNCHER } from "../src/gateway/spawner";
import { proxyToWorker } from "../src/gateway/proxy";
import { HOSTED_REPOS_ENV } from "../src/gateway/repos";
import type { UserSecrets } from "../src/gateway/secrets";
import {
  endProcessesOf,
  userDirs,
  workerCommand,
  workerEnv,
  WORKER_KEY_ENV,
  WORKER_KEY_HEADER,
  WorkerPool,
  type WorkerAddress,
} from "../src/gateway/workers";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let dataDir: string;
let pool: WorkerPool;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "sdw-"));
  pool = new WorkerPool({
    dataDir,
    entry: join(import.meta.dir, "..", "src", "index.ts"),
    idleMs: 60_000,
    secrets: async (): Promise<UserSecrets> => ({ github: null }),
    baseEnv: { ...process.env, SPECDRIVEN_MASTER_KEY: "must-not-leak", RESEND_API_KEY: "must-not-leak" },
    emailOf: (userId) => (userId === A ? "a@example.com" : null),
    stdio: "ignore",
  });
});

afterAll(async () => {
  await pool.stopAll();
  await rm(dataDir, { recursive: true, force: true });
});

/** Ask a worker as its gateway would: on its socket, with the key it was started with. */
function api(worker: WorkerAddress, method: string, path: string, body?: unknown) {
  return proxyToWorker(
    new Request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    worker,
    { secure: false },
  );
}

test("the worker environment carries the user's folders and secrets, not the gateway's keys", () => {
  const dirs = userDirs("/data", A);
  const env = workerEnv(
    dirs,
    { github: { token: "ghp_x", login: "o", name: null, email: null, id: 1 } },
    {
      PATH: "/bin",
      TMPDIR: "/tmp/shared",
      SPECDRIVEN_MASTER_KEY: "secret",
      RESEND_API_KEY: "secret",
      SPECDRIVEN_DATASTORE_TOKEN: "secret",
      OTEL_SERVICE_NAME: "sd",
    },
    "a@example.com",
    ["https://github.com/acme/specs.git", "/a/local/folder"],
  );
  expect(env.SPECDRIVEN_ACCOUNT_EMAIL).toBe("a@example.com");
  // A temp folder of its own, not the one every worker would share.
  expect(env.TMPDIR).toBe(`/data/users/${A}/tmp`);
  // The remembered repos, for the worker to write into a missing settings file.
  expect(JSON.parse(env[HOSTED_REPOS_ENV]!)).toEqual(["https://github.com/acme/specs"]);
  expect(env.SPECDRIVEN_MASTER_KEY).toBeUndefined();
  expect(env.RESEND_API_KEY).toBeUndefined();
  expect(env.SPECDRIVEN_DATASTORE_TOKEN).toBeUndefined();
  expect(env.PATH).toBe("/bin");
  expect(env.OTEL_SERVICE_NAME).toBe("sd");
  expect(env.HOME).toBe(`/data/users/${A}/home`);
  expect(env.SPECDRIVEN_ROOT).toBe(`/data/users/${A}/root`);
  expect(env.SPECDRIVEN_HOSTED).toBe("1");
  expect(JSON.parse(env.SPECDRIVEN_GITHUB_TOKEN_RECORD!).token).toBe("ghp_x");
  // No AI agent's API key is kept, so none reaches a worker.
  expect(Object.keys(env).filter((name) => name.startsWith("SPECDRIVEN_AGENT_KEY_"))).toEqual([]);
});

test("user ids that are not UUIDs never become paths", () => {
  expect(() => userDirs("/data", "../../etc")).toThrow();
});

test("two users get two workers with separate settings, folders and environments", async () => {
  const socketA = await pool.workerFor(A);
  const socketB = await pool.workerFor(B);
  expect(socketA.socket).not.toBe(socketB.socket);
  expect(socketA.key).not.toBe(socketB.key);
  expect((await stat(userDirs(dataDir, A).base)).mode & 0o777).toBe(0o700);

  const stateA = (await (await api(socketA, "GET", "/api/state")).json()) as Record<string, unknown>;
  expect(stateA.hosted).toBe(true);
  expect(stateA.agents).toEqual([]);

  expect((await api(socketA, "PUT", "/api/state", { reloadFrequencySeconds: 300 })).status).toBe(200);
  const stateB = (await (await api(socketB, "GET", "/api/state")).json()) as Record<string, unknown>;
  expect(stateB.reloadFrequencySeconds).not.toBe(300);

  const settingsA = await readSettings(join(userDirs(dataDir, A).root, ".specdriven", "settings.yaml"));
  expect(settingsA.reloadFrequencySeconds).toBe(300);

  // The account is git's default author in the worker's home: the worker
  // wrote it itself (src/gateway/workerStart.ts).
  const gitconfig = await readFile(join(userDirs(dataDir, A).home, ".gitconfig"), "utf8");
  expect(gitconfig).toContain("email = a@example.com");

  // A second request reuses the running worker.
  expect(await pool.workerFor(A)).toBe(socketA);
}, 60_000);

test("restart stops the worker; the next request starts a fresh one", async () => {
  await pool.socketFor(A);
  expect(pool.isRunning(A)).toBe(true);
  await pool.restart(A);
  expect(pool.isRunning(A)).toBe(false);
  const worker = await pool.workerFor(A);
  expect((await api(worker, "GET", "/api/state")).status).toBe(200);
}, 60_000);

// specs/app/hosted-app.feature.md "A worker serves only its own gateway's
// requests": a worker owns the folder its socket is in, and could put a link
// to another person's socket there for the gateway to follow.
test("a worker refuses a request that does not carry its own key", async () => {
  const a = await pool.workerFor(A);
  const b = await pool.workerFor(B);
  expect((await api(a, "GET", "/api/state")).status).toBe(200);
  // What a link from A's socket to B's would bring B: A's requests, with A's key.
  const misled = await api({ socket: b.socket, key: a.key }, "GET", "/api/state");
  expect(misled.status).toBe(401);
  expect(await misled.text()).not.toContain("reloadFrequencySeconds");
  expect((await api({ socket: b.socket, key: "" }, "GET", "/api/state")).status).toBe(401);
  // A browser cannot bring a key of its own: the gateway's replaces it.
  const forged = await proxyToWorker(
    new Request("http://localhost/api/state", { headers: { [WORKER_KEY_HEADER]: b.key } }),
    { socket: b.socket, key: a.key },
    { secure: false },
  );
  expect(forged.status).toBe(401);
  // A new start, a new key.
  await pool.restart(A);
  expect((await pool.workerFor(A)).key).not.toBe(a.key);
}, 60_000);

test("the worker's environment sends git and its own requests through the gateway's proxy, when there is one", () => {
  const dirs = userDirs("/data", A);
  const base = { PATH: "/bin", HTTPS_PROXY: "http://corp:3128", NO_PROXY: "github.com", no_proxy: "github.com" };
  const direct = workerEnv(dirs, { github: null }, base);
  expect(direct.HTTPS_PROXY).toBe("http://corp:3128");
  const proxied = workerEnv(dirs, { github: null }, base, null, [], { key: "k", egressPort: 4100 });
  for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]) expect(proxied[name]).toBe("http://127.0.0.1:4100");
  // Nothing goes round it.
  expect(proxied.NO_PROXY).toBeUndefined();
  expect(proxied.no_proxy).toBeUndefined();
  expect(proxied[WORKER_KEY_ENV]).toBe("k");
  expect(direct[WORKER_KEY_ENV]).toBeUndefined();
});

test("idle workers are stopped by the sweep", async () => {
  await pool.socketFor(B);
  await pool.sweepIdle(Date.now() + 61_000);
  expect(pool.isRunning(B)).toBe(false);
}, 60_000);

test("only a worker's uid can have its processes ended", async () => {
  // The program itself refuses to run as root or as an ordinary user...
  for (const uid of [undefined, 0, 501, 1000, 199_999, 200_000.5]) expect(isWorkerUid(uid)).toBe(false);
  expect(isWorkerUid(200_000)).toBe(true);
  // ...and the gateway never starts it for one.
  expect(endProcessesOf(0)).rejects.toThrow("Not a worker uid");
  expect(endProcessesOf(process.getuid?.() ?? 501)).rejects.toThrow("Not a worker uid");
  expect(endProcessesOf(199_999)).rejects.toThrow("Not a worker uid");
});

test("the worker command drops to the user's uid with no way back, under its caps", () => {
  expect(workerCommand("/app/src/index.ts", null)).toEqual([process.execPath, "/app/src/index.ts"]);
  const prlimit = systemTool("prlimit");
  expect(workerCommand("/app/src/index.ts", 200_001, { ...DEFAULT_LIMITS, processes: 64, openFiles: 1024 })).toEqual([
    ...(prlimit ? [prlimit, "--nproc=64", "--nofile=1024", "--"] : []),
    systemTool("setpriv") ?? "setpriv",
    "--reuid=200001",
    "--regid=200001",
    "--clear-groups",
    "--no-new-privs",
    "--",
    process.execPath,
    // Not the app but the launcher, which is told what to start on its
    // input: no path or variable the gateway chose reaches a tool root runs.
    LAUNCHER,
  ]);
});
