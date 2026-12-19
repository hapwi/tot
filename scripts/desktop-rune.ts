/**
 * Build, verify, run and install the standalone Tot desktop window (the native Rune app).
 *
 * The standalone window has its own artifacts: `out/rune-desktop-artifact-<target>.json` and
 * `Tot-Rune-<version>[+<commit>]-<target>.{tar.gz,zip}` plus matching `.manifest.json` and
 * `.sha256`. It never writes the Electron app's `out/desktop-artifact*.json` or
 * `Tot-<version>-<target>.*` names, and its installer refuses Electron artifacts.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  access,
  chmod,
  constants as fsConstants,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { browserTeam, engineBundle, packageMacEngine } from "../apps/cef/package-mac.ts";
import { withBuildDirectory } from "./build-cleanup.ts";
import { writeRuneNotices } from "./rune-notices.ts";
import { assertReleaseSource } from "./release-source.ts";

export const SHELL = "rune-native";
export const targets = {
  "linux-x64": { platform: "linux", arch: "x64", rust: "x86_64-unknown-linux-gnu" },
  "darwin-arm64": { platform: "darwin", arch: "arm64", rust: "aarch64-apple-darwin" },
} as const;
/** Distinct from the Electron app's com.hapwi.tot, so updates, keychain items and permissions never mix. */
export const MAC_BUNDLE_ID = "com.hapwi.tot.rune";
export const MAC_MINIMUM = "13.0";
export type Target = keyof typeof targets;
export type BuildChannel = "local" | "development" | "release" | "validation";

export type BuildIdentity = {
  channel: BuildChannel;
  sourceCommit: string;
  sourceDirty: boolean;
  sourceRepository?: string;
  sourceTag?: string;
  sourceBranch?: string;
  workflowRunId?: string;
  workflowRunAttempt?: string;
};

export type RuneArtifact = BuildIdentity & {
  shell: typeof SHELL;
  product: "Tot";
  version: string;
  platform: string;
  arch: string;
  bundleId: string | null;
  displayName?: string;
  signing: string;
  notarization: string;
  path: string;
  /** The Mac app bundle inside `path`; null on Linux. */
  bundle: string | null;
  executable: string;
  executableSha256: string;
  archive: string;
  manifestPath: string;
  checksumPath: string;
  sha256: string;
};

const sha256 = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

export function defaultTarget(host = process.platform, arch = process.arch): Target {
  if (host === "darwin" && arch === "arm64") return "darwin-arm64";
  return "linux-x64";
}

export function selectTarget(
  value?: string,
  host = process.platform,
  arch = process.arch,
): Target {
  const chosen = value ?? defaultTarget(host, arch);
  if (!(chosen in targets))
    throw new Error(
      "Usage: node scripts/desktop-rune.ts build [linux-x64|darwin-arm64]. Intel Mac and universal builds are unsupported.",
    );
  const spec = targets[chosen as Target];
  if (spec.platform !== host)
    throw new Error(`Build the ${chosen} window on a ${spec.platform} computer.`);
  if (spec.arch !== arch)
    throw new Error(
      `Build the ${chosen} window on a ${spec.platform} ${spec.arch} computer. Intel Mac and universal builds are unsupported.`,
    );
  return chosen as Target;
}

export function runeReleaseAssetNames(version: string, target: Target) {
  const base = `Tot-Rune-${version}-${target}`;
  const archive = target === "darwin-arm64" ? `${base}.zip` : `${base}.tar.gz`;
  return [archive, `${base}.manifest.json`, `${base}.sha256`] as const;
}

const plistValue = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const MAC_ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>com.apple.security.device.audio-input</key>
\t<true/>
</dict>
</plist>
`;

export function infoPlist(version: string, displayName = "Tot") {
  const entries: [string, string][] = [
    ["CFBundleDevelopmentRegion", "en"],
    ["CFBundleDisplayName", displayName],
    ["CFBundleExecutable", "tot-rune"],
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
    ["NSPrincipalClass", "NSApplication"],
    ["NSMicrophoneUsageDescription", "Dictate a message or talk with Tot in Live Voice."],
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
</dict>
</plist>
`;
}

const unescapeXml = (value: string) =>
  value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

export function readPlistString(xml: string, key: string): string | null {
  const pattern = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`);
  const match = xml.match(pattern);
  return match ? unescapeXml(match[1]) : null;
}

/** The existing 512px icon as a one-entry icns, as the Electron Mac build makes it. */
export async function icns(png: string, output: string) {
  const bytes = await readFile(png);
  if (bytes.readUInt32BE(16) !== 512 || bytes.readUInt32BE(20) !== 512)
    throw new Error("The Mac icon requires the existing 512px PNG.");
  const header = Buffer.alloc(16);
  header.write("icns");
  header.writeUInt32BE(bytes.length + 16, 4);
  header.write("ic09", 8);
  header.writeUInt32BE(bytes.length + 8, 12);
  await writeFile(output, Buffer.concat([header, bytes]));
}

/** Developer ID signing and notarization only when their credentials are supplied; ad-hoc otherwise. */
export function macSigning(environment: NodeJS.ProcessEnv) {
  const identity = environment.TOT_MAC_SIGN_IDENTITY || undefined;
  if (identity && !/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(identity))
    throw new Error("TOT_MAC_SIGN_IDENTITY must be a full Developer ID Application identity name.");
  const key = environment.TOT_NOTARY_KEY || undefined;
  const keyId = environment.TOT_NOTARY_KEY_ID || undefined;
  const issuer = environment.TOT_NOTARY_ISSUER || undefined;
  const hasAnyNotary = Boolean(key || keyId || issuer);
  const hasAllNotary = Boolean(key && keyId && issuer);
  if (hasAnyNotary && (!identity || !hasAllNotary))
    throw new Error(
      "Mac notarization requires TOT_MAC_SIGN_IDENTITY, TOT_NOTARY_KEY, TOT_NOTARY_KEY_ID and TOT_NOTARY_ISSUER together.",
    );
  const notary = identity && hasAllNotary ? { key: key!, keyId: keyId!, issuer: issuer! } : undefined;
  return { identity, notary };
}

export function resolveBuildIdentity({
  root,
  target,
  version,
  environment = process.env,
  git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim(),
}: {
  root: string;
  target: Target;
  version: string;
  environment?: NodeJS.ProcessEnv;
  git?: (...args: string[]) => string;
}): BuildIdentity {
  const rawChannel = environment.TOT_BUILD_CHANNEL || "local";
  const sourceCommit = git("rev-parse", "HEAD");
  const sourceDirty = Boolean(git("status", "--porcelain", "--untracked-files=normal"));

  if (rawChannel === "local") {
    return { channel: "local", sourceCommit, sourceDirty };
  }
  if (rawChannel === "development") {
    const sourceBranch = git("branch", "--show-current") || environment.GITHUB_REF_NAME || "";
    const workflowRunId = environment.GITHUB_RUN_ID;
    const workflowRunAttempt = environment.GITHUB_RUN_ATTEMPT;
    if (
      target !== "darwin-arm64" ||
      !(
        sourceBranch === "feat/tot-0.4.0-local-review" ||
        (sourceBranch === "main" && environment.GITHUB_EVENT_NAME === "workflow_dispatch")
      ) ||
      environment.GITHUB_REPOSITORY !== "hapwi/tot" ||
      environment.GITHUB_SHA !== sourceCommit ||
      !/^[1-9][0-9]*$/.test(workflowRunId ?? "") ||
      !/^[1-9][0-9]*$/.test(workflowRunAttempt ?? "") ||
      sourceDirty
    )
      throw new Error(
        "Development packaging requires a clean exact-commit GitHub Actions checkout on the private development branch or a manually requested main snapshot.",
      );
    return {
      channel: "development",
      sourceRepository: "hapwi/tot",
      sourceBranch,
      sourceCommit,
      sourceDirty: false,
      workflowRunId,
      workflowRunAttempt,
    };
  }
  if (rawChannel === "release") {
    assertReleaseSource(`v${version}`, sourceCommit, environment);
    if (!/^\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(version) || sourceDirty)
      throw new Error("Release packaging requires the exact clean authorized source.");
    return {
      channel: "release",
      sourceRepository: "hapwi/tot",
      sourceTag: `v${version}`,
      sourceCommit,
      sourceDirty: false,
    };
  }
  if (rawChannel === "validation") {
    if (
      environment.GITHUB_REPOSITORY !== "hapwi/tot" ||
      environment.GITHUB_SHA !== sourceCommit ||
      sourceDirty
    )
      throw new Error("Package validation requires the exact clean GitHub checkout.");
    return {
      channel: "validation",
      sourceRepository: "hapwi/tot",
      sourceCommit,
      sourceDirty: false,
    };
  }
  throw new Error(
    `Unsupported TOT_BUILD_CHANNEL: ${rawChannel}. Expected local, development, validation or release.`,
  );
}

export async function buildRune({
  root = resolve(import.meta.dirname, ".."),
  target: requested,
  environment = process.env,
}: { root?: string; target?: string; environment?: NodeJS.ProcessEnv } = {}) {
  const target = selectTarget(requested);
  const { platform, arch, rust } = targets[target];
  const mac = platform === "darwin";
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const buildIdentity = resolveBuildIdentity({ root, target, version, environment });
  const signing = mac ? macSigning(environment) : { identity: undefined, notary: undefined };
  if (mac && buildIdentity.channel === "release" && !(signing.identity && signing.notary))
    throw new Error(
      "Mac releases need TOT_MAC_SIGN_IDENTITY (a Developer ID Application identity) and TOT_NOTARY_KEY, TOT_NOTARY_KEY_ID and TOT_NOTARY_ISSUER (an App Store Connect API key).",
    );

  const targetDir = resolve(environment.TOT_RUNE_TARGET_DIR ?? join(root, "out/rune"));
  execFileSync(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "--target",
      rust,
      "--manifest-path",
      join(root, "apps/rune/Cargo.toml"),
      "--target-dir",
      targetDir,
      "--bin",
      "tot-rune",
    ],
    { stdio: "inherit", env: { ...environment, ...(mac ? { TOT_MAC_BROWSER_TEAM: browserTeam(signing.identity) } : {}) } },
  );

  const label =
    buildIdentity.channel === "local"
      ? `Tot-Rune-${version}+${buildIdentity.sourceCommit.slice(0, 12)}${buildIdentity.sourceDirty ? "-dirty" : ""}-${target}`
      : `Tot-Rune-${version}-${target}`;
  const out = resolve(environment.TOT_RUNE_OUTPUT ?? join(root, "out/rune-desktop", target));
  const artifacts = resolve(
    environment.TOT_RUNE_ARTIFACTS ?? join(root, "out/install-rune", target),
  );
  const directory = join(out, label);
  const bundle = mac ? join(directory, "Tot.app") : null;
  const resources = bundle ? join(bundle, "Contents/Resources") : directory;
  const executable = bundle
    ? join(bundle, "Contents/MacOS/tot-rune")
    : join(directory, "bin/tot-rune");
  const displayName =
    mac && buildIdentity.channel === "development"
      ? `Tot Development ${buildIdentity.sourceCommit.slice(0, 12)}`
      : "Tot";

  await rm(directory, { recursive: true, force: true });
  await mkdir(join(executable, ".."), { recursive: true });
  await mkdir(resources, { recursive: true });
  await mkdir(artifacts, { recursive: true });
  await cp(join(targetDir, rust, "release/tot-rune"), executable);
  await chmod(executable, 0o755);

  if (bundle) {
    await withBuildDirectory(out, ".browser-", async (scratch) => {
      const engine = packageMacEngine(root, scratch, join(targetDir, "browser"), environment);
      const helpers = join(bundle, "Contents/Helpers");
      await mkdir(helpers, { recursive: true });
      await rename(engine, join(helpers, engineBundle));
    });
    const plistPath = join(bundle, "Contents/Info.plist");
    await writeFile(plistPath, infoPlist(version, displayName));
    await writeFile(join(bundle, "Contents/PkgInfo"), "APPL????");
    await icns(join(root, "apps/rune/assets/icon.png"), join(resources, "Tot.icns"));
    execFileSync("/usr/bin/plutil", ["-lint", plistPath], { stdio: "inherit" });
  } else {
    await mkdir(join(directory, "share"), { recursive: true });
    await cp(join(root, "apps/rune/assets/tot-linux-icon.png"), join(directory, "share/icon.png"));
  }
  await cp(join(root, "LICENSE"), join(resources, "Tot-LICENSE.txt"));
  await writeRuneNotices(root, rust, resources);

  const baseIdentity = {
    shell: SHELL as typeof SHELL,
    product: "Tot" as const,
    version,
    platform,
    arch,
    ...buildIdentity,
    bundleId: mac ? MAC_BUNDLE_ID : null,
    ...(mac ? { displayName } : {}),
    signing: mac ? (signing.identity ?? "Ad-hoc signature") : "No application signing performed",
    notarization: signing.notary ? "Notarized and stapled" : "Not performed",
  };
  // Written before signing, so the Mac signature seals the build's provenance.
  // On Mac, codesign rewrites the Mach-O LC_CODE_SIGNATURE segment, so the final signed
  // executableSha256 is computed after signing and recorded in the manifest/artifact metadata.
  await writeFile(
    join(resources, "tot-rune-build.json"),
    JSON.stringify(
      mac ? baseIdentity : { ...baseIdentity, executableSha256: await sha256(executable) },
      null,
      2,
    ) + "\n",
  );

  if (bundle) {
    // The hardened runtime blocks the microphone unless the signature grants audio input.
    const entitlements = join(artifacts, `${label}.entitlements.plist`);
    await writeFile(entitlements, MAC_ENTITLEMENTS);
    execFileSync(
      "/usr/bin/codesign",
      signing.identity
        ? ["--force", "--options", "runtime", "--timestamp", "--entitlements", entitlements, "--sign", signing.identity, bundle]
        : ["--force", "--entitlements", entitlements, "--sign", "-", bundle],
      { stdio: "inherit" },
    );
    await rm(entitlements, { force: true });
    if (signing.notary) {
      const submission = join(artifacts, `${label}.notary.zip`);
      await rm(submission, { force: true });
      execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", bundle, submission]);
      try {
        execFileSync(
          "/usr/bin/xcrun",
          [
            "notarytool",
            "submit",
            submission,
            "--key",
            signing.notary.key,
            "--key-id",
            signing.notary.keyId,
            "--issuer",
            signing.notary.issuer,
            "--wait",
          ],
          { stdio: "inherit" },
        );
      } finally {
        await rm(submission, { force: true });
      }
      execFileSync("/usr/bin/xcrun", ["stapler", "staple", bundle], { stdio: "inherit" });
      execFileSync("/usr/bin/xcrun", ["stapler", "validate", bundle], { stdio: "inherit" });
    }
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], {
      stdio: "inherit",
    });
  }

  const executableSha256 = await sha256(executable);
  const identity = {
    ...baseIdentity,
    executableSha256,
  };

  const archiveName = mac ? `${label}.zip` : `${label}.tar.gz`;
  const archive = join(artifacts, archiveName);
  await rm(archive, { force: true });
  if (bundle)
    execFileSync("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", bundle, archive]);
  else
    execFileSync(
      "tar",
      ["--sort=name", "--owner=0", "--group=0", "--numeric-owner", "-czf", archive, label],
      { cwd: out, stdio: "inherit" },
    );

  const manifest = {
    schemaVersion: 1,
    ...identity,
    archive: archiveName,
    sha256: await sha256(archive),
    ...(mac ? { minimumMacOS: MAC_MINIMUM } : {}),
    execution: "Not validated on target platform by packaging",
    hostLifecycle:
      "Uses the installed Tot host and its supervisor specs; does not install or update the host",
  };
  const manifestPath = join(artifacts, `${label}.manifest.json`);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  const checksumPath = join(artifacts, `${label}.sha256`);
  await writeFile(
    checksumPath,
    `${manifest.sha256}  ${archiveName}\n${await sha256(manifestPath)}  ${basename(manifestPath)}\n`,
  );

  const metadata: RuneArtifact = {
    ...identity,
    path: directory,
    bundle,
    executable,
    archive,
    manifestPath,
    checksumPath,
    sha256: manifest.sha256,
  };
  const metadataPath = resolve(
    environment.TOT_RUNE_ARTIFACT ?? join(root, `out/rune-desktop-artifact-${target}.json`),
  );
  await mkdir(join(metadataPath, ".."), { recursive: true });
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2) + "\n");
  return metadata;
}

/** Validates artifact metadata, refusing the Electron app's desktop artifacts. */
export function runeArtifact(value: unknown, expectedTarget?: Target): RuneArtifact {
  const record = value as Partial<RuneArtifact> & { electron?: unknown };
  if (!record || typeof record !== "object" || "electron" in record || record.shell !== SHELL)
    throw new Error(
      "This is not a native Tot window artifact. Electron desktop artifacts are no longer supported.",
    );
  const targetKey = `${record.platform}-${record.arch}` as Target;
  if (!(targetKey in targets))
    throw new Error("The standalone window artifact targets an unsupported platform.");
  if (expectedTarget && targetKey !== expectedTarget)
    throw new Error(`The standalone installer requires a ${expectedTarget} artifact.`);
  for (const key of [
    "path",
    "executable",
    "executableSha256",
    "version",
    "sourceCommit",
    "channel",
    "archive",
    "manifestPath",
    "checksumPath",
    "sha256",
  ] as const)
    if (typeof record[key] !== "string" || !record[key])
      throw new Error("The standalone window artifact is incomplete.");
  if (!["local", "development", "release", "validation"].includes(record.channel!))
    throw new Error("The standalone window artifact has an unknown build channel.");
  if (record.platform === "darwin") {
    if (record.bundleId !== MAC_BUNDLE_ID)
      throw new Error("The Mac standalone window artifact has an unexpected bundle identity.");
    if (typeof record.bundle !== "string" || !record.bundle)
      throw new Error("The Mac standalone window artifact is missing its app bundle path.");
  } else if (record.bundle !== null && record.bundle !== undefined) {
    throw new Error("A Linux standalone window artifact cannot carry a Mac app bundle.");
  }
  return record as RuneArtifact;
}

function parseChecksums(text: string, archiveName: string, manifestName: string) {
  const lines = text.trimEnd().split("\n");
  if (lines.length !== 2)
    throw new Error("The checksum file must describe exactly the archive and manifest.");
  const parsed = new Map<string, string>();
  for (const line of lines) {
    const match = line.match(/^([a-f0-9]{64})  (.+)$/);
    if (!match) throw new Error("The checksum file contains an invalid entry.");
    parsed.set(match[2], match[1]);
  }
  if (!parsed.has(archiveName) || !parsed.has(manifestName) || parsed.size !== 2)
    throw new Error("The checksum file does not match the expected archive and manifest.");
  return { archive: parsed.get(archiveName)!, manifest: parsed.get(manifestName)! };
}

function assertMatchingProvenance(
  manifest: Record<string, unknown>,
  sealed: Record<string, unknown>,
  { requireExecutableHash }: { requireExecutableHash: boolean },
) {
  for (const key of [
    "shell",
    "product",
    "version",
    "platform",
    "arch",
    "channel",
    "sourceCommit",
    "sourceDirty",
    ...(requireExecutableHash ? ["executableSha256"] : []),
    "bundleId",
    "signing",
    "notarization",
    "sourceRepository",
    "sourceTag",
    "sourceBranch",
    "workflowRunId",
    "workflowRunAttempt",
    "displayName",
  ]) {
    if (manifest[key] !== sealed[key])
      throw new Error(`Bundled provenance disagrees with the manifest: ${key}.`);
  }
}

export async function verifyRune({
  root = resolve(import.meta.dirname, ".."),
  target: requested,
  artifactPath,
  environment = process.env,
  platform = process.platform,
  skipSystemChecks = false,
}: {
  root?: string;
  target?: string;
  artifactPath?: string;
  environment?: NodeJS.ProcessEnv;
  platform?: string;
  skipSystemChecks?: boolean;
} = {}) {
  const target = (requested ?? defaultTarget()) as Target;
  if (!(target in targets))
    throw new Error("Usage: node scripts/desktop-rune.ts verify [linux-x64|darwin-arm64]");
  const metadataPath = resolve(
    artifactPath ?? environment.TOT_RUNE_ARTIFACT ?? join(root, `out/rune-desktop-artifact-${target}.json`),
  );
  const artifact = runeArtifact(JSON.parse(await readFile(metadataPath, "utf8")), target);
  const manifest = JSON.parse(await readFile(artifact.manifestPath, "utf8")) as Record<
    string,
    unknown
  >;
  const checksums = parseChecksums(
    await readFile(artifact.checksumPath, "utf8"),
    basename(artifact.archive),
    basename(artifact.manifestPath),
  );
  const actualArchiveSha = await sha256(artifact.archive);
  const actualManifestSha = await sha256(artifact.manifestPath);
  if (actualArchiveSha !== checksums.archive || actualArchiveSha !== manifest.sha256)
    throw new Error("Archive checksum verification failed.");
  if (actualManifestSha !== checksums.manifest)
    throw new Error("Manifest checksum verification failed.");

  if (
    manifest.schemaVersion !== 1 ||
    manifest.shell !== SHELL ||
    manifest.product !== "Tot" ||
    manifest.version !== artifact.version ||
    manifest.platform !== artifact.platform ||
    manifest.arch !== artifact.arch ||
    manifest.channel !== artifact.channel ||
    manifest.sourceCommit !== artifact.sourceCommit ||
    manifest.executableSha256 !== artifact.executableSha256 ||
    manifest.archive !== basename(artifact.archive)
  )
    throw new Error("Manifest identity disagrees with the packaged artifact metadata.");

  if (manifest.channel === "release") {
    if (
      manifest.sourceRepository !== "hapwi/tot" ||
      manifest.sourceTag !== `v${artifact.version}` ||
      manifest.sourceDirty !== false
    )
      throw new Error("Release manifest lacks clean exact-tag provenance.");
    if (target === "darwin-arm64") {
      if (
        typeof manifest.signing !== "string" ||
        !/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(manifest.signing) ||
        manifest.notarization !== "Notarized and stapled"
      )
        throw new Error("Mac release manifest must record Developer ID signing and notarization.");
    }
  } else if (manifest.channel === "development") {
    if (
      manifest.sourceRepository !== "hapwi/tot" ||
      manifest.sourceDirty !== false ||
      typeof manifest.workflowRunId !== "string" ||
      typeof manifest.workflowRunAttempt !== "string"
    )
      throw new Error("Development manifest lacks exact workflow provenance.");
  } else if (manifest.channel === "validation") {
    if (manifest.sourceRepository !== "hapwi/tot" || manifest.sourceDirty !== false)
      throw new Error("Validation manifest lacks clean repository provenance.");
  }

  const extracted = await mkdtemp(join(tmpdir(), "tot-rune-verify-"));
  try {
    if (target === "darwin-arm64") {
      if (manifest.bundleId !== MAC_BUNDLE_ID || manifest.minimumMacOS !== MAC_MINIMUM)
        throw new Error("Mac manifest metadata does not match expected Tot Rune bundle settings.");
      const entries = execFileSync("unzip", ["-Z1", artifact.archive], { encoding: "utf8" })
        .trim()
        .split("\n")
        .filter(Boolean);
      if (
        entries.length === 0 ||
        entries.some(
          (entry) =>
            !(
              entry === "Tot.app/" ||
              entry.startsWith("Tot.app/") ||
              entry === "__MACOSX/" ||
              entry === "__MACOSX/Tot.app/" ||
              entry.startsWith("__MACOSX/Tot.app/")
            ) || /(^|\/)\.\.(\/|$)|\\/.test(entry),
        )
      )
        throw new Error("Unexpected paths inside the Mac archive.");
      if (platform === "darwin")
        execFileSync("/usr/bin/ditto", ["-x", "-k", artifact.archive, extracted]);
      else execFileSync("unzip", ["-q", artifact.archive, "-d", extracted]);

      const app = join(extracted, "Tot.app");
      const plistXml = await readFile(join(app, "Contents/Info.plist"), "utf8");
      const expectedDisplayName =
        typeof manifest.displayName === "string" ? manifest.displayName : "Tot";
      if (
        readPlistString(plistXml, "CFBundleIdentifier") !== MAC_BUNDLE_ID ||
        readPlistString(plistXml, "CFBundleExecutable") !== "tot-rune" ||
        readPlistString(plistXml, "CFBundleShortVersionString") !== artifact.version ||
        readPlistString(plistXml, "CFBundleVersion") !== artifact.version ||
        readPlistString(plistXml, "CFBundleDisplayName") !== expectedDisplayName ||
        readPlistString(plistXml, "LSMinimumSystemVersion") !== MAC_MINIMUM
      )
        throw new Error("Extracted Mac Info.plist metadata disagrees with the build.");
      if ((await readFile(join(app, "Contents/PkgInfo"), "utf8")) !== "APPL????")
        throw new Error("Extracted Mac bundle is missing a valid PkgInfo.");
      await access(join(app, "Contents/Resources/Tot.icns"));
      await access(join(app, "Contents/Resources/Tot-LICENSE.txt"));

      const sealed = JSON.parse(
        await readFile(join(app, "Contents/Resources/tot-rune-build.json"), "utf8"),
      ) as Record<string, unknown>;
      assertMatchingProvenance(manifest, sealed, { requireExecutableHash: false });

      const bin = join(app, "Contents/MacOS/tot-rune");
      await access(bin, fsConstants.X_OK);
      if ((await sha256(bin)) !== artifact.executableSha256)
        throw new Error("Extracted Mac executable digest disagrees with manifest.");

      if (!skipSystemChecks && platform === "darwin") {
        const fileType = execFileSync("file", ["-b", bin], { encoding: "utf8" }).trim();
        if (!/^Mach-O 64-bit (executable arm64|arm64 executable)(,|$)/.test(fileType))
          throw new Error(`Extracted Mac binary is not arm64 Mach-O: ${fileType}`);
        execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], {
          stdio: "inherit",
        });
        if (
          typeof manifest.signing === "string" &&
          manifest.signing.startsWith("Developer ID Application:")
        ) {
          const info = spawnSync("/usr/bin/codesign", ["-dvv", app], { encoding: "utf8" });
          const combined = `${info.stdout ?? ""}\n${info.stderr ?? ""}`;
          if (info.status !== 0 || !combined.includes(`Authority=${manifest.signing}`))
            throw new Error("Extracted Mac signature authority disagrees with manifest.");
        }
        if (manifest.notarization === "Notarized and stapled") {
          execFileSync("/usr/bin/xcrun", ["stapler", "validate", app], { stdio: "inherit" });
        }
      }
    } else {
      const top = basename(artifact.archive, ".tar.gz");
      const entries = execFileSync("tar", ["-tzf", artifact.archive], { encoding: "utf8" })
        .trim()
        .split("\n")
        .filter(Boolean);
      if (
        entries.length === 0 ||
        entries.some(
          (entry) =>
            !(entry === `${top}/` || entry.startsWith(`${top}/`)) ||
            /(^|\/)\.\.(\/|$)|\\/.test(entry),
        )
      )
        throw new Error("Unexpected paths inside the Linux archive.");
      execFileSync("tar", ["-xzf", artifact.archive, "-C", extracted]);

      const dir = join(extracted, top);
      await access(join(dir, "Tot-LICENSE.txt"));
      await access(join(dir, "share/icon.png"));
      const sealed = JSON.parse(
        await readFile(join(dir, "tot-rune-build.json"), "utf8"),
      ) as Record<string, unknown>;
      assertMatchingProvenance(manifest, sealed, { requireExecutableHash: true });

      const bin = join(dir, "bin/tot-rune");
      await access(bin, fsConstants.X_OK);
      if ((await sha256(bin)) !== artifact.executableSha256)
        throw new Error("Extracted Linux executable digest disagrees with manifest.");
      if (!skipSystemChecks) {
        const fileType = execFileSync("file", ["-b", bin], { encoding: "utf8" }).trim();
        if (!/^ELF 64-bit LSB .*x86-64/.test(fileType))
          throw new Error(`Extracted Linux binary is not x86-64 ELF: ${fileType}`);
      }
    }
  } finally {
    await rm(extracted, { recursive: true, force: true });
  }

  return {
    verified: true,
    target,
    version: artifact.version,
    channel: artifact.channel,
    sourceCommit: artifact.sourceCommit,
    signing: artifact.signing,
    notarization: artifact.notarization,
    archive: artifact.archive,
  };
}

async function readIfPresent(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

async function writeManagedLauncher(launcher: string, executable: string, suffix: string) {
  await mkdir(join(launcher, ".."), { recursive: true });
  const staged = `${launcher}.next-${suffix}`;
  await writeFile(
    staged,
    `#!/bin/sh\n# Tot managed Rune launcher\nexec ${shellQuote(executable)} "$@"\n`,
    { mode: 0o755 },
  );
  await chmod(staged, 0o755);
  await rename(staged, launcher);
}

export async function installRune({
  root = resolve(import.meta.dirname, ".."),
  home = homedir(),
  environment = process.env,
  platform = process.platform,
  arch = process.arch,
  skipSystemChecks = false,
}: {
  root?: string;
  home?: string;
  environment?: NodeJS.ProcessEnv;
  platform?: string;
  arch?: string;
  skipSystemChecks?: boolean;
} = {}) {
  const suffix = `${Date.now()}-${randomUUID()}`;
  const bins = join(home, ".local/bin");
  const launcher = join(bins, "tot-rune");
  const previousLauncher = await readIfPresent(launcher);
  if (previousLauncher !== null && !previousLauncher.includes("# Tot managed Rune launcher"))
    throw new Error("An unrelated tot-rune launcher already exists. Preserve it before installing.");

  if (platform === "darwin") {
    if (arch !== "arm64")
      throw new Error(
        "The Mac standalone window installer supports Apple Silicon (arm64) only. Intel Mac and universal builds are unsupported.",
      );
    const metadataPath =
      environment.TOT_RUNE_ARTIFACT ?? join(root, "out/rune-desktop-artifact-darwin-arm64.json");
    const artifact = runeArtifact(JSON.parse(await readFile(metadataPath, "utf8")), "darwin-arm64");
    const sourceBundle = artifact.bundle!;
    const plistXml = await readFile(join(sourceBundle, "Contents/Info.plist"), "utf8");
    if (
      readPlistString(plistXml, "CFBundleIdentifier") !== MAC_BUNDLE_ID ||
      readPlistString(plistXml, "CFBundleExecutable") !== "tot-rune" ||
      readPlistString(plistXml, "CFBundleShortVersionString") !== artifact.version
    )
      throw new Error("The Mac standalone app bundle metadata does not match its artifact.");
    const sealed = JSON.parse(
      await readFile(join(sourceBundle, "Contents/Resources/tot-rune-build.json"), "utf8"),
    ) as Record<string, unknown>;
    if (
      sealed.shell !== SHELL ||
      sealed.version !== artifact.version ||
      sealed.sourceCommit !== artifact.sourceCommit ||
      sealed.bundleId !== MAC_BUNDLE_ID
    )
      throw new Error("The Mac standalone app bundle provenance does not match its artifact.");
    if ((await sha256(artifact.executable)) !== artifact.executableSha256)
      throw new Error("The standalone window executable changed after it was built. Rebuild it.");

    const useMacTools = !skipSystemChecks && process.platform === "darwin";
    if (useMacTools) {
      execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", sourceBundle], {
        stdio: "inherit",
      });
    }

    const applications = resolve(
      environment.TOT_RUNE_APPLICATIONS_DIR ?? join(home, "Applications"),
    );
    const destination = join(applications, "Tot Rune.app");
    const existingDest = await lstatIfPresent(destination);
    if (existingDest) {
      if (existingDest.isSymbolicLink() || !existingDest.isDirectory())
        throw new Error("An unrelated Tot Rune.app already exists. It was preserved.");
      const existingPlist = await readIfPresent(join(destination, "Contents/Info.plist"));
      if (!existingPlist || readPlistString(existingPlist, "CFBundleIdentifier") !== MAC_BUNDLE_ID)
        throw new Error("An unrelated Tot Rune.app already exists. It was preserved.");
    }

    await mkdir(applications, { recursive: true, mode: 0o755 });
    const stageRoot = join(applications, `.tot-rune-install-${suffix}`);
    const stagedBundle = join(stageRoot, "Tot Rune.app");
    let backup: string | null = null;
    try {
      await mkdir(stageRoot, { recursive: true, mode: 0o755 });
      if (useMacTools) execFileSync("/usr/bin/ditto", [sourceBundle, stagedBundle]);
      else await cp(sourceBundle, stagedBundle, { recursive: true });

      const stagedExecutable = join(stagedBundle, "Contents/MacOS/tot-rune");
      await access(stagedExecutable, fsConstants.X_OK);
      if ((await sha256(stagedExecutable)) !== artifact.executableSha256)
        throw new Error("The installed standalone window executable does not match its build.");
      if (useMacTools) {
        execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", stagedBundle], {
          stdio: "inherit",
        });
      }

      if (existingDest) {
        backup = join(applications, `.tot-rune-backup-${suffix}.app`);
        await rename(destination, backup);
      }
      await rename(stagedBundle, destination);
      if (backup) {
        await rm(backup, { recursive: true, force: true });
        backup = null;
      }
    } catch (error) {
      if (backup && !(await lstatIfPresent(destination))) {
        await rename(backup, destination).catch(() => {});
      }
      throw error;
    } finally {
      await rm(stageRoot, { recursive: true, force: true });
    }

    await writeManagedLauncher(launcher, join(destination, "Contents/MacOS/tot-rune"), suffix);
    return {
      destination,
      bundle: destination,
      launcher,
      bundleId: MAC_BUNDLE_ID,
      version: artifact.version,
      sourceCommit: artifact.sourceCommit,
      signing: artifact.signing,
      notarization: artifact.notarization,
      activation:
        "Window installed only. Nothing was launched or restarted. The Electron app, its launcher, the host's services and data are unchanged.",
    };
  }

  if (platform !== "linux")
    throw new Error(
      "The standalone window installer supports Linux x64 and Apple Silicon macOS (darwin-arm64) only.",
    );
  const metadataPath =
    environment.TOT_RUNE_ARTIFACT ?? join(root, "out/rune-desktop-artifact-linux-x64.json");
  const artifact = runeArtifact(JSON.parse(await readFile(metadataPath, "utf8")), "linux-x64");
  if ((await sha256(artifact.executable)) !== artifact.executableSha256)
    throw new Error("The standalone window executable changed after it was built. Rebuild it.");
  const data = environment.XDG_DATA_HOME ?? join(home, ".local/share");
  const destination = join(data, "tot-rune", `app-${suffix}`);
  const applications = join(data, "applications");
  const entry = join(applications, "tot-rune.desktop");
  const previousEntry = await readIfPresent(entry);
  if (previousEntry !== null && !previousEntry.includes("X-Tot-Managed=true"))
    throw new Error("An unrelated Tot window desktop entry already exists.");
  await mkdir(join(destination, ".."), { recursive: true, mode: 0o755 });
  await cp(artifact.path, destination, { recursive: true });
  const executable = join(destination, "bin/tot-rune");
  await access(executable);
  if ((await sha256(executable)) !== artifact.executableSha256)
    throw new Error("The installed standalone window executable does not match its build.");
  await mkdir(applications, { recursive: true });
  await writeManagedLauncher(launcher, executable, suffix);
  const desktopValue = (value: string) =>
    value
      .replaceAll("\\", "\\\\")
      .replaceAll('"', '\\"')
      .replaceAll("`", "\\`")
      .replaceAll("$", "\\$")
      .replaceAll("%", "%%");
  const stagedEntry = `${entry}.next-${suffix}`;
  await writeFile(
    stagedEntry,
    `[Desktop Entry]\nType=Application\nName=Tot\nComment=Your persistent head developer\nExec="${desktopValue(launcher)}"\nIcon=${join(destination, "share/icon.png")}\nTerminal=false\nCategories=Development;IDE;\nStartupWMClass=tot-rune\nX-Tot-Managed=true\n`,
    { mode: 0o644 },
  );
  await rename(stagedEntry, entry);
  return {
    destination,
    launcher,
    entry,
    version: artifact.version,
    sourceCommit: artifact.sourceCommit,
    activation:
      "Window installed only. Nothing was launched or restarted. The Electron app, its launcher, the host's services and data are unchanged.",
  };
}

function runRuneDevelopment(
  action: "run" | "test",
  args: string[],
  { root = resolve(import.meta.dirname, ".."), environment = process.env } = {},
) {
  const child = spawn(
    "cargo",
    [
      action,
      "--locked",
      "--manifest-path",
      join(root, "apps/rune/Cargo.toml"),
      "--target-dir",
      resolve(
        environment.TOT_RUNE_TARGET_DIR ??
          environment.CARGO_TARGET_DIR ??
          join(root, "apps/rune/target"),
      ),
      ...(action === "run" ? ["--bin", "tot-rune", "--"] : []),
      ...args,
    ],
    { cwd: root, env: environment, stdio: "inherit" },
  );
  child.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "build")
    console.log(JSON.stringify(await buildRune({ target: rest[0] }), null, 2));
  else if (command === "verify")
    console.log(JSON.stringify(await verifyRune({ target: rest[0] }), null, 2));
  else if (command === "install") console.log(JSON.stringify(await installRune(), null, 2));
  else if (command === "run" || command === "test")
    runRuneDevelopment(command, rest[0] === "--" ? rest.slice(1) : rest);
  else
    console.log(`Usage: node scripts/desktop-rune.ts <build [linux-x64|darwin-arm64] | verify [linux-x64|darwin-arm64] | install | run [-- tot-rune options] | test [-- cargo test options]>

vp run desktop            Run the standalone Tot window from source (cargo run).
vp run desktop:build      Build a standalone window artifact for this computer (linux-x64 or darwin-arm64).
vp run desktop:build:mac  Build a standalone window artifact for Apple Silicon Mac (darwin-arm64).
vp run desktop:verify     Verify the packaged standalone window archive, manifest, checksums and provenance.
vp run desktop:install    Install that artifact for this user (tot-rune on Linux; ~/Applications/Tot Rune.app and tot-rune on Mac), without launching it.

The window opens this computer's installed Tot host, or a host it paired with through
tot-rune --pair. It does not install or update the host.`);
}
