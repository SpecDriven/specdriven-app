// Spike B: the app's own document store (src/server/persistence/DocStore.ts,
// unchanged) inside a Durable Object, reading and writing Automerge chunk
// files in the object's SQLite file store. One Effect runtime per object —
// a module-level one would be shared by every object in the isolate.

import * as A from "@automerge/automerge";
import { Effect, Layer, ManagedRuntime } from "effect";
import { DocStore } from "../../../../src/server/persistence/DocStore";
import { sqlFileSystemLayer } from "./effectFs";
import type { SqlFiles } from "./sqlFs";

const DATA_DIR = "/repo";

export class DocsSpike {
  readonly #runtime: ManagedRuntime.ManagedRuntime<DocStore, never>;
  /** Documents kept loaded, as an awake object would keep the ones in use. */
  readonly #held = new Map<string, A.Doc<unknown>>();

  constructor(files: SqlFiles) {
    this.#runtime = ManagedRuntime.make(DocStore.layer.pipe(Layer.provide(sqlFileSystemLayer(files))));
  }

  #run<T, E>(program: (store: DocStore["Service"]) => Effect.Effect<T, E>): Promise<T> {
    return this.#runtime.runPromise(DocStore.use(program));
  }

  /** Load every document the repo holds and keep them in memory. */
  async loadAll(): Promise<Record<string, unknown>> {
    const started = Date.now();
    const dirs = await this.#run((store) => store.listDirs(DATA_DIR));
    let chunks = 0;
    let chunkBytes = 0;
    let skipped = 0;
    let changes = 0;
    for (const dir of dirs) {
      const loaded = await this.#run((store) => store.loadRaw(DATA_DIR, dir));
      if (!loaded) continue;
      this.#held.set(dir, loaded.doc);
      chunks += loaded.chunks.length;
      chunkBytes += loaded.chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
      skipped += loaded.skippedChunks.length;
      changes += A.getAllChanges(loaded.doc).length;
    }
    return { documents: this.#held.size, directories: dirs.length, chunks, chunkBytes, skipped, changes, ms: Date.now() - started };
  }

  drop(): { dropped: number } {
    const dropped = this.#held.size;
    for (const doc of this.#held.values()) A.free(doc);
    this.#held.clear();
    return { dropped };
  }

  /** Edit one feature through the store, as a save does: change, write the delta, read it back. */
  async editOne(note: string): Promise<Record<string, unknown>> {
    const features = await this.#run((store) => store.list(DATA_DIR, "features", "specs", ".feature.md"));
    const fileName = features[0];
    if (!fileName) return { error: "the repo holds no feature document" };
    const loaded = await this.#run((store) => store.load<{ description?: string }>(DATA_DIR, "features", fileName));
    if (!loaded) return { error: `no document for ${fileName}` };
    const before = String(loaded.doc.description ?? "");
    const edited = A.change(loaded.doc, (doc) => {
      if (typeof doc.description === "string") A.updateText(doc as never, ["description"], `${before}\n${note}`);
      else doc.description = note;
    });
    await this.#run((store) => store.save(DATA_DIR, "features", fileName, edited, loaded.heads));
    const again = await this.#run((store) => store.load<{ description?: string }>(DATA_DIR, "features", fileName));
    return {
      fileName,
      docId: loaded.docId,
      saved: String(again?.doc.description ?? "").endsWith(note),
      headsMoved: JSON.stringify(again?.heads) !== JSON.stringify(loaded.heads),
    };
  }
}
