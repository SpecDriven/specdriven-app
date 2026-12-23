// The Roadmap tab (specs/app/roadmap.feature.md): what it is called, where
// it sits and what its pages can do.

import { Map as MapIcon } from "lucide-react";
import type { PageFolderTab } from "../../sdk/client";

export const ROADMAP_TAB: PageFolderTab = {
  folder: "roadmap",
  title: "Roadmap",
  noun: "page",
  empty: "No roadmap pages yet",
  done: false,
  ordered: true,
  archivable: true,
  icon: MapIcon,
  shortcut: "g r",
  order: 10,
};
