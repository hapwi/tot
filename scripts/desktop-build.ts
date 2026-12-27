import { addHostUpdateBridge } from "./host-update-bridge.ts";
import { buildMacDiskImage, notarize, type MacNotaryConfig } from "./mac-disk-image.ts";
import { appImageLauncher } from "../src/desktop-support/appimage-launcher.ts";
import { updateBlocks } from "./update-blocks.ts";
import { joinBuilds, withBuildDirectory, withBuildLock } from "./build-cleanup.ts";
import { assertReleaseSource } from "./release-source.ts";
import { assertSnapshotConfig, mainSequence, snapshotIdentity, snapshotPreview } from "./snapshot-identity.ts";
import { signMacHostBinaries } from "./mac-runtime-signing.ts";
import { browserTeam, engineBundle, packageMacEngine } from "../apps/cef/package-mac.ts";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  readFile,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import type { PathLike } from "node:fs";
import { fileURLToPath } from "node:url";
import { writeRuneNotices } from "./rune-notices.ts";

export const SHELL = "rune-native";
export const MAC_BUNDLE_ID = "com.hapwi.tot";
export const MAC_MINIMUM = "13.0";

export const targets = {
  "linux-x64": { platform: "linux", arch: "x64", rust: "x86_64-unknown-linux-gnu" },
  "darwin-arm64": { platform: "darwin", arch: "arm64", rust: "aarch64-apple-darwin" },
} as const;
export type Target = keyof typeof targets;

const MACHO_MAGICS = new Set([
  0xfeedface, // MH_MAGIC
  0xcefaedfe, // MH_CIGAM
  0xfeedfacf, // MH_MAGIC_64
  0xcffaedfe, // MH_CIGAM_64
  0xcafebabe, // FAT_MAGIC
  0xbebafeca, // FAT_CIGAM
]);

const plistValue = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// The Browser's WKWebViews load what the user opens, like Safari, including plain-HTTP dev
// previews on tailnet names. The exception covers web content only; other app networking keeps
// App Transport Security.
export function macInfoPlist(version: string, displayName = "Tot") {
  const entries: [string, string][] = [
    ["CFBundleDevelopmentRegion", "en"],
    ["CFBundleDisplayName", displayName],
    ["CFBundleExecutable", "tot"],
    ["CFBundleIconFile", "Tot"],
    ["CFBundleIdentifier", MAC_BUNDLE_ID],
    ["CFBundleInfoDictionaryVersion", "6.0"],
    ["CFBundleName", "Tot"],
    ["CFBundlePackageType", "APPL"],
    ["CFBundleShortVersionString", version],
    ["CFBundleVersion", version],
    ["LSApplicationCategoryType", "public.app-category.developer-tools"],
    ["LSMinimumSystemVersion", MAC_MINIMUM],
    ["NSBluetoothAlwaysUsageDescription", "Connect to a nearby phone or tablet for passkey sign-in."],
    ["NSCameraUsageDescription", "Tot uses the camera to scan a pairing QR code from your Tot host."],
    ["NSMicrophoneUsageDescription", "Dictate a message or record audio for Tot."],
    ["NSPrincipalClass", "NSApplication"],
  ];
  const body = entries
    .map(([key, value]) => `\t<key>${key}</key>\n\t<string>${plistValue(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
\t<key>NSHighResolutionCapable</key>
\t<true/>
\t<key>NSSupportsAutomaticGraphicsSwitching</key>
\t<true/>
\t<key>NSAppTransportSecurity</key>
\t<dict>
\t\t<key>NSAllowsArbitraryLoadsInWebContent</key>
\t\t<true/>
\t</dict>
</dict>
</plist>
`;
}

export async function icnsFromPng(pngPath: string, outputPath: string) {
  const png = await readFile(pngPath);
  if (png.readUInt32BE(16) !== 512 || png.readUInt32BE(20) !== 512)
    throw new Error("The Mac icon requires the existing 512px PNG.");
  const header = Buffer.alloc(16);
  header.write("icns");
  header.writeUInt32BE(png.length + 16, 4);
  header.write("ic09", 8);
  header.writeUInt32BE(png.length + 8, 12);
  await writeFile(outputPath, Buffer.concat([header, png]));
}

export async function isMachOFile(path: string): Promise<boolean> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, "r");
    const header = Buffer.alloc(4);
    const { bytesRead } = await handle.read(header, 0, 4, 0);
    return bytesRead === 4 && MACHO_MAGICS.has(header.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/** Finds nested Mach-O binaries inside the bundled host so macOS notarization signs them inside-out. */
export async function collectNestedMachOFiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) await walk(full);
      else if (info.isFile() && (await isMachOFile(full))) found.push(full);
    }
  };
  await walk(directory);
  return found.sort();
}

export type { MacNotaryConfig } from "./mac-disk-image.ts";

export type PackageDesktopOptions = {
  /** --blood keeps local trials in a separate, unsigned output tree. */
  blood?: boolean;
  root?: string;
  target?: string;
  environment?: NodeJS.ProcessEnv;
  hostPlatform?: NodeJS.Platform;
  hostArch?: string;
  git?: (...args: string[]) => string;
  buildRuneBinary?: (args: { root: string; target: Target; rustTarget: string }) => Promise<string>;
  buildMacEngine?: (...args: Parameters<typeof packageMacEngine>) => string | Promise<string>;
  stageHost?: (root: string, output: string) => Promise<void>;
  writeNotices?: (root: string, rustTarget: string, resources: string) => Promise<void>;
  signMacBundle?: (args: {
    bundle: string;
    hostDirectory: string;
    identity?: string;
    keychain?: string;
    entitlements: string;
    hostEntitlements: string;
    notary?: MacNotaryConfig;
    artifacts: string;
  }) => Promise<void>;
  buildDiskImage?: typeof buildMacDiskImage;
  buildMacBlockMap?: (archive: string, blockmap: string) => Promise<{ sha512: string; size?: number }>;
};

async function defaultSignMacBundle({
  bundle,
  hostDirectory,
  identity,
  keychain,
  entitlements,
  hostEntitlements,
  notary,
  artifacts,
}: {
  bundle: string;
  hostDirectory: string;
  identity?: string;
  keychain?: string;
  entitlements: string;
  hostEntitlements: string;
  notary?: MacNotaryConfig;
  artifacts: string;
}) {
  if (!identity) {
    // The embedded browser and its helpers already have their own entitlements.
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", bundle], {
      stdio: "inherit",
    });
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], {
      stdio: "inherit",
    });
    return;
  }
  const keychainArgs = keychain ? ["--keychain", keychain] : [];
  const nested = await collectNestedMachOFiles(hostDirectory);
  await signMacHostBinaries(hostDirectory, nested, (file) => {
    execFileSync(
      "/usr/bin/codesign",
      [
        "--force",
        "--options",
        "runtime",
        "--timestamp",
        "--entitlements",
        hostEntitlements,
        "--sign",
        identity,
        ...keychainArgs,
        file,
      ],
      { stdio: "inherit" },
    );
  });
  execFileSync(
    "/usr/bin/codesign",
    [
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      "--entitlements",
      entitlements,
      "--sign",
      identity,
      ...keychainArgs,
      bundle,
    ],
    { stdio: "inherit" },
  );
  if (notary) {
    const submission = join(artifacts, `Tot-notary-${Date.now()}.zip`);
    await rm(submission, { force: true });
    execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", bundle, submission]);
    try {
      notarize(submission, bundle, notary);
    } finally {
      await rm(submission, { force: true });
    }
  }
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], {
    stdio: "inherit",
  });
}



export async function packageDesktop({
  root = resolve(import.meta.dirname, ".."),
  target: requested = "linux-x64",
  environment = process.env,
  hostPlatform = process.platform,
  hostArch = process.arch,
  git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim(),
  buildRuneBinary,
  buildMacEngine = packageMacEngine,
  stageHost,
  blood = false,
  writeNotices = writeRuneNotices,
  signMacBundle = defaultSignMacBundle,
  buildDiskImage = buildMacDiskImage,
  buildMacBlockMap = async (archive, blockmap) => {
    const { buildBlockMap } = await import("app-builder-lib/out/targets/blockmap/blockmap.js");
    return buildBlockMap(archive, "gzip", blockmap);
  },
}: PackageDesktopOptions = {}) {
  if (!(requested in targets))
    throw new Error(
      "Usage: bun scripts/desktop-build.ts [linux-x64|darwin-arm64]. Intel Mac and universal builds are unsupported.",
    );
  const target = requested as Target;
  const { platform, arch, rust } = targets[target];
  if (!buildRuneBinary && (platform !== hostPlatform || arch !== hostArch))
    throw new Error(
      `Build the ${target} native Tot package on a ${platform} ${arch} computer. Intel Mac and universal builds are unsupported.`,
    );

  const { version, totRelease } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const development = environment.TOT_BUILD_CHANNEL === "development";
  const release = environment.TOT_BUILD_CHANNEL === "release";
  const snapshot = environment.TOT_BUILD_CHANNEL === "snapshot";
  const validation = environment.TOT_BUILD_CHANNEL === "validation";
  const sourceCommit = git("rev-parse", "HEAD");
  const sourceBranch = git("branch", "--show-current") || environment.GITHUB_REF_NAME || "";
  const sourceDirty = Boolean(git("status", "--porcelain", "--untracked-files=normal"));

  if (blood && (environment.TOT_BUILD_CHANNEL || environment.TOT_MAC_SIGN_IDENTITY || sourceDirty))
    throw new Error("Blood desktop packages require a clean local build without release credentials.");
  const outputRoot = join(root, "out", ...(blood ? ["blood-desktop"] : []));
  let nativeDigest: string | undefined;
  const stage = stageHost ?? (async (source: string, destination: string) => {
    await new Promise<void>((done, reject) => {
      const child = spawn(join(source, "scripts/tot"), ["stage", destination], {
        cwd: source, env: environment, stdio: ["ignore", "ignore", "inherit"],
      });
      child.once("error", reject);
      child.once("close", (code) => code === 0 ? done() : reject(new Error("Blood host staging failed.")));
    });
  });

  let buildIdentity: Record<string, string | number | undefined> | undefined;
  if (development) {
    const identity: Record<string, string | undefined> = {
      channel: "development",
      sourceRepository: "hapwi/tot",
      sourceBranch,
      sourceCommit,
      workflowRunId: environment.GITHUB_RUN_ID,
      workflowRunAttempt: environment.GITHUB_RUN_ATTEMPT,
    };
    buildIdentity = identity;
    if (
      target !== "darwin-arm64" ||
      !(
        (identity.sourceBranch === "main" && environment.GITHUB_EVENT_NAME === "workflow_dispatch")
      ) ||
      environment.GITHUB_REPOSITORY !== identity.sourceRepository ||
      environment.GITHUB_SHA !== identity.sourceCommit ||
      !/^[1-9][0-9]*$/.test(identity.workflowRunId ?? "") ||
      !/^[1-9][0-9]*$/.test(identity.workflowRunAttempt ?? "") ||
      sourceDirty
    )
      throw new Error(
        "Development packaging requires a clean exact-commit GitHub Actions checkout on the private development branch or a manually requested main snapshot.",
      );
  }
  if (release) {
    assertReleaseSource(`v${version}`, sourceCommit, environment);
    if (!/^\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(version) || sourceDirty)
      throw new Error("Release packaging requires the exact clean authorized source.");
    buildIdentity = {
      channel: "release",
      sourceRepository: "hapwi/tot",
      sourceTag: `v${version}`,
      sourceCommit,
      sequence: mainSequence(sourceCommit, git),
    };
  }
  if (snapshot) buildIdentity = snapshotIdentity(root, sourceCommit, environment, git);
  if (validation) {
    if (
      environment.GITHUB_REPOSITORY !== "hapwi/tot" ||
      environment.GITHUB_SHA !== sourceCommit ||
      sourceDirty
    )
      throw new Error("Package validation requires the exact clean GitHub checkout.");
    buildIdentity = {
      channel: "validation",
      sourceRepository: "hapwi/tot",
      sourceCommit,
    };
  }

  return withBuildLock(root, blood ? `blood-${target}` : target, async () => {
    const out = resolve((blood ? undefined : environment.TOT_DESKTOP_OUTPUT) ?? join(outputRoot, "desktop", target));
    const artifacts = resolve(
      (blood ? undefined : environment.TOT_DESKTOP_ARTIFACTS) ?? join(outputRoot, "install", target),
    );
    await mkdir(out, { recursive: true });
    await mkdir(artifacts, { recursive: true });

    const bundleId = platform === "darwin" ? MAC_BUNDLE_ID : undefined;
    const macIdentity = platform === "darwin" ? environment.TOT_MAC_SIGN_IDENTITY : undefined;
    const hasAnyNotary = Boolean(
      environment.TOT_NOTARY_KEY || environment.TOT_NOTARY_KEY_ID || environment.TOT_NOTARY_ISSUER,
    );
    const hasAllNotary = Boolean(
      environment.TOT_NOTARY_KEY && environment.TOT_NOTARY_KEY_ID && environment.TOT_NOTARY_ISSUER,
    );
    if (platform === "darwin" && hasAnyNotary && (!macIdentity || !hasAllNotary))
      throw new Error(
        "Mac notarization requires TOT_MAC_SIGN_IDENTITY, TOT_NOTARY_KEY, TOT_NOTARY_KEY_ID and TOT_NOTARY_ISSUER together.",
      );
    const notary: MacNotaryConfig | undefined =
      macIdentity && hasAllNotary
        ? {
            appleApiKey: environment.TOT_NOTARY_KEY!,
            appleApiKeyId: environment.TOT_NOTARY_KEY_ID!,
            appleApiIssuer: environment.TOT_NOTARY_ISSUER!,
          }
        : undefined;
    if (platform === "darwin" && (release || snapshot) && !(macIdentity && notary))
      throw new Error(
        "Mac releases and Latest snapshots need TOT_MAC_SIGN_IDENTITY (a Developer ID Application identity) and TOT_NOTARY_KEY, TOT_NOTARY_KEY_ID and TOT_NOTARY_ISSUER (an App Store Connect API key).",
      );
    if (macIdentity && !/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(macIdentity))
      throw new Error("TOT_MAC_SIGN_IDENTITY must be a full Developer ID Application identity name.");

    const sequence = buildIdentity?.sequence;
    if (snapshot) assertSnapshotConfig(environment);
    const latestPreview = snapshot ? snapshotPreview(version, totRelease?.nextStable) : undefined;
    const previewMetadata = latestPreview ? { latestPreview } : {};
    const compile = async (runeBuild: string) => {
      if (buildRuneBinary) return buildRuneBinary({ root, target, rustTarget: rust });
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          "cargo",
          [
            "build",
            "--locked",
            "--release",
            ...(platform === "linux" ? ["--features", "bundled-desktop"] : []),
            "--target",
            rust,
            "--manifest-path",
            join(root, "apps/rune/Cargo.toml"),
            "--target-dir",
            runeBuild,
            "--bin",
            "tot-rune",
          ],
          {
            stdio: "inherit",
            env: {
              ...environment,
              ...(platform === "darwin" ? { TOT_MAC_BROWSER_TEAM: browserTeam(macIdentity) } : {}),
              TOT_DESKTOP_BUILD_IDENTITY: JSON.stringify({
                channel: buildIdentity?.channel ?? "local",
                sourceCommit,
                sourceDirty,
                sequence,
                ...previewMetadata,
              }),
            },
          },
        );
        child.once("error", reject);
        child.once("close", (code, signal) => {
          if (code === 0) resolve();
          else reject(new Error(`Cargo build failed (${signal ?? `exit ${code}`}).`));
        });
      });
      return join(runeBuild, rust, "release/tot-rune");
    };

    const directory = join(out, platform === "darwin" ? "Tot-darwin-arm64" : "Tot-linux-x64");
    const bundle = platform === "darwin" ? join(directory, "Tot.app") : directory;
    const resources = platform === "darwin" ? join(bundle, "Contents/Resources") : directory;
    const executable =
      platform === "darwin" ? join(bundle, "Contents/MacOS/tot") : join(directory, "tot");
    const hostDirectory =
      platform === "darwin"
        ? join(resources, "app/host")
        : join(directory, "resources/app/host");

    // Keep the previous package intact until all components are ready.
    await withBuildDirectory(out, ".stage-", async (scratch) => {
      const temporary = release && platform === "darwin" && environment.TOT_RELEASE_SCRATCH_CARGO === "1";
      const runeBuild = blood ? join(outputRoot, "cargo") : resolve(environment.TOT_RUNE_TARGET_DIR ??
        (temporary ? join(scratch, "cargo") : join(root, "out/rune")));
      const staged = join(scratch, "host");
      const binary = await joinBuilds(compile(runeBuild), stage(root, staged));
      {
        const metadata = JSON.parse(await readFile(join(staged, "tot-host-release.json"), "utf8"));
        const host = join(staged, "bin/tot-host");
        if (metadata.product !== "Tot" || metadata.hostProgram !== "blood-v1" || metadata.version !== version ||
            metadata.platform !== platform || metadata.arch !== arch ||
            metadata.sourceCommit !== sourceCommit || !/^[a-f0-9]{64}$/.test(metadata.sourceDigest) ||
            !(await lstat(host)).isFile() || metadata.binarySha256 !== createHash("sha256").update(await readFile(host)).digest("hex") ||
            git("rev-parse", "HEAD") !== sourceCommit || git("status", "--porcelain", "--untracked-files=normal"))
          throw new Error("The staged Blood host does not match the clean desktop source.");
        nativeDigest = metadata.sourceDigest;
      }
      const engine = platform === "darwin"
        ? await buildMacEngine(root, scratch, join(runeBuild, "browser"), environment)
        : undefined;
      await rm(directory, { recursive: true, force: true });
      await mkdir(join(hostDirectory, ".."), { recursive: true });
      await rename(staged, hostDirectory);
      if (release || snapshot || validation) await addHostUpdateBridge(hostDirectory);
      await mkdir(join(executable, ".."), { recursive: true });
      await cp(binary, executable);
      if (engine) {
        const helpers = join(bundle, "Contents/Helpers");
        await mkdir(helpers, { recursive: true });
        await rename(engine, join(helpers, engineBundle));
      }
    });
    await mkdir(resources, { recursive: true });
    await chmod(executable, 0o755);

    if (platform === "darwin") {
      const displayName = development ? `Tot Development ${sourceCommit.slice(0, 12)}` : "Tot";
      const plistPath = join(bundle, "Contents/Info.plist");
      await writeFile(plistPath, macInfoPlist(version, displayName));
      await writeFile(join(bundle, "Contents/PkgInfo"), "APPL????");
      await icnsFromPng(join(root, "apps/rune/assets/icon.png"), join(resources, "Tot.icns"));
    } else {
      await mkdir(join(directory, "resources/app"), { recursive: true });
      // The standalone installer substitutes shell-quoted paths without Node.
      await writeFile(join(directory, "resources/app/launcher.in"),
        appImageLauncher("@TOT_IMAGE@", "@TOT_CACHE@"));
      await cp(
        join(root, "apps/rune/assets/tot-linux-icon.png"),
        join(directory, "resources/app/icon.png"),
      );
    }

    if (development)
      await writeFile(
        join(resources, "tot-development.json"),
        JSON.stringify(
          { shell: SHELL, product: "Tot", version, platform, arch, ...buildIdentity, ...previewMetadata },
          null,
          2,
        ) + "\n",
      );
    if (release || validation || snapshot)
      await writeFile(
        join(resources, "tot-release.json"),
        JSON.stringify(
          { shell: SHELL, product: "Tot", version, platform, arch, ...buildIdentity, ...previewMetadata },
          null,
          2,
        ) + "\n",
      );
    if (platform === "linux") {
      await writeFile(
        join(resources, "tot-source.json"),
        JSON.stringify(
          {
            shell: SHELL,
            product: "Tot",
            version,
            platform,
            arch,
            sourceCommit,
            sourceBranch,
            sourceDirty,
          },
          null,
          2,
        ) + "\n",
      );
    }

    await cp(join(root, "LICENSE"), join(resources, "Tot-LICENSE.txt"));
    await cp(join(root, "apps/rune/assets/T3-LICENSE.txt"), join(resources, "T3-LICENSE.txt"));
    await writeNotices(root, rust, resources);

    if (platform === "darwin") {
      await signMacBundle({
        bundle,
        hostDirectory,
        identity: macIdentity,
        keychain: environment.TOT_MAC_SIGN_KEYCHAIN,
        entitlements: join(root, "apps/rune/assets/entitlements.mac.app.plist"),
        hostEntitlements: join(root, "apps/rune/assets/entitlements.mac.plist"),
        notary,
        artifacts,
      });
    }

    const hash = async (path: PathLike | FileHandle) =>
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex");

    const executableSha256 = await hash(executable);
    const archiveName = `Tot-${version}-${target}.zip`;
    const archive = join(artifacts, archiveName);
    await rm(archive, { force: true });
    // Keep only Tot.app/... or Tot-linux-x64/... entries (no __MACOSX metadata) for existing updaters.
    execFileSync(
      "zip",
      ["-q", "-r", "-y", archive, platform === "darwin" ? "Tot.app" : basename(directory)],
      { cwd: platform === "darwin" ? directory : resolve(directory, ".."), stdio: "inherit" },
    );

    const dmg = release && platform === "darwin" ? join(artifacts, `Tot-${version}-${target}.dmg`) : undefined;
    if (dmg) {
      if (!macIdentity || !notary) throw new Error("Mac installers require signing and notarization.");
      await buildDiskImage(bundle, dmg, macIdentity, notary, environment.TOT_MAC_SIGN_KEYCHAIN);
    }
    const blockmap = platform === "darwin" ? `${archive}.blockmap` : undefined;
    const differential = blockmap ? await buildMacBlockMap(archive, blockmap) : undefined;
    const manifest = {
      schemaVersion: 1,
      shell: SHELL,
      product: "Tot",
      version,
      platform,
      arch,
      ...buildIdentity,
      ...previewMetadata,
      bundleId: bundleId ?? null,
      executable: "tot",
      executableSha256,
      archive: archiveName,
      sha256: await hash(archive),
      ...(dmg ? { dmg: basename(dmg), dmgSha256: await hash(dmg) } : {}),
      ...(blockmap && differential
        ? {
            blockmap: basename(blockmap),
            blockmapSha256: await hash(blockmap),
            archiveSha512: differential.sha512,
            archiveSize: differential.size,
            updateBlocks: updateBlocks(await readFile(archive)),
          }
        : {}),
      webAuthn: {},
      signing:
        platform === "darwin"
          ? (macIdentity ?? "Ad-hoc signature")
          : "No application signing performed",
      notarization: notary ? "Notarized and stapled" : "Not performed",
      execution: "Not validated on target platform by packaging",
      hostProgram: "blood-v1",
      hostSourceDigest: nativeDigest,
      serviceMode: "supervised-native",
      ...(platform === "darwin" ? { minimumMacOS: MAC_MINIMUM } : {}),
    };
    const manifestPath = join(artifacts, `Tot-${version}-${target}.manifest.json`);
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    const checksumPath = join(artifacts, `Tot-${version}-${target}.sha256`);
    await writeFile(
      checksumPath,
      `${manifest.sha256}  ${archiveName}\n${await hash(manifestPath)}  ${basename(manifestPath)}\n`,
    );
    const metadata = {
      shell: SHELL,
      sourceCommit,
      path: directory,
      bundle,
      executable,
      executableSha256,
      platform,
      arch,
      service: platform === "linux" ? "http://127.0.0.1:4317" : null,
      version,
      archive,
      manifestPath,
      checksumPath,
      sha256: manifest.sha256,
    };
    await mkdir(outputRoot, { recursive: true });
    await writeFile(
      join(outputRoot, `desktop-artifact-${target}.json`),
      JSON.stringify(metadata, null, 2) + "\n",
    );
    if (target === "linux-x64")
      await writeFile(
        join(outputRoot, "desktop-artifact.json"),
        JSON.stringify(metadata, null, 2) + "\n",
      );
    return metadata;
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const blood = args.at(-1) === "--blood";
  if (blood) args.pop();
  if (args.length > 1)
    throw new Error("Usage: bun scripts/desktop-build.ts [linux-x64|darwin-arm64] [--blood]");
  console.log(JSON.stringify(await packageDesktop({ target: args[0] ?? "linux-x64", blood }), null, 2));
}
