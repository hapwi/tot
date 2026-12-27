import { verifyHostUpdateBridge } from "./host-update-bridge.ts";
import { verifyMacDiskImage } from "./mac-disk-image.ts";
import { sameSnapshotPreview, snapshotIdentity, snapshotPreview } from "./snapshot-identity.ts";
import { assertDistributionEntries, assertDistributionTree } from "./packaged-source-maps.ts";
import { releaseFeedName } from "../src/desktop-support/release-version.ts";
import { MAC_BUNDLE_ID, MAC_MINIMUM, SHELL } from "./desktop-build.ts";
import { assertReleaseSource } from "./release-source.ts";
import { access, constants as fsConstants, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const FORBIDDEN_ELECTRON_ENTRIES = [
  /(?:^|\/)Electron Framework\.framework(?:\/|$)/,
  /(?:^|\/)Electron-LICENSE\.txt$/,
  /(?:^|\/)LICENSES\.chromium\.html$/,
  /(?:^|\/)chrome-sandbox$/,
  /(?:^|\/)libffmpeg\.(?:so|dylib)$/,
  /(?:^|\/)v8_context_snapshot\.bin$/,
  /(?:^|\/)app-update\.yml$/,
  /(?:^|\/)resources\/app\/main\.js$/,
  /(?:^|\/)Contents\/Resources\/app\/main\.js$/,
];

export function assertNoElectronEntries(entries: string[], label: string) {
  for (const entry of entries) {
    if (FORBIDDEN_ELECTRON_ENTRIES.some((pattern) => pattern.test(entry)))
      throw new Error(`${label} unexpectedly includes an Electron runtime file: ${entry}`);
  }
}

function readPlistString(xml: string, key: string): string | null {
  const match = xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
  return match
    ? match[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")
    : null;
}

export async function verifyReleaseAssets({
  root = resolve(import.meta.dirname, ".."),
  target,
  environment = process.env,
  hostPlatform = process.platform,
  skipSystemChecks = false,
}: {
  root?: string;
  target: string;
  environment?: NodeJS.ProcessEnv;
  hostPlatform?: NodeJS.Platform;
  skipSystemChecks?: boolean;
}) {
  if (!["linux-x64", "darwin-arm64"].includes(target))
    throw new Error("Choose a supported release target.");
  const artifact = JSON.parse(
    await readFile(join(root, `out/desktop-artifact-${target}.json`), "utf8"),
  );
  const manifest = JSON.parse(await readFile(artifact.manifestPath, "utf8"));
  const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const { version, totRelease } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const tagged =
    environment.GITHUB_REF === `refs/tags/v${version}` ||
    Boolean(environment.TOT_RELEASE_TAG) ||
    Boolean(environment.TOT_LOCAL_RELEASE_TAG);
  const snapshot = environment.TOT_BUILD_CHANNEL === "snapshot";
  const expectedSnapshot = snapshot ? snapshotIdentity(root, manifest.sourceCommit, environment) : null;
  if (tagged && snapshot) throw new Error("Latest snapshots do not have release tags.");
  const preview = snapshot ? snapshotPreview(version, totRelease?.nextStable, manifest.latestPreview?.builtAt ?? Number.NaN) : undefined;
  if (!sameSnapshotPreview(manifest.latestPreview, preview))
    throw new Error("Latest preview metadata does not match the configured target.");
  if (tagged) assertReleaseSource(`v${version}`, manifest.sourceCommit, environment);
  if (
    manifest.shell !== SHELL ||
    "electron" in manifest ||
    "electron" in artifact ||
    manifest.version !== version ||
    manifest.sourceCommit !== (environment.TOT_LOCAL_RELEASE_COMMIT ?? environment.GITHUB_SHA) ||
    (tagged
      ? manifest.sourceTag !== `v${version}` || manifest.channel !== "release"
      : expectedSnapshot
        ? Object.entries(expectedSnapshot).some(([key, value]) => manifest[key] !== value)
        : manifest.channel !== "validation")
  )
    throw new Error("The packaged release identity does not match the native Rune source.");
  if (hash(await readFile(artifact.archive)) !== manifest.sha256)
    throw new Error("Archive checksum failed.");
  if (
    target === "darwin-arm64" &&
    (manifest.blockmap !== `${basename(artifact.archive)}.blockmap` ||
      hash(await readFile(`${artifact.archive}.blockmap`)) !== manifest.blockmapSha256 ||
      createHash("sha512")
        .update(await readFile(artifact.archive))
        .digest("base64") !== manifest.archiveSha512)
  )
    throw new Error("Mac differential metadata does not match the archive.");

  const dmgName = `Tot-${version}-darwin-arm64.dmg`;
  const dmg = tagged && target === "darwin-arm64" ? join(dirname(artifact.archive), dmgName) : null;
  if (dmg && (manifest.dmg !== dmgName || hash(await readFile(dmg)) !== manifest.dmgSha256))
    throw new Error("Mac disk image does not match the release manifest.");

  // Linux's full unzip below already checks each entry's CRC. On Mac keep the
  // separate archive test and the updater's ditto extraction.
  if (target === "darwin-arm64")
    execFileSync("unzip", ["-tq", artifact.archive], { stdio: "inherit" });
  const archiveEntries = execFileSync("unzip", ["-Z1", artifact.archive], { encoding: "utf8" })
    .trim()
    .split("\n")
    .filter(Boolean);
  assertDistributionEntries(archiveEntries);
  assertNoElectronEntries(archiveEntries, `${target} archive`);

  const [platform, arch] = target.split("-");
  const bundle =
    platform === "darwin"
      ? "Tot.app/Contents/Resources/tot-release.json"
      : "Tot-linux-x64/tot-release.json";
  if (!archiveEntries.includes(bundle.replace("tot-release.json", "Rune-NOTICES.txt"))) {
    throw new Error("The desktop archive is missing its native dependency notices.");
  }
  const identity = JSON.parse(
    execFileSync("unzip", ["-p", artifact.archive, bundle], { encoding: "utf8" }),
  );
  if (
    identity.shell !== SHELL ||
    identity.version !== version ||
    identity.platform !== platform ||
    identity.arch !== arch ||
    identity.sourceCommit !== manifest.sourceCommit ||
    !sameSnapshotPreview(identity.latestPreview, preview) ||
    (snapshot && (identity.channel !== "snapshot" || identity.sequence !== manifest.sequence))
  )
    throw new Error("The installed app identity disagrees with its release manifest.");

  const hostPath =
    platform === "darwin"
      ? "Tot.app/Contents/Resources/app/host/tot-host-release.json"
      : "Tot-linux-x64/resources/app/host/tot-host-release.json";
  const host = JSON.parse(
    execFileSync("unzip", ["-p", artifact.archive, hostPath], { encoding: "utf8" }),
  );
  if (
    manifest.hostProgram !== "blood-v1" ||
    manifest.serviceMode !== "supervised-native" ||
    host.product !== "Tot" || host.hostProgram !== "blood-v1" ||
    !/^[a-f0-9]{64}$/.test(manifest.hostSourceDigest) ||
    host.sourceDigest !== manifest.hostSourceDigest ||
    host.version !== version ||
    host.sourceCommit !== manifest.sourceCommit ||
    host.platform !== platform ||
    host.arch !== arch
  )
    throw new Error("The clean host bundle does not match its app release.");

  const hostRoot = dirname(hostPath);
  if (archiveEntries.some(name => name.startsWith(hostRoot + "/") &&
      name !== hostRoot + "/bin/node" && name !== hostRoot + "/scripts/host-install.js" &&
      /\/(?:bin\/node|runtime|scripts\/host-install\.[jt]s|node_modules|src\/server\.js)(?:\/|$)/.test(name)))
    throw new Error("Legacy Node runtime found in the Blood package.");

  const extracted = await mkdtemp(join(tmpdir(), `tot-${target}-release-verify-`));
  try {
    if (target === "linux-x64") {
      if (
        !artifact.appImage ||
        basename(artifact.appImage) !== manifest.appImage ||
        hash(await readFile(artifact.appImage)) !== manifest.appImageSha256
      )
        throw new Error("AppImage checksum failed.");
      const feedDir = resolve(artifact.manifestPath, "..");
      const feed = await readFile(join(feedDir, releaseFeedName(version)), "utf8");
      if (!feed.includes(`version: ${version}\n`) || !feed.includes(manifest.appImage))
        throw new Error("The Linux updater feed does not match this release.");

      execFileSync("unzip", ["-q", artifact.archive, "-d", extracted]);
      await assertDistributionTree(extracted);
      const bin = join(extracted, "Tot-linux-x64/tot");
      await access(bin, fsConstants.X_OK);
      if (typeof manifest.executableSha256 === "string" && hash(await readFile(bin)) !== manifest.executableSha256)
        throw new Error("Extracted Linux executable digest disagrees with manifest.");
      if (!skipSystemChecks && hostPlatform === "linux") {
        execFileSync(resolve(artifact.appImage), ["--appimage-extract"], {
          cwd: extracted, env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: undefined }, stdio: "ignore",
        });
        await assertDistributionTree(join(extracted, "squashfs-root"));
        const imageHost = join(extracted, "squashfs-root/resources/app/host/bin/tot-host");
        await access(imageHost, fsConstants.X_OK);
        if (hash(await readFile(imageHost)) !== host.binarySha256)
          throw new Error("The AppImage and archive contain different Blood hosts.");
        await verifyHostUpdateBridge(dirname(dirname(imageHost)), true);
        const fileType = execFileSync("file", ["-b", bin], { encoding: "utf8" }).trim();
        if (!/^ELF 64-bit LSB .*x86-64/.test(fileType))
          throw new Error(`Extracted Linux executable is not x86-64 ELF: ${fileType}`);
      }
    }

    if (target === "darwin-arm64") {
      if (manifest.bundleId !== MAC_BUNDLE_ID || manifest.minimumMacOS !== MAC_MINIMUM)
        throw new Error("Mac manifest metadata does not match expected Tot bundle settings.");
      if (hostPlatform === "darwin") {
        // Match the updater's extraction and verification, not just the build directory.
        execFileSync("/usr/bin/ditto", ["-x", "-k", artifact.archive, extracted]);
      } else {
        execFileSync("unzip", ["-q", artifact.archive, "-d", extracted]);
      }
      await assertDistributionTree(extracted);
      const app = join(extracted, "Tot.app");
      const plistXml = await readFile(join(app, "Contents/Info.plist"), "utf8");
      if (
        readPlistString(plistXml, "CFBundleIdentifier") !== MAC_BUNDLE_ID ||
        readPlistString(plistXml, "CFBundleExecutable") !== "tot" ||
        readPlistString(plistXml, "CFBundleShortVersionString") !== version ||
        readPlistString(plistXml, "LSMinimumSystemVersion") !== MAC_MINIMUM
      )
        throw new Error("Extracted Mac Info.plist metadata disagrees with the release.");
      const bin = join(app, "Contents/MacOS/tot");
      await access(bin, fsConstants.X_OK);
      if (typeof manifest.executableSha256 === "string" && hash(await readFile(bin)) !== manifest.executableSha256)
        throw new Error("Extracted Mac executable digest disagrees with manifest.");
      if (!skipSystemChecks && hostPlatform === "darwin") {
        const fileType = execFileSync("file", ["-b", bin], { encoding: "utf8" }).trim();
        if (!/^Mach-O 64-bit (executable arm64|arm64 executable)(,|$)/.test(fileType))
          throw new Error(`Extracted Mac executable is not arm64 Mach-O: ${fileType}`);
        execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], {
          stdio: "inherit",
        });
        if (snapshot || tagged) {
          if (!/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(manifest.signing) ||
              manifest.notarization !== "Notarized and stapled")
            throw new Error("Mac releases must be Developer ID signed and notarized.");
          execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", app], { stdio: "inherit" });
          execFileSync("/usr/bin/xcrun", ["stapler", "validate", app], { stdio: "inherit" });
          if (dmg) await verifyMacDiskImage(dmg, app);
        }
      }
    }
    await verifyHostUpdateBridge(join(extracted, hostRoot), true);
    const binary = join(extracted, hostRoot, "bin/tot-host");
    await access(binary, fsConstants.X_OK);
    if (hash(await readFile(binary)) !== host.binarySha256)
      throw new Error("Packaged Blood host digest disagrees with its manifest.");
  } finally {
    await rm(extracted, { recursive: true, force: true });
  }
  return { target, version, sourceCommit: manifest.sourceCommit as string };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const result = await verifyReleaseAssets({ target: process.argv[2] ?? "" });
  console.log(`Verified ${result.target} release ${result.version} at ${result.sourceCommit}.`);
}
