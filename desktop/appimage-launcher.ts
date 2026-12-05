import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";

export const LINUX_DESKTOP_ID = "tot-desktop";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
export function legacyAppImageLauncher(image: string) {
  return `#!/bin/sh\n# Tot managed desktop launcher\nexec env -u ELECTRON_RUN_AS_NODE APPIMAGE_EXTRACT_AND_RUN=1 ${quote(image)} "$@"\n`;
}

/** The previous launcher: it unpacked the whole AppImage into a fresh folder on every start. */
export function perRunAppImageLauncher(image: string, cache: string) {
  return `#!/bin/sh
# Tot managed desktop launcher
umask 077
mkdir -p ${quote(cache)} || exit 1
tot_runtime_dir=$(mktemp -d ${quote(cache + "/run.XXXXXX")}) || exit 1
trap 'rmdir "$tot_runtime_dir" 2>/dev/null || :' EXIT
env -u ELECTRON_RUN_AS_NODE -u APPDIR -u APPIMAGE -u APPIMAGE_EXIT_AFTER_INSTALL -u APPIMAGE_SILENT_INSTALL TMPDIR="$tot_runtime_dir" APPIMAGE_EXTRACT_AND_RUN=1 ${quote(image)} "$@"
`;
}

/** Where each AppImage version is unpacked once and reused. The runtime names it by its MD5. */
export const appImageExtractDirectory = (cache: string) => `${cache}/extracted`;

/**
 * Unpacks each AppImage version once, into a temporary folder renamed into place so a launch
 * interrupted mid-unpack never leaves a partial copy, and reuses it on every later start. The
 * runtime reuses a complete `appimage_extracted_<md5>` folder in TMPDIR, and NO_CLEANUP keeps it.
 * An update that Tot unpacked in advance (appimage-prepare.ts) lands in the same folder, so the
 * restart after an update starts at once. Only the two newest versions are kept.
 */
export function appImageLauncher(image: string, cache: string) {
  const extracted = appImageExtractDirectory(cache);
  return `#!/bin/sh
# Tot managed desktop launcher
umask 077
tot_extracted=${quote(extracted)}
mkdir -p "$tot_extracted" || exit 1
rmdir ${quote(cache)}/run.* 2>/dev/null
tot_digest=$(md5sum ${quote(image)} 2>/dev/null | cut -d' ' -f1)
if [ -n "$tot_digest" ] && [ ! -e "$tot_extracted/appimage_extracted_$tot_digest/AppRun" ]; then
  tot_work=$(mktemp -d "$tot_extracted/prepare.XXXXXX") &&
    (cd "$tot_work" && env -u APPIMAGE_EXTRACT_AND_RUN ${quote(image)} --appimage-extract >/dev/null 2>&1) &&
    mv "$tot_work/squashfs-root" "$tot_extracted/appimage_extracted_$tot_digest"
  [ -n "$tot_work" ] && rm -rf "$tot_work"
fi
(cd "$tot_extracted" && ls -1dt appimage_extracted_* 2>/dev/null | tail -n +3 | while IFS= read -r tot_old; do rm -rf -- "$tot_old"; done) >/dev/null 2>&1 &
exec env -u ELECTRON_RUN_AS_NODE -u APPDIR -u APPIMAGE -u APPIMAGE_EXIT_AFTER_INSTALL -u APPIMAGE_SILENT_INSTALL TMPDIR="$tot_extracted" NO_CLEANUP=1 APPIMAGE_EXTRACT_AND_RUN=1 ${quote(image)} "$@"
`;
}

/** In-place AppImage updates retain the launcher. Only replace Tot's own earlier scripts. */
export function repairAppImageLauncher(launcher: string, image: string, cache: string) {
  let previous: string;
  try {
    previous = readFileSync(launcher, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (
    previous !== legacyAppImageLauncher(image) &&
    previous !== perRunAppImageLauncher(image, cache)
  )
    return false;
  const suffix = randomUUID();
  const staged = `${launcher}.next-${suffix}`;
  writeFileSync(staged, appImageLauncher(image, cache), { mode: 0o755 });
  renameSync(staged, launcher);
  return true;
}

/** In-place updates replace the AppImage, not the icon copied out by the installer. */
export function refreshAppImageLauncherIcon(image: string, source: string, dataHome: string) {
  const installation = dirname(resolve(image));
  if (
    basename(image) !== "Tot.AppImage" ||
    !basename(installation).startsWith("app-") ||
    dirname(installation) !== resolve(dataHome, LINUX_DESKTOP_ID)
  )
    return false;

  const entry = join(dataHome, "applications", `${LINUX_DESKTOP_ID}.desktop`);
  const icon = join(installation, "resources/app/icon.png");
  const readIfPresent = (path: string) => {
    try {
      return readFileSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    }
  };
  const lines = readIfPresent(entry)?.toString("utf8").split(/\r?\n/);
  if (!lines?.includes("X-Tot-Managed=true") || !lines.includes(`Icon=${icon}`)) return false;

  const next = readFileSync(source);
  if (readIfPresent(icon)?.equals(next)) return false;
  const staged = `${icon}.next-${randomUUID()}`;
  try {
    writeFileSync(staged, next, { mode: 0o644, flag: "wx" });
    renameSync(staged, icon);
  } finally {
    rmSync(staged, { force: true });
  }
  return true;
}
