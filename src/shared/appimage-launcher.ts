import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
export function legacyAppImageLauncher(image: string) {
  return `#!/bin/sh\n# Tot managed desktop launcher\nexec env -u ELECTRON_RUN_AS_NODE APPIMAGE_EXTRACT_AND_RUN=1 ${quote(image)} "$@"\n`;
}

export function appImageLauncher(image: string, cache: string) {
  return `#!/bin/sh
# Tot managed desktop launcher
umask 077
mkdir -p ${quote(cache)} || exit 1
tot_runtime_dir=$(mktemp -d ${quote(cache + "/run.XXXXXX")}) || exit 1
trap 'rmdir "$tot_runtime_dir" 2>/dev/null || :' EXIT
env -u ELECTRON_RUN_AS_NODE -u APPDIR -u APPIMAGE -u APPIMAGE_EXIT_AFTER_INSTALL -u APPIMAGE_SILENT_INSTALL TMPDIR="$tot_runtime_dir" APPIMAGE_EXTRACT_AND_RUN=1 ${quote(image)} "$@"
`;
}

/** In-place AppImage updates retain the launcher. Only repair our exact legacy script. */
export function repairAppImageLauncher(launcher: string, image: string, cache: string) {
  let previous: string;
  try {
    previous = readFileSync(launcher, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (previous !== legacyAppImageLauncher(image)) return false;
  const suffix = randomUUID();
  writeFileSync(`${launcher}.backup-${suffix}`, previous, { mode: 0o700 });
  const staged = `${launcher}.next-${suffix}`;
  writeFileSync(staged, appImageLauncher(image, cache), { mode: 0o755 });
  renameSync(staged, launcher);
  return true;
}
