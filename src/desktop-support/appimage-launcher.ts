export const LINUX_DESKTOP_ID = "tot-desktop";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
/** Where each AppImage version is unpacked once and reused. The runtime names it by its MD5. */
export const appImageExtractDirectory = (cache: string) => `${cache}/extracted`;

/**
 * Unpacks each AppImage version once, into a temporary folder renamed into place so a launch
 * interrupted mid-unpack never leaves a partial copy, and reuses it on every later start. The
 * runtime reuses a complete `appimage_extracted_<md5>` folder in TMPDIR, and NO_CLEANUP keeps it.
 * An update that Rune unpacks in advance lands in the same folder, so the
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
