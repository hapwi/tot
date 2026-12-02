import { macPasskeyConfiguration, macPasskeyEntitlements } from "./mac-passkey-signing.ts";
import type { PasskeyConfiguration } from "../desktop/browser-passkeys.ts";
import { withBuildDirectory, withBuildLock } from "./build-cleanup.ts";
import { stageDesktopSource } from "./source-build.ts";
import { stageDesktopClient } from "./desktop-client.ts";
import { sourceIdentity } from "../src/source-identity.ts";
import { assertReleaseSource } from "./release-source.ts";
import { stageHostBundle, restoreSymlinks } from "./host-bundle.ts";
import { packager } from "@electron/packager";
import { UPDATE_CONFIG } from "../desktop/release-download.ts";
import { mkdir, cp, readFile, writeFile, rm, type FileHandle } from "node:fs/promises";
import { resolve, join, basename } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import type { PathLike } from "node:fs";
import { buildBlockMap } from "app-builder-lib/out/targets/blockmap/blockmap.js";

const root = resolve(import.meta.dirname, "..");
const target = process.argv[2] ?? "linux-x64";
const targets = {
  "linux-x64": { platform: "linux", arch: "x64" },
  "darwin-arm64": { platform: "darwin", arch: "arm64" },
} as const;
if (!(target in targets) || process.argv.length > 3)
  throw new Error(
    "Usage: node scripts/desktop-build.ts [linux-x64|darwin-arm64]. Intel Mac and universal builds are unsupported.",
  );
const { platform, arch } = targets[target as keyof typeof targets];
const { version, devDependencies } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const electronVersion = devDependencies.electron;
const development = process.env.TOT_BUILD_CHANNEL === "development";
const release = process.env.TOT_BUILD_CHANNEL === "release";
let buildIdentity: Record<string, string | undefined> | undefined;
if (development) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const identity: Record<string, string | undefined> = {
    channel: "development",
    sourceRepository: "hapwi/tot",
    sourceBranch: git("branch", "--show-current") || process.env.GITHUB_REF_NAME,
    sourceCommit: git("rev-parse", "HEAD"),
    workflowRunId: process.env.GITHUB_RUN_ID,
    workflowRunAttempt: process.env.GITHUB_RUN_ATTEMPT,
  };
  buildIdentity = identity;
  if (
    target !== "darwin-arm64" ||
    !(
      identity.sourceBranch === "feat/tot-0.4.0-local-review" ||
      (identity.sourceBranch === "main" && process.env.GITHUB_EVENT_NAME === "workflow_dispatch")
    ) ||
    process.env.GITHUB_REPOSITORY !== identity.sourceRepository ||
    process.env.GITHUB_SHA !== identity.sourceCommit ||
    !/^[1-9][0-9]*$/.test(identity.workflowRunId ?? "") ||
    !/^[1-9][0-9]*$/.test(identity.workflowRunAttempt ?? "") ||
    git("status", "--porcelain", "--untracked-files=normal")
  )
    throw new Error(
      "Development packaging requires a clean exact-commit GitHub Actions checkout on the private development branch or a manually requested main snapshot.",
    );
}
if (release) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const sourceCommit = git("rev-parse", "HEAD");
  assertReleaseSource(`v${version}`, sourceCommit);
  if (
    !/^\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(version) ||
    git("status", "--porcelain", "--untracked-files=normal")
  )
    throw new Error("Release packaging requires the exact clean authorized source.");
  buildIdentity = {
    channel: "release",
    sourceRepository: "hapwi/tot",
    sourceTag: `v${version}`,
    sourceCommit,
  };
}
if (process.env.TOT_BUILD_CHANNEL === "validation") {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  if (
    process.env.GITHUB_REPOSITORY !== "hapwi/tot" ||
    process.env.GITHUB_SHA !== git("rev-parse", "HEAD") ||
    git("status", "--porcelain", "--untracked-files=normal")
  )
    throw new Error("Package validation requires the exact clean GitHub checkout.");
  buildIdentity = {
    channel: "validation",
    sourceRepository: "hapwi/tot",
    sourceCommit: git("rev-parse", "HEAD"),
  };
}
await withBuildLock(root, target, async () => {
  const out = resolve(process.env.TOT_DESKTOP_OUTPUT ?? join(root, "out/desktop", target));
  const artifacts = resolve(process.env.TOT_DESKTOP_ARTIFACTS ?? join(root, "out/install", target));
  await mkdir(artifacts, { recursive: true });
  let icon = join(root, platform === "linux" ? "desktop/assets/tot-linux-icon.png" : "desktop/icon.png");
  if (platform === "darwin") {
    const png = await readFile(icon);
    if (png.readUInt32BE(16) !== 512 || png.readUInt32BE(20) !== 512)
      throw new Error("The Mac icon requires the existing 512px PNG.");
    const header = Buffer.alloc(16);
    header.write("icns");
    header.writeUInt32BE(png.length + 16, 4);
    header.write("ic09", 8);
    header.writeUInt32BE(png.length + 8, 12);
    icon = join(artifacts, "Tot.icns");
    await writeFile(icon, Buffer.concat([header, png]));
  }
  const bundleId = platform === "darwin" ? "com.hapwi.tot" : undefined;
  // Releases are signed with the Developer ID and notarized, so Squirrel.Mac can update them as
  // T3 Code's app is updated. Local and development builds keep an ad-hoc signature.
  const macIdentity = platform === "darwin" ? process.env.TOT_MAC_SIGN_IDENTITY : undefined;
  const notary =
    macIdentity &&
    process.env.TOT_NOTARY_KEY &&
    process.env.TOT_NOTARY_KEY_ID &&
    process.env.TOT_NOTARY_ISSUER
      ? {
          appleApiKey: process.env.TOT_NOTARY_KEY,
          appleApiKeyId: process.env.TOT_NOTARY_KEY_ID,
          appleApiIssuer: process.env.TOT_NOTARY_ISSUER,
        }
      : undefined;
  if (platform === "darwin" && release && !(macIdentity && notary))
    throw new Error(
      "Mac releases need TOT_MAC_SIGN_IDENTITY (a Developer ID Application identity) and TOT_NOTARY_KEY, TOT_NOTARY_KEY_ID and TOT_NOTARY_ISSUER (an App Store Connect API key).",
    );
  if (macIdentity && !/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(macIdentity))
    throw new Error("TOT_MAC_SIGN_IDENTITY must be a full Developer ID Application identity name.");
  const provisioningProfile =
    platform === "darwin" ? process.env.TOT_MAC_PROVISIONING_PROFILE : undefined;
  let webAuthn: PasskeyConfiguration = {};
  let macEntitlements = join(root, "desktop/entitlements.mac.plist");
  if (provisioningProfile) {
    if (!macIdentity)
      throw new Error("A Mac passkey provisioning profile requires TOT_MAC_SIGN_IDENTITY.");
    const team = macIdentity.match(/\(([A-Z0-9]{10})\)$/)![1]!;
    const decoded = execFileSync("/usr/bin/security", ["cms", "-D", "-i", provisioningProfile]);
    const extract = (key: string, format: "raw" | "json") =>
      execFileSync("/usr/bin/plutil", ["-extract", key, format, "-o", "-", "-"], {
        input: decoded,
        encoding: "utf8",
      }).trim();
    const profile = {
      ExpirationDate: extract("ExpirationDate", "raw"),
      TeamIdentifier: JSON.parse(extract("TeamIdentifier", "json")),
      Entitlements: JSON.parse(extract("Entitlements", "json")),
    };
    webAuthn = macPasskeyConfiguration(profile, team, bundleId!);
    macEntitlements = join(artifacts, "tot-passkey-entitlements.plist");
    await writeFile(
      macEntitlements,
      macPasskeyEntitlements(
        await readFile(join(root, "desktop/entitlements.mac.plist"), "utf8"),
        webAuthn,
        team,
        bundleId!,
      ),
    );
  }
  const directory = await withBuildDirectory(
    join(root, "out/desktop-source"),
    `${target}-`,
    async (desktopSource) => {
      await stageDesktopSource(join(root, "desktop"), desktopSource);
      if (platform === "linux") await cp(icon, join(desktopSource, "icon.png"));
      await rm(join(desktopSource, "assets/tot-linux-icon.png"));
      if (platform === "darwin") {
        const packagePath = join(desktopSource, "package.json");
        const metadata = JSON.parse(await readFile(packagePath, "utf8"));
        await writeFile(
          packagePath,
          JSON.stringify({ ...metadata, totWebAuthn: webAuthn }, null, 2) + "\n",
        );
        if (webAuthn.browserPasskeys) {
          // The optional macOS module must actually load in the shipped Electron runtime.
          execFileSync(
            join(root, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
            ["--input-type=module", "-e", 'await import("@electron-webauthn/macos")'],
            {
              cwd: desktopSource,
              env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
              stdio: "pipe",
            },
          );
        }
      }
      const runeTarget = platform === "darwin" ? "aarch64-apple-darwin" : "x86_64-unknown-linux-gnu";
      const runeBuild = join(root, "out/rune");
      execFileSync("cargo", ["build", "--locked", "--release", "--target", runeTarget,
        "--manifest-path", join(root, "apps/rune/Cargo.toml"), "--target-dir", runeBuild,
        "--bin", "tot-rune"], { stdio: "inherit" });
      await mkdir(join(desktopSource, "bin"), {recursive:true});
      await cp(join(runeBuild, runeTarget, "release/tot-rune"), join(desktopSource, "bin/tot-rune"));
      await stageDesktopClient(root, desktopSource);
      await stageHostBundle(root, join(desktopSource, "host"));
      const [directory] = await packager({
        dir: desktopSource,
        out,
        name: "Tot",
        executableName: "tot",
        platform,
        arch,
        electronVersion,
        appVersion: version,
        appBundleId: bundleId,
        appCategoryType: "public.app-category.developer-tools",
        ...(webAuthn.browserPasskeys && {
          protocols: [{ name: "Web URL", schemes: ["http", "https"] }],
        }),
        // macOS refuses camera access without a usage string; Tot uses it only to scan pairing QR codes.
        ...(platform === "darwin" && {
          extendInfo: {
            NSCameraUsageDescription:
              "Tot uses the camera to scan a pairing QR code from your Tot host.",
          },
        }),
        overwrite: true,
        asar: false,
        derefSymlinks: false,
        // The packager's fs.cp rewrites relative links to absolute staging paths.
        afterCopy: [({ buildPath }) => restoreSymlinks(desktopSource, buildPath)],
        prune: true,
        icon,
        ignore: [/^\/verify(?:-workbench|-background-browser)?\.js$/],
      });
      return directory;
    },
  );
  const bundle = platform === "darwin" ? join(directory, "Tot.app") : directory;
  if (development)
    execFileSync("/usr/bin/plutil", [
      "-replace",
      "CFBundleDisplayName",
      "-string",
      `Tot Development ${buildIdentity!.sourceCommit!.slice(0, 12)}`,
      join(bundle, "Contents/Info.plist"),
    ]);
  const resources = platform === "darwin" ? join(bundle, "Contents/Resources") : directory;
  if (development)
    await writeFile(
      join(resources, "tot-development.json"),
      JSON.stringify({ product: "Tot", version, platform, arch, ...buildIdentity }, null, 2) + "\n",
    );
  if (release || process.env.TOT_BUILD_CHANNEL === "validation")
    await writeFile(
      join(resources, "tot-release.json"),
      JSON.stringify({ product: "Tot", version, platform, arch, ...buildIdentity }, null, 2) + "\n",
    );
  if (platform === "linux") {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    await writeFile(
      join(resources, "tot-source.json"),
      JSON.stringify(
        {
          product: "Tot",
          version,
          platform,
          arch,
          sourceCommit: git("rev-parse", "HEAD"),
          sourceBranch: git("branch", "--show-current"),
          sourceDirty: Boolean(git("status", "--porcelain", "--untracked-files=normal")),
        },
        null,
        2,
      ) + "\n",
    );
  }
  await cp(join(root, "LICENSE"), join(resources, "Tot-LICENSE.txt"));
  await cp(join(root, "desktop/T3-LICENSE.txt"), join(resources, "T3-LICENSE.txt"));
  if (platform === "darwin") {
    await cp(join(directory, "LICENSE"), join(resources, "Electron-LICENSE.txt"));
    await cp(join(directory, "LICENSES.chromium.html"), join(resources, "LICENSES.chromium.html"));
  }
  if (platform === "darwin" && !macIdentity)
    execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", bundle], {
      stdio: "inherit",
    });
  // Electron's updater reads its cache folder from app-update.yml in Resources. electron-builder writes
  // it for the Linux AppImage; the Mac app is packaged without electron-builder, so write the same file.
  if (platform === "darwin") await writeFile(join(resources, "app-update.yml"), UPDATE_CONFIG);
  if (macIdentity) {
    // Sign last: every file written into the bundle above is part of the sealed signature.
    const { sign } = await import("@electron/osx-sign");
    await sign({
      app: bundle,
      identity: macIdentity,
      ...(provisioningProfile ? { provisioningProfile } : {}),
      optionsForFile: (file) => ({
        hardenedRuntime: true,
        entitlements:
          file === bundle ? macEntitlements : join(root, "desktop/entitlements.mac.plist"),
      }),
    });
    if (notary) {
      const { notarize } = await import("@electron/notarize");
      // Submits through notarytool, waits for Apple's answer and staples the ticket to the app.
      await notarize({ appPath: bundle, ...notary });
    }
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], {
      stdio: "inherit",
    });
    if (notary)
      execFileSync("/usr/bin/xcrun", ["stapler", "validate", bundle], { stdio: "inherit" });
  }
  const archiveName = `Tot-${version}-${target}.zip`;
  const archive = join(artifacts, archiveName);
  await rm(archive, { force: true });
  execFileSync(
    "zip",
    ["-q", "-r", "-y", archive, platform === "darwin" ? "Tot.app" : basename(directory)],
    { cwd: platform === "darwin" ? directory : resolve(directory, ".."), stdio: "inherit" },
  );
  const hash = async (path: PathLike | FileHandle) =>
    createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  const blockmap = platform === "darwin" ? `${archive}.blockmap` : undefined;
  const differential = blockmap ? await buildBlockMap(archive, "gzip", blockmap) : undefined;
  const manifest = {
    schemaVersion: 1,
    product: "Tot",
    version,
    platform,
    arch,
    electron: electronVersion,
    ...buildIdentity,
    bundleId: bundleId ?? null,
    archive: archiveName,
    sha256: await hash(archive),
    ...(blockmap && differential
      ? {
          blockmap: basename(blockmap),
          blockmapSha256: await hash(blockmap),
          archiveSha512: differential.sha512,
          archiveSize: differential.size,
        }
      : {}),
    webAuthn,
    signing: macIdentity ?? "No application signing performed",
    notarization: notary ? "Notarized and stapled" : "Not performed",
    execution: "Not validated on target platform by packaging",
    hostSourceDigest: sourceIdentity().sourceDigest,
    serviceMode: platform === "darwin" ? "remote-client" : "existing-local-linux-service",
    ...(platform === "darwin"
      ? {
          minimumMacOS:
            (await readFile(join(bundle, "Contents/Info.plist"), "utf8")).match(
              /<key>LSMinimumSystemVersion<\/key>\s*<string>([^<]+)<\/string>/,
            )?.[1] ?? null,
        }
      : {}),
  };
  const manifestPath = join(artifacts, `Tot-${version}-${target}.manifest.json`);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  const checksumPath = join(artifacts, `Tot-${version}-${target}.sha256`);
  await writeFile(
    checksumPath,
    `${manifest.sha256}  ${archiveName}\n${await hash(manifestPath)}  ${basename(manifestPath)}\n`,
  );
  const metadata = {
    sourceCommit: sourceIdentity().sourceCommit,
    path: directory,
    bundle,
    platform,
    arch,
    service: platform === "linux" ? "http://127.0.0.1:4317" : null,
    electron: electronVersion,
    version,
    archive,
    manifestPath,
    checksumPath,
    sha256: manifest.sha256,
  };
  await mkdir(join(root, "out"), { recursive: true });
  await writeFile(
    join(root, `out/desktop-artifact-${target}.json`),
    JSON.stringify(metadata, null, 2) + "\n",
  );
  if (target === "linux-x64")
    await writeFile(
      join(root, "out/desktop-artifact.json"),
      JSON.stringify(metadata, null, 2) + "\n",
    );
  console.log(JSON.stringify(metadata, null, 2));
});
