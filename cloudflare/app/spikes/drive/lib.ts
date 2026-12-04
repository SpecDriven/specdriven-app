// What the driver scripts share: reaching the spike Worker under `wrangler
// dev`, and reading what its workerd processes used. Local workerd enforces
// neither the 128 MB memory limit nor the CPU limit, so both are measured
// from outside, off /proc (Linux only).

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { Inspector, type Heap } from "./heap";

export const WORKER = process.env.SPIKE_WORKER ?? "http://127.0.0.1:8799";

const TICKS_PER_SECOND = 100;

function workerdPids(): number[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("workerd");
      } catch {
        return false;
      }
    })
    .map(Number);
}

function cpuMs(pid: number): number {
  // utime and stime are fields 14 and 15; the command name may hold spaces, so count from its closing bracket.
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return ((Number(fields[11]) + Number(fields[12])) * 1000) / TICKS_PER_SECOND;
}

function memoryKb(pid: number, key: "VmRSS" | "VmHWM"): number {
  const line = readFileSync(`/proc/${pid}/status`, "utf8").split("\n").find((l) => l.startsWith(`${key}:`));
  return line ? Number(line.replace(/\D+/g, "")) : 0;
}

export interface Measured<T> {
  label: string;
  wallMs: number;
  /** CPU time all workerd processes used meanwhile: the Worker's own, plus the runtime's. */
  cpuMs: number;
  /** Resident memory of the busiest workerd process before, at its peak during, and after. */
  rssBeforeMb: number;
  rssPeakMb: number;
  rssAfterMb: number;
  /** The Worker's own heap (JavaScript plus buffers), where the inspector could be reached. */
  heap?: { before: Heap; peak: Heap; after: Heap };
  value: T;
}

const mb = (kb: number): number => Math.round((kb / 1024) * 10) / 10;

export async function measure<T>(label: string, work: () => Promise<T>): Promise<Measured<T>> {
  const pids = workerdPids();
  for (const pid of pids) {
    try {
      writeFileSync(`/proc/${pid}/clear_refs`, "5"); // start the peak again from here
    } catch {
      // Not allowed: the peak is then the process's lifetime peak.
    }
  }
  const cpuBefore = new Map(pids.map((pid) => [pid, cpuMs(pid)]));
  const rssBefore = new Map(pids.map((pid) => [pid, memoryKb(pid, "VmRSS")]));
  const started = performance.now();
  const inspector = await Inspector.open().catch(() => null);
  const sampled = inspector ? await inspector.during(work) : null;
  inspector?.close();
  const value = sampled ? sampled.value : await work();
  const wallMs = Math.round(performance.now() - started);
  let cpu = 0;
  let busiest = pids[0]!;
  let busiestCpu = -1;
  for (const pid of pids) {
    const used = cpuMs(pid) - cpuBefore.get(pid)!;
    cpu += used;
    if (used > busiestCpu) {
      busiestCpu = used;
      busiest = pid;
    }
  }
  const result = {
    label,
    wallMs,
    cpuMs: Math.round(cpu),
    rssBeforeMb: mb(rssBefore.get(busiest)!),
    rssPeakMb: mb(memoryKb(busiest, "VmHWM")),
    rssAfterMb: mb(memoryKb(busiest, "VmRSS")),
    heap: sampled ? { before: sampled.before, peak: sampled.peak, after: sampled.after } : undefined,
    value,
  };
  const total = (heap: Heap): number => Math.round((heap.usedMb + heap.buffersMb) * 10) / 10;
  console.log(
    `${label}: ${result.wallMs} ms wall, ${result.cpuMs} ms cpu` +
      (result.heap
        ? `, heap ${total(result.heap.before)} → peak ${total(result.heap.peak)} → ${total(result.heap.after)} MB`
        : `, rss ${result.rssBeforeMb} → peak ${result.rssPeakMb} → ${result.rssAfterMb} MB`),
  );
  return result;
}

export async function call<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${WORKER}${path}`, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${text.slice(0, 2000)}`);
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}
