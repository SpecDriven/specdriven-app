// The shell's own places for a plugin (specs/app/plugins.feature.md "A
// plugin puts a widget in the sidebar"): a plugin that belongs to no tab —
// the Pomodoro timer, the `pomodoro` plugin of the SpecDriven/plugins index —
// registers a widget, and App renders its parts where the shell has room for
// them, whichever tab the sidebar shows: an icon in the sidebar's header, a
// panel under the search box, a chip at the foot of the collapsed rail. Each
// part is optional and renders nothing when it has nothing to show.

import type { ComponentType } from "react";
import { Registry } from "./tabs";

/** What the shell lends a widget, and a command (./commands.ts), while it runs. */
export interface ShellApp {
  /** Open the Settings page — at a plugin's section when given its id. */
  openSettings(sectionId?: string): void;
  /** Bring the sidebar back: the rail's chip was clicked. */
  expandSidebar(): void;
  /** The folder selected in the Specs tree (`specs/billing`), or null for none — where a command that creates features puts them. */
  selectedFolder(): string | null;
}

export interface ShellWidgetProps {
  app: ShellApp;
}

/** One plugin's parts of the shell. */
export interface ShellWidget {
  id: string;
  /** Where its parts sit among the other widgets'; ties by id. */
  order: number;
  /** An icon in the sidebar's header, left of the pane toggles. */
  SidebarHeader?: ComponentType<ShellWidgetProps>;
  /** A panel under the sidebar's search box, above the tabs. */
  SidebarPanel?: ComponentType<ShellWidgetProps>;
  /** A chip at the foot of the collapsed rail. */
  Rail?: ComponentType<ShellWidgetProps>;
}

/** The registered widgets, in order. */
export const shellWidgets = new Registry<ShellWidget>((w) => w.order);

/** The widgets with a part for one place, in order. */
export function widgetsWith(
  all: readonly ShellWidget[],
  part: "SidebarHeader" | "SidebarPanel" | "Rail",
): ShellWidget[] {
  return all.filter((w) => w[part] !== undefined);
}

declare module "../kernel" {
  interface Services {
    shellWidgets: Registry<ShellWidget>;
  }
}
