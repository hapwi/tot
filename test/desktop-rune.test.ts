import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  MAC_BUNDLE_ID,
  MAC_MINIMUM,
  SHELL,
  infoPlist,
  installRune,
  macSigning,
  readPlistString,
  resolveBuildIdentity,
  runeArtifact,
  runeReleaseAssetNames,
  selectTarget,
  verifyRune,
} from "../scripts/desktop-rune.ts";

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

test("selectTarget enforces native host platform and architecture", () => {
  assert.equal(selectTarget(undefined, "linux", "x64"), "linux-x64");
  assert.equal(selectTarget(undefined, "darwin", "arm64"), "darwin-arm64");
  assert.equal(selectTarget("darwin-arm64", "darwin", "arm64"), "darwin-arm64");
  assert.throws(() => selectTarget("darwin-arm64", "linux", "x64"), /on a darwin computer/);
  assert.throws(() => selectTarget("darwin-arm64", "darwin", "x64"), /Intel Mac and universal/);
  assert.throws(() => selectTarget("darwin-x64", "darwin", "x64"), /Usage:/);
});

test("macSigning validates Developer ID identity and refuses partial notarization config", () => {
  assert.deepEqual(macSigning({}), { identity: undefined, notary: undefined });
  assert.throws(
    () => macSigning({ TOT_MAC_SIGN_IDENTITY: "Apple Development: Test (ABCDE12345)" }),
    /Developer ID Application/,
  );
  const validId = "Developer ID Application: Example Dev (ABCDE12345)";
  assert.deepEqual(macSigning({ TOT_MAC_SIGN_IDENTITY: validId }), {
    identity: validId,
    notary: undefined,
  });
  assert.throws(
    () => macSigning({ TOT_MAC_SIGN_IDENTITY: validId, TOT_NOTARY_KEY: "/tmp/key.p8" }),
    /notarization requires/,
  );
  assert.throws(
    () =>
      macSigning({
        TOT_NOTARY_KEY: "/tmp/key.p8",
        TOT_NOTARY_KEY_ID: "KEYID123",
        TOT_NOTARY_ISSUER: "issuer-uuid",
      }),
    /notarization requires/,
  );
  assert.deepEqual(
    macSigning({
      TOT_MAC_SIGN_IDENTITY: validId,
      TOT_NOTARY_KEY: "/tmp/key.p8",
      TOT_NOTARY_KEY_ID: "KEYID123",
      TOT_NOTARY_ISSUER: "issuer-uuid",
    }),
    {
      identity: validId,
      notary: { key: "/tmp/key.p8", keyId: "KEYID123", issuer: "issuer-uuid" },
    },
  );
});

test("infoPlist writes expected Mac app metadata and escapes XML", () => {
  const xml = infoPlist("0.80.0", "Tot Development 0123456789ab & <test>");
  assert.equal(readPlistString(xml, "CFBundleIdentifier"), MAC_BUNDLE_ID);
  assert.equal(readPlistString(xml, "CFBundleExecutable"), "tot-rune");
  assert.equal(readPlistString(xml, "CFBundleShortVersionString"), "0.80.0");
  assert.equal(readPlistString(xml, "CFBundleVersion"), "0.80.0");
  assert.equal(readPlistString(xml, "CFBundleDisplayName"), "Tot Development 0123456789ab & <test>");
  assert.equal(readPlistString(xml, "LSMinimumSystemVersion"), MAC_MINIMUM);
  assert.equal(readPlistString(xml, "NSPrincipalClass"), "NSApplication");
  assert.equal(readPlistString(xml, "NSMicrophoneUsageDescription"), "Dictate a message or talk with Tot in Live Voice.");
  assert.match(xml, /<key>NSHighResolutionCapable<\/key>\s*<true\/>/);
  assert.match(xml, /<key>NSSupportsAutomaticGraphicsSwitching<\/key>\s*<true\/>/);
});

test("resolveBuildIdentity enforces local, development, validation and release provenance", () => {
  const cleanGit = (...args: string[]) => {
    if (args[0] === "rev-parse") return COMMIT;
    if (args[0] === "status") return "";
    if (args[0] === "branch") return "main";
    return "";
  };
  const dirtyGit = (...args: string[]) => (args[0] === "status" ? " M README.md" : cleanGit(...args));

  assert.deepEqual(
    resolveBuildIdentity({ root: "/tmp", target: "darwin-arm64", version: "0.80.0", environment: {}, git: dirtyGit }),
    { channel: "local", sourceCommit: COMMIT, sourceDirty: true },
  );

  assert.deepEqual(
    resolveBuildIdentity({
      root: "/tmp",
      target: "darwin-arm64",
      version: "0.80.0",
      environment: {
        TOT_BUILD_CHANNEL: "release",
        TOT_LOCAL_RELEASE_TAG: "v0.80.0",
        TOT_LOCAL_RELEASE_COMMIT: COMMIT,
      },
      git: cleanGit,
    }),
    {
      channel: "release",
      sourceRepository: "hapwi/tot",
      sourceTag: "v0.80.0",
      sourceCommit: COMMIT,
      sourceDirty: false,
    },
  );
  assert.throws(
    () =>
      resolveBuildIdentity({
        root: "/tmp",
        target: "darwin-arm64",
        version: "0.80.0",
        environment: {
          TOT_BUILD_CHANNEL: "release",
          TOT_LOCAL_RELEASE_TAG: "v0.80.0",
          TOT_LOCAL_RELEASE_COMMIT: COMMIT,
        },
        git: dirtyGit,
      }),
    /clean authorized source/,
  );

  assert.deepEqual(
    resolveBuildIdentity({
      root: "/tmp",
      target: "darwin-arm64",
      version: "0.80.0",
      environment: {
        TOT_BUILD_CHANNEL: "development",
        GITHUB_REPOSITORY: "hapwi/tot",
        GITHUB_SHA: COMMIT,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "1",
      },
      git: cleanGit,
    }),
    {
      channel: "development",
      sourceRepository: "hapwi/tot",
      sourceBranch: "main",
      sourceCommit: COMMIT,
      sourceDirty: false,
      workflowRunId: "42",
      workflowRunAttempt: "1",
    },
  );

  assert.deepEqual(
    resolveBuildIdentity({
      root: "/tmp",
      target: "linux-x64",
      version: "0.80.0",
      environment: {
        TOT_BUILD_CHANNEL: "validation",
        GITHUB_REPOSITORY: "hapwi/tot",
        GITHUB_SHA: COMMIT,
      },
      git: cleanGit,
    }),
    {
      channel: "validation",
      sourceRepository: "hapwi/tot",
      sourceCommit: COMMIT,
      sourceDirty: false,
    },
  );
  assert.throws(
    () =>
      resolveBuildIdentity({
        root: "/tmp",
        target: "darwin-arm64",
        version: "0.80.0",
        environment: { TOT_BUILD_CHANNEL: "beta" },
        git: cleanGit,
      }),
    /Unsupported TOT_BUILD_CHANNEL/,
  );
});

test("runeArtifact refuses Electron artifacts and wrong targets", () => {
  assert.throws(
    () => runeArtifact({ electron: "44.4.5", platform: "darwin", arch: "arm64" }),
    /Electron desktop artifacts/,
  );
  assert.throws(
    () =>
      runeArtifact(
        {
          shell: SHELL,
          product: "Tot",
          version: "0.80.0",
          platform: "darwin",
          arch: "arm64",
          channel: "local",
          sourceCommit: COMMIT,
          sourceDirty: false,
          bundleId: "com.hapwi.tot",
          signing: "Ad-hoc signature",
          notarization: "Not performed",
          path: "/tmp/out",
          bundle: "/tmp/out/Tot.app",
          executable: "/tmp/out/Tot.app/Contents/MacOS/tot-rune",
          executableSha256: "a".repeat(64),
          archive: "/tmp/out.zip",
          manifestPath: "/tmp/out.manifest.json",
          checksumPath: "/tmp/out.sha256",
          sha256: "b".repeat(64),
        },
        "darwin-arm64",
      ),
    /unexpected bundle identity/,
  );
  assert.deepEqual(runeReleaseAssetNames("0.80.0", "darwin-arm64"), [
    "Tot-Rune-0.80.0-darwin-arm64.zip",
    "Tot-Rune-0.80.0-darwin-arm64.manifest.json",
    "Tot-Rune-0.80.0-darwin-arm64.sha256",
  ]);
});

async function makeMacFixture(
  t: test.TestContext,
  {
    channel = "local",
    signing = "Ad-hoc signature",
    notarization = "Not performed",
  }: { channel?: "local" | "release" | "validation"; signing?: string; notarization?: string } = {},
) {
  const base = await mkdtemp(join(tmpdir(), "tot-rune-mac-test-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const version = "0.80.0";
  const label =
    channel === "local"
      ? `Tot-Rune-${version}+${COMMIT.slice(0, 12)}-darwin-arm64`
      : `Tot-Rune-${version}-darwin-arm64`;
  const outDir = join(base, "out/rune-desktop/darwin-arm64", label);
  const bundle = join(outDir, "Tot.app");
  const macos = join(bundle, "Contents/MacOS");
  const resources = join(bundle, "Contents/Resources");
  const artifacts = join(base, "out/install-rune/darwin-arm64");
  await mkdir(macos, { recursive: true });
  await mkdir(resources, { recursive: true });
  await mkdir(artifacts, { recursive: true });

  const binPath = join(macos, "tot-rune");
  const binBytes = "#!/bin/sh\necho tot-rune-fixture\n";
  await writeFile(binPath, binBytes, { mode: 0o755 });
  await chmod(binPath, 0o755);
  const executableSha256 = sha256(binBytes);

  await writeFile(join(bundle, "Contents/Info.plist"), infoPlist(version, "Tot"));
  await writeFile(join(bundle, "Contents/PkgInfo"), "APPL????");
  await writeFile(join(resources, "Tot.icns"), "icns-fixture");
  await writeFile(join(resources, "Tot-LICENSE.txt"), "MIT");

  const identity = {
    shell: SHELL,
    product: "Tot" as const,
    version,
    platform: "darwin",
    arch: "arm64",
    channel,
    ...(channel === "release"
      ? { sourceRepository: "hapwi/tot", sourceTag: `v${version}` }
      : channel === "validation"
        ? { sourceRepository: "hapwi/tot" }
        : {}),
    sourceCommit: COMMIT,
    sourceDirty: false,
    executableSha256,
    bundleId: MAC_BUNDLE_ID,
    displayName: "Tot",
    signing,
    notarization,
  };
  await writeFile(join(resources, "tot-rune-build.json"), JSON.stringify(identity, null, 2) + "\n");

  const archiveName = `${label}.zip`;
  const archive = join(artifacts, archiveName);
  execFileSync("zip", ["-q", "-r", archive, "Tot.app"], { cwd: outDir });
  const archiveSha = sha256(await readFile(archive));

  const manifest = {
    schemaVersion: 1,
    ...identity,
    archive: archiveName,
    sha256: archiveSha,
    minimumMacOS: MAC_MINIMUM,
    execution: "Not validated on target platform by packaging",
    hostLifecycle: "Uses the installed Tot host",
  };
  const manifestPath = join(artifacts, `${label}.manifest.json`);
  const manifestText = JSON.stringify(manifest, null, 2) + "\n";
  await writeFile(manifestPath, manifestText);
  const checksumPath = join(artifacts, `${label}.sha256`);
  await writeFile(
    checksumPath,
    `${archiveSha}  ${archiveName}\n${sha256(manifestText)}  ${basename(manifestPath)}\n`,
  );

  const metadataPath = join(base, "out/rune-desktop-artifact-darwin-arm64.json");
  await writeFile(
    metadataPath,
    JSON.stringify(
      {
        ...identity,
        path: outDir,
        bundle,
        executable: binPath,
        archive,
        manifestPath,
        checksumPath,
        sha256: archiveSha,
      },
      null,
      2,
    ) + "\n",
  );
  return { base, outDir, bundle, binPath, archive, manifestPath, checksumPath, metadataPath };
}

test("darwin-arm64 installRune installs Tot Rune.app and launcher without disturbing Electron Tot.app", async (t) => {
  const f = await makeMacFixture(t);
  const home = join(f.base, "home");
  const applications = join(home, "Applications");
  await mkdir(join(applications, "Tot.app/Contents"), { recursive: true });
  await writeFile(
    join(applications, "Tot.app/Contents/Info.plist"),
    "<key>CFBundleIdentifier</key><string>com.hapwi.tot</string>",
  );

  const installed = await installRune({
    root: f.base,
    home,
    environment: { TOT_RUNE_ARTIFACT: f.metadataPath },
    platform: "darwin",
    arch: "arm64",
    skipSystemChecks: true,
  });
  assert.equal(installed.bundle, join(applications, "Tot Rune.app"));
  assert.equal(installed.launcher, join(home, ".local/bin/tot-rune"));
  assert.equal(installed.bundleId, MAC_BUNDLE_ID);
  assert.ok(existsSync(join(applications, "Tot Rune.app/Contents/MacOS/tot-rune")));
  // Electron Tot.app is untouched.
  assert.match(
    await readFile(join(applications, "Tot.app/Contents/Info.plist"), "utf8"),
    /com\.hapwi\.tot/,
  );

  // Repeated install replaces matching Tot Rune.app cleanly.
  const again = await installRune({
    root: f.base,
    home,
    environment: { TOT_RUNE_ARTIFACT: f.metadataPath },
    platform: "darwin",
    arch: "arm64",
    skipSystemChecks: true,
  });
  assert.equal(again.destination, join(applications, "Tot Rune.app"));

  // Unrelated Tot Rune.app is preserved and blocks install.
  await writeFile(
    join(applications, "Tot Rune.app/Contents/Info.plist"),
    "<key>CFBundleIdentifier</key><string>com.example.unrelated</string>",
  );
  await assert.rejects(
    installRune({
      root: f.base,
      home,
      environment: { TOT_RUNE_ARTIFACT: f.metadataPath },
      platform: "darwin",
      arch: "arm64",
      skipSystemChecks: true,
    }),
    /unrelated Tot Rune\.app/,
  );
  assert.match(
    await readFile(join(applications, "Tot Rune.app/Contents/Info.plist"), "utf8"),
    /com\.example\.unrelated/,
  );

  // Symlink at destination is refused.
  await rm(join(applications, "Tot Rune.app"), { recursive: true, force: true });
  await symlink(join(applications, "Tot.app"), join(applications, "Tot Rune.app"));
  await assert.rejects(
    installRune({
      root: f.base,
      home,
      environment: { TOT_RUNE_ARTIFACT: f.metadataPath },
      platform: "darwin",
      arch: "arm64",
      skipSystemChecks: true,
    }),
    /unrelated Tot Rune\.app/,
  );
});

test("verifyRune validates Mac archive, checksums, Info.plist and sealed provenance, and rejects tampering", async (t) => {
  const f = await makeMacFixture(t);
  const result = await verifyRune({
    root: f.base,
    target: "darwin-arm64",
    artifactPath: f.metadataPath,
    platform: "linux",
    skipSystemChecks: true,
  });
  assert.equal(result.verified, true);
  assert.equal(result.target, "darwin-arm64");
  assert.equal(result.sourceCommit, COMMIT);

  // Release channel with ad-hoc signature must be rejected.
  const unsignedRelease = await makeMacFixture(t, {
    channel: "release",
    signing: "Ad-hoc signature",
    notarization: "Not performed",
  });
  await assert.rejects(
    verifyRune({
      root: unsignedRelease.base,
      target: "darwin-arm64",
      artifactPath: unsignedRelease.metadataPath,
      platform: "linux",
      skipSystemChecks: true,
    }),
    /Developer ID signing and notarization/,
  );

  // Tampering the archive fails checksum verification.
  await writeFile(f.archive, Buffer.concat([await readFile(f.archive), Buffer.from("x")]));
  await assert.rejects(
    verifyRune({
      root: f.base,
      target: "darwin-arm64",
      artifactPath: f.metadataPath,
      platform: "linux",
      skipSystemChecks: true,
    }),
    /Archive checksum verification failed/,
  );
});
