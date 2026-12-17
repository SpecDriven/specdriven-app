// Commands of a plugin that belong to no tab (specs/app/plugins.feature.md
// "A plugin adds a command"): a key, a command palette entry or both — the
// Pomodoro's `p` and "Stop Pomodoro", say. A tab's own keys go with the tab
// (TabPlugin.shortcuts) and turn the sidebar to it first; these work
// whatever the sidebar shows. App turns them into its shortcuts with
// `commandShortcuts`, so they follow its rules: a single key is quiet behind
// a dialog and while typing, and the palette lists them as its commands.

import type { ReactNode } from "react";
import type { Shortcut } from "../../frontend/shortcuts";
import type { ShellApp } from "./shellWidgets";
import { Registry } from "./tabs";

export interface ShellCommand {
  id: string;
  label: string;
  /** The key or keys; `[]` for a command only the palette offers. */
  keys: string | string[];
  /** The cheat sheet's section; "Actions" when absent. */
  group?: string;
  /** The palette row's icon. */
  icon?: ReactNode;
  /** Where it sits among the plugins' commands; ties by id. */
  order: number;
  /** Only while this holds — "Stop Pomodoro" while a timer runs, say. */
  when?(): boolean;
  run(app: ShellApp): void;
}

/** The registered commands, in order. */
export const commands = new Registry<ShellCommand>((c) => c.order);

/** When the shell lets a command's key fire, and when the palette may list it. */
export interface CommandGate {
  keys(): boolean;
  palette(): boolean;
}

/**
 * The commands as the shell's shortcuts: gated by the shell's own rules and
 * by each command's `when`, never firing while typing, and a palette-only
 * command left out of the cheat sheet.
 */
export function commandShortcuts(all: readonly ShellCommand[], gate: CommandGate, app: ShellApp): Shortcut[] {
  return all.map((c) => {
    const keyless = Array.isArray(c.keys) && c.keys.length === 0;
    return {
      id: c.id,
      keys: c.keys,
      label: c.label,
      group: c.group ?? "Actions",
      ...(keyless ? { hidden: true } : {}),
      when: () => gate.keys() && (c.when?.() ?? true),
      palette: () => gate.palette() && (c.when?.() ?? true),
      run: () => c.run(app),
    };
  });
}

declare module "../kernel" {
  interface Services {
    commands: Registry<ShellCommand>;
  }
}
