// The Tasks tab (specs/app/tasks.feature.md): what it is called, where it
// sits and what its pages can do.

import { ListTodo } from "lucide-react";
import type { PageFolderTab } from "../../sdk/client";
import { PLUGIN_ID } from "./ids";

export const TASKS_TAB: PageFolderTab = {
  folder: PLUGIN_ID,
  title: "Tasks",
  noun: "task",
  placeholder: "Ship v2",
  empty: "No tasks yet",
  done: true,
  ordered: true,
  projects: true,
  icon: ListTodo,
  shortcut: "g t",
  order: 20,
};
