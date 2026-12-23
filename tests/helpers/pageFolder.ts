// A marketplace plugin that shows one of the app's page folders, as the app
// mounts it: the Roadmap (specs/app/roadmap.feature.md) is one, and its host
// half is `pageFolderHost("roadmap")` from the plugin SDK and nothing else.
// The folder, its routes and its sync pass are the app's, so their tests
// mount them this way, where a built-in's have its switch.

import { host } from "../../src/plugins/host/loader";
import { pageFolderHost } from "../../src/plugins/sdk/host";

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
