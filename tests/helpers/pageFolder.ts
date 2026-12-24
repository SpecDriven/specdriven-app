// The marketplace plugins that show one of the app's page folders, as the
// app mounts them: the Roadmap (specs/app/roadmap.feature.md) and Tasks
// (specs/app/tasks.feature.md) are such plugins, and their host halves are
// `pageFolderHost("<folder>")` from the plugin SDK — the roadmap's nothing
// else, the tasks' with an estimate of its own. The folder, its routes and
// its sync pass are the app's, so their tests mount them this way, where a
// built-in's have its switch.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ListTodo } from "lucide-react";
import { host } from "../../src/plugins/host/loader";
import type { PageFolderTab } from "../../src/plugins/sdk/client";
import { pageFolderHost } from "../../src/plugins/sdk/host";

/** The tab the tasks plugin describes: the one folder with projects and a Done button. */
export const TASKS_TAB: PageFolderTab = {
  folder: "tasks",
  title: "Tasks",
  noun: "task",
  empty: "No tasks yet",
  done: true,
  ordered: true,
  projects: true,
  icon: ListTodo,
  shortcut: "g t",
  order: 20,
};

/** Runs with the folder's plugin mounted, and takes it out again. */
export async function withPageFolder<T>(folder: string, run: () => T | Promise<T>): Promise<T> {
  const scope = host.plugin(pageFolderHost(folder));
  await scope.ready;
  try {
    return await run();
  } finally {
    await scope.dispose();
  }
}

/**
 * Put a plugin with a folder of its own in the settings home, as one from
 * the marketplace is installed: off until switched on, with one route,
 * `/api/<id>`, and a folder `<id>` it makes on a sync of the data folder.
 */
export async function installFolderPlugin(home: string, id: string): Promise<void> {
  const dir = join(home, "plugins", id);
  await mkdir(join(dir, "dist"), { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: id,
      version: "1.0.0",
      type: "module",
      specdriven: { id, api: "1", host: "./dist/host.js", defaultEnabled: false },
    }),
  );
  await writeFile(
    join(dir, "dist", "host.js"),
    `import { mkdir } from "node:fs/promises";
    import { join } from "node:path";
    export default {
      name: ${JSON.stringify(id)},
      inject: ["routes", "sync"],
      apply(ctx) {
        ctx.effect(() => ctx.need("routes").add("GET", ${JSON.stringify(`/api/${id}`)}, () => Response.json({})));
        ctx.effect(() => ctx.need("sync").drift(async (dir) => {
          await mkdir(join(dir, ${JSON.stringify(id)}), { recursive: true });
          return null;
        }));
      },
    };`,
  );
}
