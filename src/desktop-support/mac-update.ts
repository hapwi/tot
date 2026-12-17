import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import {
  access,
  constants,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
  rename,
} from "node:fs/promises";
import { gunzipSync } from "node:zlib";

import type { BlockMap } from "builder-util-runtime/out/blockMapApi.js";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DownloadBodyError, writeHashedBody } from "../update-download.ts";
import { promisify } from "node:util";

const exec = promisify(execFile);
const BUNDLE_ID = "com.hapwi.tot";
const MAX_ARCHIVE = 1024 ** 3;
const MAX_METADATA = 64 * 1024;
const MAX_UNPACKED = 3 * 1024 ** 3;
const MAX_ENTRIES = 50000;
const STAGE_PREFIX = ".Tot-update-";
const BACKUP_PREFIXES = [".update-backup-", ".backup-"];

export type DownloadStage =
  | "authorizing"
  | "downloading"
  | "downloading-changes"
  | "verifying"
  | "unpacking"
  | "preparing";

export type MacRun = (command: string, args: string[]) => Promise<string>;
export type MacUpdateOptions = {
  version: string;
  /** The running Tot.app. */
  appPath: string;
  /** Private directory for downloaded files and the helper; never inside the app. */
  workDirectory: string;
  /** Streams one published asset directly from GitHub. */
  fetchAsset: (name: string) => Promise<Response>;
  onProgress?: (percent: number, stage?: DownloadStage) => void;
  downloadDelta?: (input: MacDelta) => Promise<void>;
  run?: MacRun;
  arch?: string;
  extract?: (archive: string, destination: string) => Promise<void>;
};
export type MacDelta = {
  name: string;
  oldFile: string;
  destination: string;
  oldBlockMap: BlockMap;
  newBlockMap: BlockMap;
  size: number;
  sha512: string;
  onProgress: (percent: number) => void;
};
export type StagedMacUpdate = { version: string; stage: string; app: string };

const defaultRun: MacRun = async (command, args) =>
  (await exec(command, args, { timeout: 10 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 })).stdout;

export function macAssetNames(version: string) {
  const base = `Tot-${version}-darwin-arm64`;
  return { archive: `${base}.zip`, manifest: `${base}.manifest.json`, checksums: `${base}.sha256` };
}

/**
 * Why this install cannot replace itself, or null when it can. A read-only mount or a
 * translocated copy has no stable location to swap, so the user must move the app first.
 */
export async function macUpdateSupport(
  appPath: string,
  arch: string = process.arch,
): Promise<string | null> {
  if (arch !== "arm64") return "Tot supports Apple Silicon Macs only.";
  if (
    !appPath.endsWith(".app") ||
    /\/AppTranslocation\//.test(appPath) ||
    appPath.startsWith("/Volumes/")
  )
    return "Tot is running from a temporary or read-only location. Move Tot.app to your Applications folder, reopen it, then update.";
  try {
    if ((await lstat(appPath)).isSymbolicLink())
      return "Tot cannot update an app that is a symbolic link.";
    await access(dirname(appPath), constants.W_OK);
  } catch {
    return `Tot cannot write to ${dirname(appPath)}. Install the update manually or move Tot.app somewhere you can write.`;
  }
  return null;
}

async function save(
  fetchAsset: MacUpdateOptions["fetchAsset"],
  name: string,
  destination: string,
  limit: number,
  report?: (fraction: number) => void,
) {
  const response = await fetchAsset(name);
  if (!response.ok || !response.body)
    throw new Error(
      `The Tot host could not provide ${name}. Check that this release includes the Mac app and the host can read it.`,
    );
  const length = Number(response.headers.get("content-length"));
  if (length > limit) throw new Error(`${name} is larger than Tot allows for an update.`);
  const total = length > 0 ? length : limit;
  try {
    return await writeHashedBody(response.body, destination, {
      limit,
      ...(length > 0 ? { expectedSize: length } : {}),
      flags: "wx",
      onChunk: (received) => report?.(received / total),
    });
  } catch (error) {
    if (error instanceof DownloadBodyError && error.reason === "oversized")
      throw new Error(`${name} is larger than Tot allows for an update.`);
    if (error instanceof DownloadBodyError && error.reason === "truncated")
      throw new Error(`${name} was cut short. Try again.`);
    throw error;
  }
}

async function sha256(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** The published checksum file must describe exactly the archive and the manifest. */
export function parseChecksums(text: string, names: { archive: string; manifest: string }) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const found = new Map<string, string>();
  for (const line of lines) {
    const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
    if (!match || found.has(match[2])) throw new Error("The update checksum file is malformed.");
    found.set(match[2], match[1]);
  }
  const archive = found.get(names.archive);
  const manifest = found.get(names.manifest);
  if (found.size !== 2 || !archive || !manifest)
    throw new Error(
      "The update checksum file does not describe exactly the expected archive and manifest.",
    );
  return { archive, manifest };
}

export function verifyManifest(
  value: unknown,
  version: string,
  archiveName: string,
  archiveHash: string,
) {
  const m = value as Record<string, unknown> | null;
  const expected: Record<string, unknown> = {
    schemaVersion: 1,
    product: "Tot",
    version,
    platform: "darwin",
    arch: "arm64",
    archive: archiveName,
    bundleId: BUNDLE_ID,
    channel: "release",
    sourceRepository: "hapwi/tot",
    sourceTag: `v${version}`,
    sha256: archiveHash,
  };
  if (
    !m ||
    typeof m !== "object" ||
    Object.entries(expected).some(([key, want]) => m[key] !== want)
  )
    throw new Error("The update manifest does not match the selected Tot release.");
  if (typeof m.sourceCommit !== "string" || !/^[0-9a-f]{40}$/.test(m.sourceCommit))
    throw new Error("The update manifest does not name an exact source commit.");
}

/** Archive entries may only describe files inside Tot.app. */
export function verifyArchiveEntries(entries: string[]) {
  if (!entries.length || entries.length > MAX_ENTRIES)
    throw new Error("The update archive has an unexpected size.");
  for (const entry of entries)
    if (
      !entry.startsWith("Tot.app/") ||
      entry.length > 1024 ||
      entry.startsWith("/") ||
      entry.includes("\\") ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/.test(entry) ||
      entry.split("/").includes("..")
    )
      throw new Error("The update archive contains an unexpected path.");
}

/** Walks the extracted bundle: only regular files, directories and links that stay inside it. */
export async function verifyBundleTree(stage: string, app: string) {
  const top = await readdir(stage);
  if (top.length !== 1 || top[0] !== "Tot.app")
    throw new Error("The update archive contains unexpected files.");
  let count = 0;
  const walk = async (directory: string) => {
    for (const name of await readdir(directory)) {
      if (++count > MAX_ENTRIES) throw new Error("The update archive has too many files.");
      const path = join(directory, name);
      // The recursive archive walk shares one entry limit and must stop at the first unsafe path.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      const info = await lstat(path);
      if (info.isSymbolicLink()) {
        const target = await readlink(path);
        const inside = relative(app, resolve(dirname(path), target));
        if (isAbsolute(target) || inside.startsWith("..") || isAbsolute(inside))
          throw new Error("The update archive contains a link that leaves the app.");
      } else if (info.isDirectory()) await walk(path);
      else if (!info.isFile() || info.mode & 0o6000)
        throw new Error("The update archive contains an unexpected file type.");
    }
  };
  await walk(app);
}

function newerOrEqual(actual: string, minimum: string) {
  const a = actual.split(".").map(Number);
  const m = minimum.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (m[i] || 0)) return (a[i] || 0) > (m[i] || 0);
  }
  return true;
}

async function verifyBundle(app: string, version: string, run: MacRun) {
  const plist = join(app, "Contents/Info.plist");
  const read = async (key: string) =>
    (await run("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist])).trim();
  if (
    (await read("CFBundleIdentifier")) !== BUNDLE_ID ||
    (await read("CFBundleShortVersionString")) !== version ||
    (await read("CFBundleExecutable")) !== "tot"
  )
    throw new Error("The update's app metadata does not match the selected Tot release.");
  const executable = join(app, "Contents/MacOS/tot");
  const info = await lstat(executable);
  if (!info.isFile() || !(info.mode & 0o111))
    throw new Error("The update's app executable permissions are missing.");
  if (
    !/^Mach-O 64-bit (executable arm64|arm64 executable)(,|$)/m.test(
      await run("/usr/bin/file", ["-b", executable]),
    )
  )
    throw new Error("The update is not an arm64-only Mac app.");
  const minimum = await read("LSMinimumSystemVersion");
  const system = (await run("/usr/bin/sw_vers", ["-productVersion"])).trim();
  if (minimum && !newerOrEqual(system, minimum))
    throw new Error(`This Tot update requires macOS ${minimum} or newer.`);
  // The bundle's own sealed signature must be intact. This neither adds nor requires a trusted identity.
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
}

/**
 * Downloads the exact published release through the host, verifies archive, manifest, checksums
 * and bundle, and unpacks it beside the running app. Nothing is installed; the running app is untouched.
 */
export async function stageMacUpdate(options: MacUpdateOptions): Promise<StagedMacUpdate> {
  const run = options.run ?? defaultRun;
  const report = (percent: number, stage: DownloadStage = "downloading") =>
    options.onProgress?.(Math.max(0, Math.min(100, Math.round(percent))), stage);
  report(0, "authorizing");
  const reason = await macUpdateSupport(options.appPath, options.arch);
  if (reason) throw new Error(reason);
  const names = macAssetNames(options.version);
  const work = join(options.workDirectory, `v${options.version}`);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true, mode: 0o700 });
  let stage: string | undefined;
  try {
    const archive = join(work, names.archive);
    const manifest = join(work, names.manifest);
    const checksums = join(work, names.checksums);
    // Both writes must settle before the error path removes this staging directory.
    const [manifestResult, checksumResult] = await Promise.allSettled([
      save(options.fetchAsset, names.manifest, manifest, MAX_METADATA),
      save(options.fetchAsset, names.checksums, checksums, MAX_METADATA),
    ]);
    if (manifestResult.status === "rejected") throw manifestResult.reason;
    if (checksumResult.status === "rejected") throw checksumResult.reason;
    const manifestHash = manifestResult.value;
    const expected = parseChecksums(await readFile(checksums, "utf8"), names);
    if (manifestHash !== expected.manifest)
      throw new Error("The downloaded update failed its integrity check.");
    const identity = JSON.parse(await readFile(manifest, "utf8"));
    verifyManifest(identity, options.version, names.archive, expected.archive);
    const cache = join(options.workDirectory, "download-cache");
    const blockmap = join(work, "archive.blockmap");
    let maps: BlockMap | undefined;
    if (
      identity.blockmap === `${names.archive}.blockmap` &&
      /^[a-f0-9]{64}$/.test(identity.blockmapSha256 ?? "")
    ) {
      try {
        const blockmapHash = await save(
          options.fetchAsset,
          identity.blockmap,
          blockmap,
          4 * 1024 ** 2,
        );
        if (blockmapHash === identity.blockmapSha256)
          maps = JSON.parse(
            gunzipSync(await readFile(blockmap), { maxOutputLength: 16 * 1024 ** 2 }).toString(),
          );
      } catch {
        /* Optional differential metadata may fall back to the verified full archive. */
      }
    }
    let reused = false;
    if (
      maps &&
      options.downloadDelta &&
      /^[A-Za-z0-9+/]{86}==$/.test(identity.archiveSha512 ?? "") &&
      Number.isSafeInteger(identity.archiveSize) &&
      identity.archiveSize > 0 &&
      identity.archiveSize <= MAX_ARCHIVE
    ) {
      try {
        const previous = JSON.parse(await readFile(join(cache, "identity.json"), "utf8"));
        const oldFile = join(cache, "previous.zip");
        if (!/^[a-f0-9]{64}$/.test(previous.sha256) || (await sha256(oldFile)) !== previous.sha256)
          throw new Error("The cached update changed.");
        const oldBlockMap = JSON.parse(
          gunzipSync(await readFile(join(cache, "previous.blockmap")), {
            maxOutputLength: 16 * 1024 ** 2,
          }).toString(),
        );
        report(0, "downloading-changes");
        await options.downloadDelta({
          name: names.archive,
          oldFile,
          destination: archive,
          oldBlockMap,
          newBlockMap: maps,
          size: identity.archiveSize,
          sha512: identity.archiveSha512,
          onProgress: (percent) => report(percent, "downloading-changes"),
        });
        if ((await sha256(archive)) !== expected.archive)
          throw new Error("Reconstructed update checksum failed.");
        reused = true;
      } catch {
        await rm(archive, { force: true });
      }
    }
    let archiveHash: string;
    if (reused) archiveHash = await sha256(archive);
    else {
      report(0);
      archiveHash = await save(
        options.fetchAsset,
        names.archive,
        archive,
        MAX_ARCHIVE,
        (fraction) => report(fraction * 100),
      );
    }
    report(100, "verifying");
    if (archiveHash !== expected.archive)
      throw new Error("The downloaded update failed its integrity check.");
    verifyArchiveEntries(
      (await run("/usr/bin/unzip", ["-Z1", archive])).split("\n").filter(Boolean),
    );
    const totals = /(\d+) files?, (\d+) bytes uncompressed/.exec(
      await run("/usr/bin/unzip", ["-Zt", archive]),
    );
    if (!totals || Number(totals[2]) > MAX_UNPACKED)
      throw new Error("The update archive unpacks larger than Tot allows.");
    report(100, "unpacking");
    // Same folder as the app so the later swap is one atomic rename on one volume.
    const parent = dirname(options.appPath);
    // Only the newest download is ever installed, so an earlier unpacked copy is just disk.
    await removeStaleMacUpdates(options.appPath, { backups: false });
    stage = await mkdtemp(join(parent, STAGE_PREFIX));
    // ditto keeps the archive's own extended attributes; nothing here adds or removes quarantine.
    await (
      options.extract ??
      ((zip, destination) => run("/usr/bin/ditto", ["-x", "-k", zip, destination]).then(() => {}))
    )(archive, stage);
    report(100, "preparing");
    const app = join(stage, "Tot.app");
    await verifyBundleTree(stage, app);
    await verifyBundle(app, options.version, run);
    if (maps) {
      try {
        await mkdir(cache, { recursive: true, mode: 0o700 });
        await rename(archive, join(cache, "previous.zip"));
        await rename(blockmap, join(cache, "previous.blockmap"));
        await writeFile(
          join(cache, "identity.next"),
          JSON.stringify({ version: options.version, sha256: archiveHash }),
          { mode: 0o600 },
        );
        await rename(join(cache, "identity.next"), join(cache, "identity.json"));
      } catch {
        /* Caching is optional; an already verified staged update remains installable. */
      }
    }
    return { version: options.version, stage, app };
  } catch (error) {
    if (stage) await rm(stage, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// Arguments: pid app staged-app stage-dir backup result-file, then the relaunch command.
// Waits for that exact process to exit, swaps the bundles with same-volume renames, and puts the
// previous app back if any step fails. The backup is deleted once the new app has opened.
export const MAC_UPDATE_SCRIPT = `#!/bin/sh
pid=$1; app=$2; staged=$3; stagedir=$4; backup=$5; result=$6; shift 6
note() { printf '%s\\n' "$1" > "$result"; }
waited=0
while kill -0 "$pid" 2>/dev/null; do
  if [ "$waited" -ge 600 ]; then note "failed Tot did not quit within a minute, so the update was not applied."; exit 1; fi
  sleep 0.1; waited=$((waited + 1))
done
if [ ! -d "$staged" ] || [ -L "$staged" ] || [ ! -d "$app" ] || [ -L "$app" ]; then
  note "failed The downloaded update or the installed app was missing, so nothing was changed."; "$@"; exit 1
fi
if ! mv "$app" "$backup"; then note "failed Tot could not move the installed app aside, so nothing was changed."; "$@"; exit 1; fi
if ! mv "$staged" "$app"; then
  mv "$backup" "$app"
  note "failed Tot could not put the update in place. The previous version was restored."; "$@"; exit 1
fi
if ! "$@"; then
  if mv "$app" "$staged" && mv "$backup" "$app"; then
    note "failed The updated app could not open. The previous version was restored."
    "$@"
  else
    note "failed The updated app could not open. The previous app is retained at $backup."
  fi
  exit 1
fi
rm -rf -- "$stagedir" "$backup"
note "ok"
`;

/** Starts the helper and returns once it is running. The caller then quits Tot. */
export async function startMacUpdateHelper(options: {
  staged: StagedMacUpdate;
  appPath: string;
  workDirectory: string;
  pid: number;
  relaunch?: string[];
}) {
  const { staged, appPath } = options;
  const info = await lstat(staged.app).catch(() => null);
  if (!info?.isDirectory())
    throw new Error("The downloaded update is no longer available. Download it again.");
  await mkdir(options.workDirectory, { recursive: true, mode: 0o700 });
  const script = join(options.workDirectory, "apply-update.sh");
  await writeFile(script, MAC_UPDATE_SCRIPT, { mode: 0o700 });
  const backup = join(dirname(appPath), `${basename(appPath)}.update-backup-${Date.now()}`);
  const result = join(options.workDirectory, "last-update.txt");
  await rm(result, { force: true });
  const child = spawn(
    "/bin/sh",
    [
      script,
      String(options.pid),
      appPath,
      staged.app,
      staged.stage,
      backup,
      result,
      ...(options.relaunch ?? ["/usr/bin/open", appPath]),
    ],
    { detached: true, stdio: "ignore" },
  );
  await new Promise<void>((done, fail) => {
    child.once("spawn", done);
    child.once("error", fail);
  });
  child.unref();
}

/**
 * Deletes unpacked update downloads beside the app and, with `backups`, earlier copies of the app
 * that updates and installs moved aside. Only the installed app is kept.
 */
export async function removeStaleMacUpdates(appPath: string, options: { backups: boolean }) {
  const parent = dirname(appPath);
  const name = basename(appPath);
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const stale =
      entry.name.startsWith(STAGE_PREFIX) ||
      (options.backups && BACKUP_PREFIXES.some((prefix) => entry.name.startsWith(name + prefix)));
    if (stale) await rm(join(parent, entry.name), { recursive: true, force: true }).catch(() => {});
  }
}

/** The outcome the helper left for the relaunched app: a failure message, or null. */
export async function consumeMacUpdateResult(workDirectory: string) {
  const path = join(workDirectory, "last-update.txt");
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null) return null;
  await rm(path, { force: true });
  const line = text.trim();
  return line.startsWith("failed ") ? line.slice(7) : null;
}
