import { test, expect, afterEach, beforeEach, describe } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trace } from "@opentelemetry/api";
import {
  InMemoryLogRecordExporter,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { importDrift } from "../src/server/automerge/driftSync";
import { syncDataDir } from "../src/server/reload";
import {
  errorAttributes,
  getLogger,
  initTelemetry,
  shutdownTelemetry,
  startTelemetry,
  telemetryActive,
  withSpan,
} from "../src/server/telemetry";
import { installFakeGit } from "./helpers/fakeGit";

const OTEL_ENV = [
  "OTEL_SDK_DISABLED",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
  "SPECDRIVEN_LOG_FILE",
  "SPECDRIVEN_LOG_DIR",
  "SPECDRIVEN_LOG_MAX_BYTES",
  "SPECDRIVEN_LOG_MAX_FILES",
] as const;
const savedEnv = new Map(OTEL_ENV.map((k) => [k, process.env[k]]));

afterEach(async () => {
  await shutdownTelemetry();
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** A live pipeline exporting into memory, for assertions. */
function startInMemory() {
  const spans = new InMemorySpanExporter();
  const logRecords = new InMemoryLogRecordExporter();
  startTelemetry({
    spanProcessors: [new SimpleSpanProcessor(spans)],
    logRecordProcessors: [new SimpleLogRecordProcessor({ exporter: logRecords })],
  });
  return { spans, logRecords };
}

describe("withSpan", () => {
  test("is a safe no-op without a pipeline", async () => {
    expect(telemetryActive()).toBe(false);
    const result = await withSpan("noop", { a: 1 }, async () => "value");
    expect(result).toBe("value");
  });

  test("records nested spans with parentage and attributes", async () => {
    const { spans } = startInMemory();
    await withSpan("parent", { kind: "tick" }, async () => {
      await new Promise((r) => setTimeout(r, 1));
      await withSpan("child", {}, async (span) => {
        span.setAttribute("file", "specs/a.feature.md");
      });
    });
    // Only this test's trace: a span from work another test left running
    // must not land in the assertion.
    const parent = spans.getFinishedSpans().find((s) => s.name === "parent")!;
    const finished = spans
      .getFinishedSpans()
      .filter((s) => s.spanContext().traceId === parent.spanContext().traceId);
    expect(finished.map((s) => s.name).sort()).toEqual(["child", "parent"]);
    const child = finished.find((s) => s.name === "child")!;
    expect(child.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
    expect(parent.attributes["kind"]).toBe("tick");
    expect(child.attributes["file"]).toBe("specs/a.feature.md");
  });

  test("records the exception, marks the span errored, and rethrows", async () => {
    const { spans } = startInMemory();
    await expect(
      withSpan("fails", {}, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const span = spans.getFinishedSpans()[0]!;
    expect(span.status.code).toBe(2); // SpanStatusCode.ERROR
    expect(span.events.map((e) => e.name)).toContain("exception");
  });
});

describe("getLogger", () => {
  test("writes the established console format", () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (line: string) => lines.push(line);
    try {
      getLogger("reload").info("pulled 3 file(s)", { files: 3, repo: "data x" });
    } finally {
      console.log = original;
    }
    expect(lines).toEqual(['[reload] pulled 3 file(s) files=3 repo="data x"']);
  });

  test("keeps debug off the console unless SPECDRIVEN_DEBUG is set", () => {
    const saved = process.env.SPECDRIVEN_DEBUG;
    const lines: string[] = [];
    const original = console.log;
    console.log = (line: string) => lines.push(line);
    try {
      delete process.env.SPECDRIVEN_DEBUG;
      getLogger("automerge").debug("hidden");
      process.env.SPECDRIVEN_DEBUG = "1";
      getLogger("automerge").debug("shown");
    } finally {
      console.log = original;
      if (saved === undefined) delete process.env.SPECDRIVEN_DEBUG;
      else process.env.SPECDRIVEN_DEBUG = saved;
    }
    expect(lines).toEqual(["[automerge] shown"]);
  });

  test("mirrors entries to OTEL logs, correlated to the active span", async () => {
    const { logRecords } = startInMemory();
    let traceId = "";
    await withSpan("tick", {}, async (span) => {
      traceId = span.spanContext().traceId;
      getLogger("netsync").info("absorbed remote operations", { file: "specs/a.feature.md" });
    });
    const records = logRecords.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    const record = records[0]!;
    expect(record.body).toBe("absorbed remote operations");
    expect(record.severityText).toBe("INFO");
    expect(record.attributes["file"]).toBe("specs/a.feature.md");
    expect(record.spanContext?.traceId).toBe(traceId);
    expect(record.resource.attributes["service.name"]).toBe("specdriven");
  });

  test("debug records reach the OTEL sink even without SPECDRIVEN_DEBUG", () => {
    const saved = process.env.SPECDRIVEN_DEBUG;
    delete process.env.SPECDRIVEN_DEBUG;
    try {
      const { logRecords } = startInMemory();
      getLogger("automerge").debug("saved incremental chunk", { bytes: 42 });
      const records = logRecords.getFinishedLogRecords();
      expect(records).toHaveLength(1);
      expect(records[0]!.severityText).toBe("DEBUG");
    } finally {
      if (saved === undefined) delete process.env.SPECDRIVEN_DEBUG;
      else process.env.SPECDRIVEN_DEBUG = saved;
    }
  });
});

describe("initTelemetry", () => {
  test("stays inert without an OTLP endpoint", () => {
    for (const k of OTEL_ENV) delete process.env[k];
    expect(initTelemetry()).toBe(false);
    expect(telemetryActive()).toBe(false);
  });

  test("starts against a configured endpoint, exports, and is idempotent", async () => {
    // A stand-in OTLP collector, so the final flush has somewhere real to go.
    const posts: string[] = [];
    const collector = Bun.serve({
      port: 0,
      fetch: (req) => {
        posts.push(new URL(req.url).pathname);
        return new Response(null, { status: 200 });
      },
    });
    try {
      for (const k of OTEL_ENV) delete process.env[k];
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://localhost:${collector.port}`;
      expect(initTelemetry()).toBe(true);
      expect(telemetryActive()).toBe(true);
      expect(initTelemetry()).toBe(true);
      await withSpan("exported", {}, async () => {});
      await shutdownTelemetry(); // flushes the batch processors
      expect(posts).toContain("/v1/traces");
      expect(posts).toContain("/v1/logs"); // the "export enabled" log record
    } finally {
      collector.stop(true);
    }
  });

  test("respects the OTEL_SDK_DISABLED off switch", () => {
    for (const k of OTEL_ENV) delete process.env[k];
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";
    process.env.OTEL_SDK_DISABLED = "true";
    expect(initTelemetry()).toBe(false);
    expect(telemetryActive()).toBe(false);
  });

  test("an endpoint that is not an http(s) url is ignored, not exported to", () => {
    for (const k of OTEL_ENV) delete process.env[k];
    // Seen in the wild: a profile exporting `…_ENDPOINT=true`.
    process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT = "true";
    expect(initTelemetry()).toBe(false);
    expect(telemetryActive()).toBe(false);
  });
});

describe("shutdownTelemetry", () => {
  test("restores the inert no-op globals", async () => {
    const { spans } = startInMemory();
    await withSpan("before", {}, async () => {});
    expect(spans.getFinishedSpans()).toHaveLength(1);
    await shutdownTelemetry();
    expect(telemetryActive()).toBe(false);
    // Shutdown clears the in-memory exporter; a span after shutdown must not
    // reach it either.
    await withSpan("after", {}, async () => {});
    expect(spans.getFinishedSpans()).toHaveLength(0);
    expect(trace.getTracerProvider().constructor.name).not.toBe("BasicTracerProvider");
  });
});

describe("errorAttributes", () => {
  test("maps Errors and non-Errors to exception attributes", () => {
    const attrs = errorAttributes(new Error("boom"));
    expect(attrs["exception.type"]).toBe("Error");
    expect(attrs["exception.message"]).toBe("boom");
    expect(typeof attrs["exception.stacktrace"]).toBe("string");
    expect(errorAttributes("plain")).toEqual({ "exception.message": "plain" });
  });
});

describe("file sink", () => {
  const logPath = (dir: string) => join(dir, "specdriven.log");

  /** Point the sink at a fresh temp dir; unset the preload's off switch. */
  async function fileSinkDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "specdriven-otel-logs-"));
    delete process.env.SPECDRIVEN_LOG_FILE; // absent = on (the default)
    process.env.SPECDRIVEN_LOG_DIR = dir;
    return dir;
  }

  test("is on by default and records every level, debug included", async () => {
    const dir = await fileSinkDir();
    try {
      getLogger("reload").info("pulled", { files: 2 });
      getLogger("automerge").debug("saved chunk", { bytes: 42 });
      getLogger("netsync").error("boom");
      const lines = (await Bun.file(logPath(dir)).text()).trim().split("\n");
      expect(lines).toHaveLength(3);
      expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T[0-9:.]+Z INFO {2}\[reload\] pulled files=2$/);
      expect(lines[1]).toContain("DEBUG [automerge] saved chunk bytes=42");
      expect(lines[2]).toContain("ERROR [netsync] boom");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("SPECDRIVEN_LOG_FILE=0 turns the file sink off", async () => {
    const dir = await fileSinkDir();
    try {
      process.env.SPECDRIVEN_LOG_FILE = "0";
      getLogger("reload").info("not on disk");
      expect(await Bun.file(logPath(dir)).exists()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("rotates by size and drops the oldest file past the limit", async () => {
    const dir = await fileSinkDir();
    try {
      process.env.SPECDRIVEN_LOG_MAX_BYTES = "1"; // every line rotates
      process.env.SPECDRIVEN_LOG_MAX_FILES = "3";
      const log = getLogger("rotate");
      for (const n of [1, 2, 3, 4, 5]) log.info(`line ${n}`);
      expect(await Bun.file(logPath(dir)).text()).toContain("line 5");
      expect(await Bun.file(`${logPath(dir)}.1`).text()).toContain("line 4");
      expect(await Bun.file(`${logPath(dir)}.2`).text()).toContain("line 3");
      expect(await Bun.file(`${logPath(dir)}.3`).exists()).toBe(false); // dropped
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("lines inside a traced span carry trace and span ids", async () => {
    const dir = await fileSinkDir();
    try {
      const { spans } = startInMemory();
      await withSpan("tick", {}, async () => {
        getLogger("reload").info("inside");
      });
      const finished = spans.getFinishedSpans()[0]!;
      const line = (await Bun.file(logPath(dir)).text()).trim();
      expect(line).toContain(`trace=${finished.spanContext().traceId}`);
      expect(line).toContain(`span=${finished.spanContext().spanId}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// specs/app/observability.feature.md "A slow step is logged with how long it
// took": without a collector the log is the only place a duration can be read.
describe("durations in the log", () => {
  const SLOW = "SPECDRIVEN_SLOW_SPAN_MS";
  const savedSlow = process.env[SLOW];
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "specdriven-perf-logs-"));
    delete process.env.SPECDRIVEN_LOG_FILE;
    process.env.SPECDRIVEN_LOG_DIR = dir;
  });

  afterEach(async () => {
    if (savedSlow === undefined) delete process.env[SLOW];
    else process.env[SLOW] = savedSlow;
    await rm(dir, { recursive: true, force: true });
  });

  const lines = async (): Promise<string[]> => {
    const file = Bun.file(join(dir, "specdriven.log"));
    return (await file.exists()) ? (await file.text()).trim().split("\n") : [];
  };
  const number = (line: string, key: string): number => Number(new RegExp(` ${key.replace(".", "\\.")}=(\\d+)`).exec(line)?.[1]);

  test("a span that ran long leaves a line with its duration and attributes", async () => {
    process.env[SLOW] = "20";
    await withSpan("demo.slow", { "specdriven.dir": "/data" }, async (span) => {
      await Bun.sleep(40);
      span.setAttributes({ "demo.files": 3 });
    });
    const [line] = await lines();
    expect(line).toContain("DEBUG [perf] demo.slow duration_ms=");
    expect(number(line!, "duration_ms")).toBeGreaterThanOrEqual(35);
    expect(line).toContain('specdriven.dir="/data"');
    expect(line).toContain("demo.files=3");
  });

  test("a span that was quick leaves none, and neither does a quiet one", async () => {
    process.env[SLOW] = "500";
    await withSpan("demo.quick", {}, () => 1);
    process.env[SLOW] = "0";
    await withSpan("demo.quiet", {}, () => Bun.sleep(5), { quiet: true });
    expect(await lines()).toEqual([]);
  });

  test("a span that fails is timed all the same", async () => {
    process.env[SLOW] = "0";
    await expect(
      withSpan("demo.failing", {}, () => {
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    expect((await lines())[0]).toContain("[perf] demo.failing duration_ms=");
  });

  test("a document store step that ran long is logged too", async () => {
    process.env[SLOW] = "0";
    const data = await mkdtemp(join(tmpdir(), "specdriven-perf-data-"));
    try {
      await mkdir(join(data, "specs"), { recursive: true });
      await writeFile(join(data, "specs/a.feature.md"), "# A\n\n## S @v1\n\nbody\n");
      await importDrift(data);
      const logged = await lines();
      expect(logged.some((l) => l.includes("[perf] automerge.create_doc duration_ms="))).toBe(true);
      expect(logged.some((l) => l.includes("[perf] sync.import_drift duration_ms=") && l.includes("sync.imported=1"))).toBe(true);
    } finally {
      await rm(data, { recursive: true, force: true });
    }
  });

  // "A sync tick is logged with where its time went": one line a tick, and
  // each git step says how long it took.
  test("a sync tick's line says where its time went", async () => {
    const root = await mkdtemp(join(tmpdir(), "specdriven-perf-tick-"));
    const fakeGit = installFakeGit({
      async pull() {
        await Bun.sleep(30);
        return { ok: true, conflictedFiles: [], message: "Already up to date." };
      },
    });
    try {
      await Bun.write(join(root, "specs/seed.feature.md"), "# Seed\n\n## Story @v1 [proposed]\n\n- line\n");
      await syncDataDir(root);
      await syncDataDir(root);
      await syncDataDir(root);
      const logged = await lines();
      const pull = logged.find((l) => l.includes("[git] pull "))!;
      expect(number(pull, "git.duration_ms")).toBeGreaterThanOrEqual(25);
      const ticks = logged.filter((l) => l.includes("DEBUG [reload] tick "));
      expect(ticks).toHaveLength(3);
      for (const key of ["waited", "pull", "prepare", "drift", "pages", "plugins", "push", "total"]) {
        expect(ticks[0]).toContain(` sync.${key}_ms=`);
      }
      expect(number(ticks[0]!, "sync.pull_ms")).toBeGreaterThanOrEqual(25);
      expect(number(ticks[0]!, "sync.total_ms")).toBeGreaterThanOrEqual(number(ticks[0]!, "sync.pull_ms"));
      // The first tick imports the seed, the second finds it settled, the
      // third does not load it at all (automerge/driftCache.ts).
      expect(ticks.map((l) => [number(l, "sync.docs_loaded"), number(l, "sync.docs_skipped")])).toEqual([
        [1, 0],
        [1, 0],
        [0, 1],
      ]);
      // The tick's own line stands for its span: no second one.
      expect(logged.some((l) => l.includes("[perf] sync.tick"))).toBe(false);
    } finally {
      fakeGit.restore();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("sync instrumentation", () => {
  test("importDrift traces the drift pass and the document import under it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "specdriven-otel-drift-"));
    try {
      await mkdir(join(dir, "specs"), { recursive: true });
      await writeFile(join(dir, "specs/a.feature.md"), "# A\n\n## S @v1\n\nbody\n");
      const { spans } = startInMemory();
      await importDrift(dir);
      const finished = spans.getFinishedSpans();
      const drift = finished.find((s) => s.name === "sync.import_drift")!;
      const create = finished.find((s) => s.name === "automerge.create_doc")!;
      expect(drift.attributes["sync.imported"]).toBe(1);
      expect(create.attributes["specdriven.file"]).toBe("specs/a.feature.md");
      expect(create.parentSpanContext?.spanId).toBe(drift.spanContext().spanId);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The spans are under test, not git: the tick runs on a fake one, whose
  // pull and push still go through the traced facade.
  test("a sync tick traces pull, drift and push as one trace", async () => {
    const root = await mkdtemp(join(tmpdir(), "specdriven-otel-tick-"));
    const fakeGit = installFakeGit();
    try {
      await Bun.write(join(root, "specs/seed.feature.md"), "# Seed\n\n## Story @v1 [proposed]\n\n- line\n");
      const { spans } = startInMemory();
      await syncDataDir(root);
      const finished = spans.getFinishedSpans();
      const names = finished.map((s) => s.name);
      expect(names).toContain("sync.tick");
      expect(names).toContain("git.pull");
      expect(names).toContain("sync.import_drift");
      expect(names).toContain("git.sync_saved_changes");
      const tick = finished.find((s) => s.name === "sync.tick")!;
      // Every step of the tick belongs to the tick's trace.
      for (const name of ["git.pull", "sync.import_drift", "git.sync_saved_changes"]) {
        const child = finished.find((s) => s.name === name)!;
        expect(child.spanContext().traceId).toBe(tick.spanContext().traceId);
      }
      expect(tick.attributes["sync.pull.ok"]).toBe(true);
      // The tick imported the seed and pushed the new document chunks.
      const drift = finished.find((s) => s.name === "sync.import_drift")!;
      expect(drift.attributes["sync.imported"]).toBe(1);
      expect(tick.attributes["sync.pushed"]).toBe(true);
    } finally {
      fakeGit.restore();
      await rm(root, { recursive: true, force: true });
    }
  });
});
