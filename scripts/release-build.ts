import { updateBlocks } from "./update-blocks.ts";
import { LINUX_DESKTOP_ID } from "../src/desktop-support/appimage-launcher.ts";
import { releaseFeedName } from "../src/desktop-support/release-version.ts";
import { SHELL } from "./desktop-build.ts";
import { Arch } from "builder-util";
import { getAppImageTools } from "app-builder-lib/out/toolsets/linux.js";
import { appendBlockmap } from "app-builder-lib/out/targets/differentialUpdateInfoBuilder.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const APP_RUN_SCRIPT = [
  "#!/bin/sh",
  "set -eu",
  'APPDIR="${APPDIR:-$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)}"',
  'media="$APPDIR/browser-media"',
  'if [ "${1:-}" = --check-browser-media ]; then',
  '  if [ "$#" -ne 1 ]; then',
  '    printf "%s\n" "Usage: Tot.AppImage --check-browser-media" >&2',
  '    exit 2',
  '  fi',
  '  if [ ! -x "$media/probe" ] && ! command -v gst-inspect-1.0 >/dev/null 2>&1; then',
  '    printf "%s\n" "Cannot check browser media: gst-inspect-1.0 is unavailable." >&2',
  '    exit 2',
  '  fi',
  '  probe=$(mktemp -d "${TMPDIR:-/tmp}/tot-media-check.XXXXXX")',
  '  trap \'rm -rf -- "$probe"\' EXIT',
  '  export GST_REGISTRY="$probe/registry.bin"',
  'fi',
  'if [ -x "$media/probe" ]; then',
  '  fallback=$("$media/probe" --fallback "$media") || fallback=',
  '  if [ -n "$fallback" ]; then',
  '    extra=${GST_PLUGIN_PATH_1_0-${GST_PLUGIN_PATH-}}',
  '    export GST_PLUGIN_PATH_1_0="${extra:+$extra:}$fallback"',
  '    if [ -z "${GST_REGISTRY:-}" ]; then',
  '      registry="${XDG_CACHE_HOME:-$HOME/.cache}/tot-desktop/gstreamer-1.0"',
  '      if mkdir -p "$registry"; then export GST_REGISTRY="$registry/registry-x86_64.bin"; fi',
  '    fi',
  '  fi',
  'fi',
  'if [ "${1:-}" = --check-browser-media ]; then',
  '  if [ -x "$media/probe" ]; then "$media/probe"; exit; fi',
  '  missing=0',
  '  for element in qtdemux avdec_h264 avdec_aac autoaudiosink; do',
  '    if ! gst-inspect-1.0 --exists "$element"; then',
  '      printf "Missing GStreamer element: %s\n" "$element"',
  '      missing=1',
  '    fi',
  '  done',
  '  if [ "$missing" -ne 0 ]; then',
  '    printf "%s\n" "For these media elements, see gst-plugins-good and gst-libav on Arch, or gstreamer1.0-plugins-good and gstreamer1.0-libav on Debian/Ubuntu."',
  '    exit 1',
  '  fi',
  '  printf "%s\n" "Found the reference GStreamer elements for H.264/AAC MP4. This is not a playback test."',
  '  exit 0',
  'fi',
  'exec "$APPDIR/tot" "$@"',
  "",
].join("\n");

export function linuxDesktopEntry(version: string) {
  return `[Desktop Entry]
Name=Tot
Exec=AppRun %U
Terminal=false
Type=Application
Icon=${LINUX_DESKTOP_ID}
StartupWMClass=${LINUX_DESKTOP_ID}
X-AppImage-Version=${version}
Comment=Your persistent head developer
Categories=Development;IDE;
`;
}

export async function packNativeAppImage({
  appDir,
  output,
  version,
  tools,
  mediaDir,
}: {
  appDir: string;
  output: string;
  version: string;
  mediaDir?: string;
  tools?: { runtime: string; mksquashfs: string };
}) {
  const { runtime, mksquashfs } = tools ?? (await getAppImageTools("0.0.0", Arch.x64));
  const stageDir = await mkdtemp(join(tmpdir(), "tot-appimage-stage-"));
  try {
    await cp(appDir, stageDir, { recursive: true, verbatimSymlinks: true });
    if (mediaDir !== undefined) {
      const required = [
        "probe",
        "NOTICE.txt",
        "FFmpeg-LGPL-2.1.txt",
        "GStreamer-good-copyright.txt",
        "GStreamer-libav-LGPL-2.1.txt",
        "source/linux-browser-media.sh",
        "source/linux-browser-media-probe.c",
        "mp4/libgstisomp4.so",
        "mp4/libgstaudioparsers.so",
        "decoders/libgstlibav.so",
        "output/libgstautodetect.so",
        "output/libgstpulseaudio.so",
      ];
      for (const name of required) {
        const file = await stat(join(mediaDir, name)).catch(() => null);
        if (!file?.isFile() || (name === "probe" && !(file.mode & 0o111)))
          throw new Error(`Incomplete Linux browser media payload: ${name}`);
      }
      await cp(mediaDir, join(stageDir, "browser-media"), {
        recursive: true,
        verbatimSymlinks: true,
      });
    }
    await writeFile(join(stageDir, "AppRun"), APP_RUN_SCRIPT, { mode: 0o755 });
    await chmod(join(stageDir, "AppRun"), 0o755);
    await writeFile(join(stageDir, `${LINUX_DESKTOP_ID}.desktop`), linuxDesktopEntry(version), {
      mode: 0o644,
    });
    const icon = join(stageDir, "resources/app/icon.png");
    await copyFile(icon, join(stageDir, `${LINUX_DESKTOP_ID}.png`));
    await copyFile(icon, join(stageDir, ".DirIcon"));

    const runtimeData = await readFile(runtime);
    await rm(output, { force: true });
    execFileSync(
      mksquashfs,
      [
        stageDir,
        output,
        "-offset",
        runtimeData.length.toString(),
        "-all-root",
        "-noappend",
        "-no-progress",
        "-quiet",
        "-no-xattrs",
        "-no-fragments",
      ],
      { cwd: stageDir, stdio: "inherit" },
    );
    const handle = await open(output, "r+");
    try {
      await handle.write(runtimeData, 0, runtimeData.length, 0);
    } finally {
      await handle.close();
    }
    await chmod(output, 0o755);
    await appendBlockmap(output);
  } catch (error) {
    await rm(output, { force: true }).catch(() => {});
    throw error;
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}

export async function buildLinuxReleaseAppImage({
  root = resolve(import.meta.dirname, ".."),
  outputDir,
  artifactPath,
  tools,
  mediaDir,
}: {
  root?: string;
  outputDir?: string;
  artifactPath?: string;
  mediaDir?: string;
  tools?: { runtime: string; mksquashfs: string };
} = {}) {
  const metadataPath = artifactPath ?? join(root, "out/desktop-artifact-linux-x64.json");
  const artifact = JSON.parse(await readFile(metadataPath, "utf8"));
  if (
    process.platform !== "linux" ||
    artifact.platform !== "linux" ||
    artifact.arch !== "x64" ||
    artifact.shell !== SHELL ||
    "electron" in artifact
  )
    throw new Error("Build the native Linux x64 desktop package first.");

  const output = outputDir ?? join(root, "out/install/linux-x64");
  await mkdir(output, { recursive: true });
  const appImage = join(output, `Tot-${artifact.version}-linux-x64.AppImage`);
  await packNativeAppImage({
    appDir: artifact.path,
    output: appImage,
    version: artifact.version,
    tools,
    mediaDir,
  });

  const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const bytes = await readFile(appImage);
  const blockMapSize = bytes.readUInt32BE(bytes.length - 4);
  if (blockMapSize < 1 || blockMapSize >= bytes.length - 4)
    throw new Error("The AppImage is missing its differential update block map.");

  // Produce a relative, exact-version feed with the required SHA-512 and blockMapSize.
  const name = basename(appImage);
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  await writeFile(
    join(output, releaseFeedName(artifact.version)),
    `version: ${artifact.version}\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: ${bytes.length}\n    blockMapSize: ${blockMapSize}\npath: ${name}\nsha512: ${sha512}\nreleaseDate: '${new Date().toISOString()}'\n`,
  );

  const manifest = JSON.parse(await readFile(artifact.manifestPath, "utf8"));
  manifest.appImage = name;
  manifest.appImageSha256 = sha256(bytes);
  manifest.appImageSize = bytes.length;
  manifest.updateBlocks = updateBlocks(bytes);
  await writeFile(artifact.manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  await writeFile(
    artifact.checksumPath,
    `${artifact.sha256}  ${basename(artifact.archive)}\n${sha256(await readFile(artifact.manifestPath))}  ${basename(artifact.manifestPath)}\n`,
  );

  artifact.appImage = appImage;
  await writeFile(metadataPath, JSON.stringify(artifact, null, 2) + "\n");
  if (!artifactPath) {
    await writeFile(join(root, "out/desktop-artifact.json"), JSON.stringify(artifact, null, 2) + "\n");
  }
  await mkdir(join(root, "out/release"), { recursive: true });
  await copyFile(join(root, "scripts/install.sh"), join(root, "out/release/install.sh"));
  return { appImage, version: artifact.version, sha256: manifest.appImageSha256 };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const mediaDir = process.env.TOT_LINUX_BROWSER_MEDIA_DIR;
  console.log(JSON.stringify(await buildLinuxReleaseAppImage({ mediaDir })));
}
