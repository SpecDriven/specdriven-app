// The open window's plugin gate, reachable without importing the loader: the
// SDK hands it to plugins, and the loader imports the SDK, so the loader sets
// it here at load (src/plugins/host/loader.ts pluginGate).
import type { PluginGate } from "./services";

let current: () => PluginGate | undefined = () => undefined;

/** The loader's answer for the current request's window. */
export function setPluginGateSource(source: () => PluginGate | undefined): void {
  current = source;
}

/** The plugins the current request's window may reach; none while ungated. */
export function pluginGate(): PluginGate | undefined {
  return current();
}
