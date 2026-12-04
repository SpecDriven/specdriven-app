// The Worker's own heap, read over the inspector that `wrangler dev` opens
// (port 9229). Process memory says little here — it is the whole runtime,
// SQLite's page cache and every object ever woken — so the 128 MB question
// is asked of V8 directly: what is in use before and after, and the most seen
// while the work ran. workerd's inspector does not answer a request to
// collect garbage, so "after" still holds whatever V8 has not yet thrown
// away: read the numbers as upper bounds on what the work needs.

const INSPECTOR = process.env.SPIKE_INSPECTOR ?? "ws://127.0.0.1:9229/ws";

export interface Heap {
  /** JavaScript heap in use, MB. */
  usedMb: number;
  /** Memory behind ArrayBuffers and WebAssembly memories, MB (0 where V8 does not report it). */
  buffersMb: number;
}

const mb = (bytes: number): number => Math.round((bytes / 1024 / 1024) * 10) / 10;

export class Inspector {
  readonly #ws: WebSocket;
  #next = 1;
  readonly #waiting = new Map<number, (result: Record<string, unknown>) => void>();

  private constructor(ws: WebSocket) {
    this.#ws = ws;
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: unknown; result?: Record<string, unknown> };
      // Only an answer to a request this client sent, and still waits for, is acted on.
      if (typeof message.id !== "number") return;
      const answered = this.#waiting.get(message.id);
      if (typeof answered !== "function") return;
      this.#waiting.delete(message.id);
      answered(message.result ?? {});
    });
  }

  static async open(): Promise<Inspector> {
    const ws = new WebSocket(INSPECTOR);
    await new Promise<void>((done, fail) => {
      ws.addEventListener("open", () => done());
      ws.addEventListener("error", () => fail(new Error(`no inspector at ${INSPECTOR}`)));
    });
    return new Inspector(ws);
  }

  #send(method: string): Promise<Record<string, unknown>> {
    const id = this.#next++;
    this.#ws.send(JSON.stringify({ id, method }));
    return new Promise((done) => this.#waiting.set(id, done));
  }

  async heap(): Promise<Heap> {
    const usage = await this.#send("Runtime.getHeapUsage");
    return { usedMb: mb(Number(usage.usedSize ?? 0)), buffersMb: mb(Number(usage.backingStorageSize ?? 0)) };
  }

  /** Run `work`, sampling the heap meanwhile; the samples only land between the Worker's own turns. */
  async during<T>(work: () => Promise<T>): Promise<{ value: T; before: Heap; peak: Heap; after: Heap }> {
    const before = await this.heap();
    let peak = before;
    let running = true;
    const sampler = (async () => {
      while (running) {
        const now = await this.heap();
        if (now.usedMb + now.buffersMb > peak.usedMb + peak.buffersMb) peak = now;
        await Bun.sleep(10);
      }
    })();
    const value = await work();
    running = false;
    await sampler;
    const after = await this.heap();
    return { value, before, peak, after };
  }

  close(): void {
    this.#ws.close();
  }
}
