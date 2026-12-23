// Local state lives in .specdriven/settings.yaml — in the project root, or in
// the user's home directory as a fallback (specs/ui/app-start.feature.md). A
// settings.json from before the file was YAML is still read, and converted
// when the app starts (src/server/settingsUpgrade.ts).
// Per specs/ui/app-start.feature.md: if it doesn't name the last data repo,
// the UI must ask the user for one.
//
// What the settings are — their shape, their files' paths, the rules that
// normalize and upgrade them — is settingsModel.ts, re-exported here. The
// functions below read and write the file: each is the Promise form of a
// program of the Settings service (src/server/persistence/Settings.ts).

import { run } from "./persistence/runtime";
import { Settings } from "./persistence/Settings";
import { mergeChanges } from "./settingsMerge";
import type { SettingsFileView, SpecDrivenState } from "./settingsModel";
import { currentWorkspace, folderOf, noteSettingsFolder, setWorkspaceFolder, withFolder } from "./workspace";

export * from "./settingsModel";

/**
 * The root is a checkout of this app's own source — the specdriven-app repo or
 * one of its worktrees, known by its package.json name. A dev server run from
 * there always keeps its settings in the home file
 * (specs/ui/app-start.feature.md "Settings file"), so every checkout and
 * worktree shares the user's one settings file instead of growing its own.
 */
export async function isAppCheckout(rootDir: string): Promise<boolean> {
  return run(Settings.use((settings) => settings.isAppCheckout(rootDir)));
}

/**
 * The home file is the only settings file for this root: in the desktop app,
 * and in a run from the app's own source checkout
 * (specs/ui/app-start.feature.md "Settings file").
 */
export async function homeSettingsOnly(rootDir: string): Promise<boolean> {
  return run(Settings.use((settings) => settings.homeSettingsOnly(rootDir)));
}

/**
 * The directory holding the settings file writeState would write to:
 * <root>/.specdriven, unless only ~/.specdriven/settings.yaml exists (same
 * rule as writeState). Local, non-git session records live beside the
 * settings (src/server/agent.ts). No legacy-file migration here: a stale
 * plain `.specdriven` file blocks creating the directory until the next
 * settings save moves it aside.
 */
export async function settingsDirectory(rootDir: string = process.cwd()): Promise<string> {
  return run(Settings.use((settings) => settings.directory(rootDir)));
}

/**
 * The project settings file wins; the home one is the fallback, so one
 * settings file can serve every checkout (specs/ui/app-start.feature.md). A
 * leftover .specdriven file from the old layout still reads, and is migrated
 * on the next write.
 */
export async function readState(rootDir: string = process.cwd()): Promise<SpecDrivenState> {
  // A window's request (workspace.ts) reads the shared settings with that
  // window's folder as the open one. Taken before the read: what runs after
  // an await is this call chain's again, but nothing needs to rely on it.
  const workspace = currentWorkspace();
  const state = await run(Settings.use((settings) => settings.read(rootDir)));
  const read = workspace ? withFolder(state, workspace.folder) : state;
  readings.set(read, { rootDir, state: structuredClone(read) });
  return read;
}

/**
 * What readState handed out, as it was then, by the object it handed out:
 * writeState tells from it what its caller changed.
 */
const readings = new WeakMap<object, { rootDir: string; state: SpecDrivenState }>();

/** The settings file readState reads, or null when there is none anywhere. */
export async function settingsFile(rootDir: string = process.cwd()): Promise<string | null> {
  return run(Settings.use((settings) => settings.file(rootDir)));
}

/**
 * The user's settings file, ~/.specdriven/settings.yaml, as the User info
 * dialog's "View settings file…" shows it (specs/app/user-info-settings
 * .feature.md "view the settings file"): the file as written — no upgrade,
 * no normalizing — so the view matches what is on disk. Always the home
 * file, never a project one — its settings.json while that has not been
 * converted; `activePath` names the file readState reads when that is a
 * different one.
 */
export async function readSettingsFileView(rootDir: string = process.cwd()): Promise<SettingsFileView> {
  return run(Settings.use((settings) => settings.fileView(rootDir)));
}

/**
 * Writes back to whichever settings file readState would pick up, so
 * settings stay where the user keeps them; with none anywhere, the project
 * one is created.
 *
 * Settings that readState handed out are written as what changed in them
 * since (settingsMerge.ts): the caller may have taken a while — a folder
 * was made, a plugin installed — and what another writer stored meanwhile,
 * in keys this one left alone, stays. Settings put together afresh are
 * written whole, as is everything while the file is not there or does not
 * parse.
 */
export async function writeState(
  state: SpecDrivenState,
  rootDir: string = process.cwd(),
): Promise<void> {
  // A window's write (workspace.ts): the folder the state names is that
  // window's from here on — a folder switch is such a write — and the file
  // keeps it as the folder a run without windows opens.
  const workspace = currentWorkspace();
  const reading = readings.get(state);
  const before = reading?.rootDir === rootDir ? reading.state : null;
  const next = structuredClone(state);
  if (workspace) {
    setWorkspaceFolder(workspace, folderOf(state));
    noteSettingsFolder(folderOf(state));
  }
  if (before === null) await run(Settings.use((settings) => settings.write(state, rootDir)));
  else {
    await run(
      Settings.use((settings) =>
        settings.update(rootDir, (now) =>
          now === null ? next : mergeChanges(workspace ? withFolder(now, workspace.folder) : now, before, next),
        ),
      ),
    );
  }
  // Written again, the same settings carry what changed since this write.
  if (reading) readings.set(state, { rootDir, state: next });
}

/**
 * Change the settings in one step: `change` is given them as the file has
 * them now and answers what to write, or null to leave the file. Nothing
 * another writer stores can come between the read and the write, so this is
 * how a part of the file is changed (a plugin's section, one list). A
 * window's request sees and stores its own folder as the open one, as
 * readState and writeState do. Resolves to the settings written, or as they
 * are when nothing was.
 */
export async function updateState(
  change: (state: SpecDrivenState) => SpecDrivenState | null,
  rootDir: string = process.cwd(),
): Promise<SpecDrivenState> {
  const workspace = currentWorkspace();
  let seen: SpecDrivenState = {};
  const written = await run(
    Settings.use((settings) =>
      settings.update(rootDir, (now) => {
        seen = workspace ? withFolder(now ?? {}, workspace.folder) : (now ?? {});
        return change(seen);
      }),
    ),
  );
  if (written && workspace) {
    setWorkspaceFolder(workspace, folderOf(written));
    noteSettingsFolder(folderOf(written));
  }
  return written ?? seen;
}
