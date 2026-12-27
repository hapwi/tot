import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { browserTeam } from "../apps/cef/package-mac.ts";
import {
  MAC_MINIMUM,
  SHELL,
  collectNestedMachOFiles,
  isMachOFile,
  macInfoPlist,
  packageDesktop,
} from "../scripts/desktop-build.ts";
import {
  APP_RUN_SCRIPT,
  buildLinuxReleaseAppImage,
  linuxDesktopEntry,
} from "../scripts/release-build.ts";
import { assertNoElectronEntries, verifyReleaseAssets } from "../scripts/release-verify.ts";
const REPO_ROOT = resolve(import.meta.dirname, "..");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VERSION = "0.80.0";

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

async function createIsolatedRepo(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tot-native-build-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "apps/rune/assets"), { recursive: true });
  await mkdir(join(root, "scripts"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ version: VERSION }) + "\n");
  await writeFile(join(root, "LICENSE"), "MIT Fixture License\n");
  await writeFile(join(root, "apps/rune/assets/T3-LICENSE.txt"), "T3 Fixture License\n");
  for (const entitlements of ["entitlements.mac.plist", "entitlements.mac.app.plist"])
    await cp(join(REPO_ROOT, "apps/rune/assets", entitlements), join(root, "apps/rune/assets", entitlements));
  await cp(join(REPO_ROOT, "apps/rune/assets/icon.png"), join(root, "apps/rune/assets/icon.png"));
  await cp(
    join(REPO_ROOT, "apps/rune/assets/tot-linux-icon.png"),
    join(root, "apps/rune/assets/tot-linux-icon.png"),
  );
  await cp(join(REPO_ROOT, "scripts/install.sh"), join(root, "scripts/install.sh"));
  return root;
}

function fakeGit(...args: string[]) {
  if (args[0] === "rev-parse") return COMMIT;
  if (args[0] === "branch") return "main";
  if (args[0] === "status") return "";
  return "";
}

async function stubHostStage(
  platform: string,
  arch: string,
  _root: string,
  output: string,
) {
  await mkdir(join(output, "bin"), { recursive: true });
  await writeFile(join(output, "bin/tot-host"), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]));
  await chmod(join(output, "bin/tot-host"), 0o755);
  await writeFile(
    join(output, "tot-host-release.json"),
    JSON.stringify({
      product: "Tot",
      hostProgram: "blood-v1",
      version: VERSION,
      sourceCommit: COMMIT,
      sourceDigest: "d".repeat(64),
      binarySha256: sha256(await readFile(join(output, "bin/tot-host"))),
      platform,
      arch,
    }) + "\n",
  );
}

test("isMachOFile and collectNestedMachOFiles detect Mach-O files and skip symlinks", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tot-macho-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "bin"), { recursive: true });
  const arm64Bin = join(dir, "bin/tot-host");
  const script = join(dir, "bin/helper.sh");
  const link = join(dir, "bin/tot-host-link");
  await writeFile(arm64Bin, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]));
  await writeFile(script, "#!/bin/sh\necho ok\n");
  await symlink(arm64Bin, link);

  assert.equal(await isMachOFile(arm64Bin), true);
  assert.equal(await isMachOFile(script), false);
  assert.deepEqual(await collectNestedMachOFiles(dir), [arm64Bin]);
});

test("assertNoElectronEntries rejects Electron runtime files and accepts native Rune files", () => {
  assert.doesNotThrow(() =>
    assertNoElectronEntries(
      [
        "Tot.app/Contents/Info.plist",
        "Tot.app/Contents/MacOS/tot",
        "Tot.app/Contents/Resources/app/host/bin/tot-host",
        "Tot-linux-x64/tot",
        "Tot-linux-x64/resources/app/icon.png",
      ],
      "native",
    ),
  );
  for (const bad of [
    "Tot.app/Contents/Frameworks/Electron Framework.framework/Electron Framework",
    "Tot.app/Contents/Resources/Electron-LICENSE.txt",
    "Tot.app/Contents/Resources/LICENSES.chromium.html",
    "Tot.app/Contents/Resources/app-update.yml",
    "Tot.app/Contents/Resources/app/main.js",
    "Tot-linux-x64/chrome-sandbox",
    "Tot-linux-x64/libffmpeg.so",
    "Tot-linux-x64/v8_context_snapshot.bin",
    "Tot-linux-x64/resources/app/main.js",
  ]) {
    assert.throws(() => assertNoElectronEntries([bad], "test"), /Electron runtime file/);
  }
});

test("darwin-arm64 native release package includes the supervised Blood host", async (t) => {
  const root = await createIsolatedRepo(t);
  const fakeBinary = join(root, "fake-tot-rune-arm64");
  await writeFile(fakeBinary, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x01, 0x02, 0x03, 0x04]));
  await chmod(fakeBinary, 0o755);

  const order: string[] = [];
  const signedCalls: { bundle: string; identity?: string; hasNotary: boolean }[] = [];
  const env: NodeJS.ProcessEnv = {
    TOT_BUILD_CHANNEL: "release",
    TOT_LOCAL_RELEASE_TAG: `v${VERSION}`,
    TOT_LOCAL_RELEASE_COMMIT: COMMIT,
    TOT_MAC_SIGN_IDENTITY: "Developer ID Application: Example Dev (ABCDE12345)",
    TOT_NOTARY_KEY: "/tmp/notary.p8",
    TOT_NOTARY_KEY_ID: "KEYID123",
    TOT_NOTARY_ISSUER: "issuer-uuid",
  };

  const staged = Promise.withResolvers<void>();
  const metadata = await packageDesktop({
    root,
    target: "darwin-arm64",
    environment: env,
    git: fakeGit,
    buildRuneBinary: async () => {
      await staged.promise;
      return fakeBinary;
    },
    buildMacEngine: async (_root, scratch, _cache, environment) => {
      assert.equal(browserTeam(environment.TOT_MAC_SIGN_IDENTITY), "ABCDE12345");
      const app = join(scratch, "engine.app");
      await mkdir(join(app, "Contents/MacOS"), { recursive: true });
      await cp(fakeBinary, join(app, "Contents/MacOS/opencode-browser-engine"));
      return app;
    },
    stageHost: async (r, out) => {
      staged.resolve();
      await stubHostStage("darwin", "arm64", r, out);
    },
    writeNotices: async (_r, rustTarget, resources) => {
      order.push(`notices:${rustTarget}`);
      await writeFile(join(resources, "Rune-NOTICES.txt"), "fixture notices\n");
    },
    signMacBundle: async ({ bundle, identity, notary, entitlements, hostEntitlements }) => {
      const engine = join(bundle, "Contents/Helpers/Tot Browser Engine.app/Contents/MacOS/opencode-browser-engine");
      assert.deepEqual(await readFile(engine), await readFile(fakeBinary));
      assert.match(await readFile(entitlements, "utf8"), /<key>com.apple.security.device.audio-input<\/key>\s*<true\/>/);
      assert.doesNotMatch(await readFile(hostEntitlements, "utf8"), /com.apple.security.device.audio-input/);
      order.push("sign");
      signedCalls.push({ bundle, identity, hasNotary: Boolean(notary) });
    },
    buildDiskImage: async (bundle, image, identity) => {
      assert.equal(bundle, signedCalls[0].bundle);
      assert.equal(identity, env.TOT_MAC_SIGN_IDENTITY);
      assert.ok(image.endsWith(`Tot-${VERSION}-darwin-arm64.dmg`));
      await writeFile(image, "signed installer");
    },
    buildMacBlockMap: async (archive, blockmap) => {
      const bytes = await readFile(archive);
      await writeFile(blockmap, Buffer.from("fixture-blockmap"));
      return {
        sha512: createHash("sha512").update(bytes).digest("base64"),
        size: bytes.length,
      };
    },
  });

  assert.equal(metadata.shell, SHELL);
  assert.equal("electron" in metadata, false);
  assert.deepEqual(order, ["notices:aarch64-apple-darwin", "sign"]);
  assert.equal(signedCalls.length, 1);
  assert.equal(signedCalls[0].identity, env.TOT_MAC_SIGN_IDENTITY);
  assert.equal(signedCalls[0].hasNotary, true);

  const manifest = JSON.parse(await readFile(metadata.manifestPath, "utf8"));
  assert.equal(manifest.shell, SHELL);
  assert.equal("electron" in manifest, false);
  assert.equal(manifest.bundleId, "com.hapwi.tot");
  assert.equal(manifest.minimumMacOS, MAC_MINIMUM);
  assert.equal(manifest.executable, "tot");
  assert.equal(manifest.executableSha256, sha256(await readFile(fakeBinary)));

  assert.equal(manifest.hostProgram, "blood-v1");
  assert.equal(manifest.serviceMode, "supervised-native");
  assert.equal(manifest.sha256, sha256(await readFile(metadata.archive)));
  const entries = execFileSync("unzip", ["-Z1", metadata.archive], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  assert.ok(entries.every((name) => name.startsWith("Tot.app/")));
  assert.doesNotThrow(() => assertNoElectronEntries(entries, "mac zip"));
  assert.ok(entries.includes("Tot.app/Contents/Helpers/Tot Browser Engine.app/Contents/MacOS/opencode-browser-engine"));

  const unpacked = await mkdtemp(join(tmpdir(), "tot-mac-tree-"));
  t.after(() => rm(unpacked, { recursive: true, force: true }));
  execFileSync("unzip", ["-q", metadata.archive, "-d", unpacked]);
  assert.ok(entries.includes("Tot.app/Contents/Resources/app/host/bin/tot-host"));

  const plist = await readFile(join(unpacked, "Tot.app/Contents/Info.plist"), "utf8");
  assert.equal(plist, macInfoPlist(VERSION, "Tot"));
  assert.match(plist, /<key>NSBluetoothAlwaysUsageDescription<\/key>\s*<string>[^<]+<\/string>/);
  assert.match(plist, /<key>CFBundleIdentifier<\/key>\s*<string>com\.hapwi\.tot<\/string>/);
  assert.match(plist, /<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]+<\/string>/);
  assert.match(
    plist,
    /<key>NSAppTransportSecurity<\/key>\s*<dict>\s*<key>NSAllowsArbitraryLoadsInWebContent<\/key>\s*<true\/>\s*<\/dict>/,
  );
  assert.doesNotMatch(plist, /NSAllowsArbitraryLoads<|NSExceptionDomains|NSAllowsLocalNetworking/);

  const verified = await verifyReleaseAssets({
    root,
    target: "darwin-arm64",
    environment: env,
    hostPlatform: "linux",
    skipSystemChecks: true,
  });
  assert.equal(verified.version, VERSION);
  assert.equal(verified.sourceCommit, COMMIT);
  await writeFile(join(root, "out/install/darwin-arm64", manifest.dmg), "modified");
  await assert.rejects(verifyReleaseAssets({ root, target: "darwin-arm64", environment: env,
    hostPlatform: "linux", skipSystemChecks: true }), /disk image does not match/);
});

test("Linux AppRun checks browser media without launching Tot or reusing the user's registry", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-appimage-media-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const appRun = join(root, "AppRun");
  await writeFile(appRun, APP_RUN_SCRIPT);
  await writeFile(join(root, "tot"), "#!/bin/sh\nprintf 'Tot received %s\\n' \"$1\"\n", { mode: 0o755 });

  const check = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    spawnSync("/bin/sh", [appRun, ...args], {
      encoding: "utf8",
      env: { ...process.env, APPDIR: root, TMPDIR: root, GST_REGISTRY: "do-not-use", ...env },
    });
  assert.equal(check(["--help"]).stdout, "Tot received --help\n");
  assert.equal(check(["--check-browser-media", "--extra"]).status, 2);
  const unavailable = check(["--check-browser-media"], { PATH: root });
  assert.equal(unavailable.status, 2);
  assert.match(unavailable.stderr, /gst-inspect-1\.0 is unavailable/);

  await writeFile(join(root, "gst-inspect-1.0"), `#!/bin/sh
set -eu
[ "$1" = --exists ]
case "$GST_REGISTRY" in "$TMPDIR"/tot-media-check.*/registry.bin) printf 'registry' > "$GST_REGISTRY";; *) exit 19;; esac
[ "$2" != "$TOT_TEST_MISSING_ELEMENT" ]
`, { mode: 0o755 });
  const env = { PATH: `${root}:${process.env.PATH}`, TOT_TEST_MISSING_ELEMENT: "" };
  const present = check(["--check-browser-media"], env);
  assert.equal(present.status, 0);
  assert.match(present.stdout, /Found the reference GStreamer elements/);
  const missing = check(["--check-browser-media"], { ...env, TOT_TEST_MISSING_ELEMENT: "avdec_h264" });
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /Missing GStreamer element: avdec_h264/);
});

test("Linux AppRun scopes packaged media fallback to missing plugin groups", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot AppImage media "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const appRun = join(root, "AppRun");
  const media = join(root, "browser-media");
  const cache = join(root, "cache");
  await mkdir(media);
  await writeFile(appRun, APP_RUN_SCRIPT);
  await writeFile(join(root, "tot"), `#!/bin/sh
printf '%s\n' "${'$'}{GST_PLUGIN_PATH_1_0-unset}" "${'$'}{GST_REGISTRY-unset}" "$1"
`, { mode: 0o755 });
  await writeFile(join(media, "probe"), `#!/bin/sh
set -eu
if [ "${'$'}{1:-}" = --fallback ]; then
  if [ "$TOT_TEST_MISSING" = yes ]; then printf '%s' "$2/decoders"; fi
else
  test "$GST_PLUGIN_PATH_1_0" = "custom:$APPDIR/browser-media/decoders"
  case "$GST_REGISTRY" in "$TMPDIR"/tot-media-check.*/registry.bin) :;; *) exit 19;; esac
  printf '%s\n' "packaged probe"
fi
`, { mode: 0o755 });

  const run = (arg: string, missing: string, override: NodeJS.ProcessEnv = {}) =>
    spawnSync("/bin/sh", [appRun, arg], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        APPDIR: root,
        TMPDIR: root,
        XDG_CACHE_HOME: cache,
        GST_PLUGIN_PATH: "custom",
        TOT_TEST_MISSING: missing,
        ...override,
      },
    });

  assert.equal(run("--help", "no").stdout, "unset\nunset\n--help\n");
  assert.equal(
    run("--help", "yes").stdout,
    `custom:${media}/decoders\n${cache}/tot-desktop/gstreamer-1.0/registry-x86_64.bin\n--help\n`,
  );
  assert.equal(
    run("--help", "yes", { GST_PLUGIN_PATH_1_0: "specific", GST_REGISTRY: "custom-registry" }).stdout,
    `specific:${media}/decoders\ncustom-registry\n--help\n`,
  );
  const probe = run("--check-browser-media", "yes", { GST_REGISTRY: "do-not-use" });
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(probe.stdout, "packaged probe\n");
});

test("linux-x64 native release package + AppImage feed pass verification with zero Electron", async (t) => {
  const root = await createIsolatedRepo(t);
  const fakeBinary = join(root, "fake-tot-rune-linux");
  await writeFile(fakeBinary, "#!/bin/sh\necho 'Usage: tot-rune'\n");
  await chmod(fakeBinary, 0o755);

  const env: NodeJS.ProcessEnv = {
    TOT_BUILD_CHANNEL: "release",
    TOT_LOCAL_RELEASE_TAG: `v${VERSION}`,
    TOT_LOCAL_RELEASE_COMMIT: COMMIT,
  };

  const metadata = await packageDesktop({
    root,
    target: "linux-x64",
    environment: env,
    git: fakeGit,
    buildRuneBinary: async () => fakeBinary,
    stageHost: (r, out) => stubHostStage("linux", "x64", r, out),
    writeNotices: async (_r, rustTarget, resources) => {
      assert.equal(rustTarget, "x86_64-unknown-linux-gnu");
      await writeFile(join(resources, "Rune-NOTICES.txt"), "fixture notices\n");
    },
  });

  assert.equal(APP_RUN_SCRIPT.includes("--no-sandbox"), false);
  assert.equal(APP_RUN_SCRIPT.includes("ELECTRON_RUN_AS_NODE"), false);
  assert.ok(APP_RUN_SCRIPT.includes('exec "$APPDIR/tot" "$@"'));
  const desktopEntry = linuxDesktopEntry(VERSION);
  assert.ok(desktopEntry.includes(`X-AppImage-Version=${VERSION}\n`));
  assert.match(desktopEntry, /^StartupWMClass=tot-desktop$/m);
  assert.match(desktopEntry, /^Icon=tot-desktop$/m);

  // Use a local stub mksquashfs + runtime to keep the unit test completely offline and fast.
  const toolsDir = await mkdtemp(join(tmpdir(), "tot-appimage-tools-"));
  t.after(() => rm(toolsDir, { recursive: true, force: true }));
  const fakeRuntime = join(toolsDir, "runtime-x64");
  const fakeMksquashfs = join(toolsDir, "mksquashfs");
  // Simulate an AppImage built from a different host than the update archive.
  await writeFile(fakeRuntime, `#!/bin/sh
set -eu
test "$1" = --appimage-extract
mkdir -p squashfs-root/resources/app/host/bin
cp /usr/bin/true squashfs-root/resources/app/host/bin/tot-host
exit 0
`);
  await writeFile(
    fakeMksquashfs,
    `#!/bin/sh
set -eu
src=$1
out=$2
# Verify AppRun has no Electron flags and native tot binary is staged.
test -x "$src/AppRun"
test -x "$src/tot"
test -f "$src/resources/app/host/tot-host-release.json"
test -x "$src/resources/app/host/bin/tot-host"
test -x "$src/resources/app/host/bin/node"
test -f "$src/resources/app/host/scripts/host-install.js"
test ! -e "$src/resources/app/host/runtime/tot-chat"
test -f "$src/resources/app/launcher.in"
test -f "$src/tot-desktop.desktop"
test ! -e "$src/browser-media"
test ! -e "$src/tot.desktop"
cmp "$src/tot-desktop.png" "$src/resources/app/icon.png"
cmp "$src/.DirIcon" "$src/tot-desktop.png"
head -c 4096 /dev/zero > "$out"
`,
    { mode: 0o755 },
  );

  const tools = { runtime: fakeRuntime, mksquashfs: fakeMksquashfs };
  await assert.rejects(
    buildLinuxReleaseAppImage({ root, tools, mediaDir: join(root, "missing-media") }),
    /Incomplete Linux browser media payload: probe/,
  );
  const built = await buildLinuxReleaseAppImage({ root, tools });
  assert.equal(built.version, VERSION);

  const feed = await readFile(join(root, "out/install/linux-x64/latest-linux.yml"), "utf8");
  assert.ok(feed.includes(`version: ${VERSION}\n`));
  assert.ok(feed.includes(`  - url: Tot-${VERSION}-linux-x64.AppImage\n`));
  assert.ok(feed.includes(`path: Tot-${VERSION}-linux-x64.AppImage\n`));
  assert.match(feed, /blockMapSize: \d+/);

  const verified = await verifyReleaseAssets({
    root,
    target: "linux-x64",
    environment: env,
    hostPlatform: "linux",
    skipSystemChecks: true,
  });
  assert.equal(verified.version, VERSION);
  assert.equal(verified.sourceCommit, COMMIT);

  await assert.rejects(
    verifyReleaseAssets({ root, target: "linux-x64", environment: env, hostPlatform: "linux" }),
    /AppImage and archive contain different Blood hosts/,
  );

  // A corrupt non-executable entry must fail even if the outer manifest digest agrees.
  const marker = Buffer.from("fixture notices\n");
  const entry = "Tot-linux-x64/Rune-NOTICES.txt";
  execFileSync("zip", ["-q", "-d", metadata.archive, entry]);
  execFileSync("zip", ["-q", "-0", metadata.archive, entry], { cwd: join(metadata.path, "..") });
  const bytes = await readFile(metadata.archive);
  const offset = bytes.indexOf(marker);
  assert.ok(offset >= 0);
  bytes[offset] ^= 1;
  await writeFile(metadata.archive, bytes);
  const manifest = JSON.parse(await readFile(metadata.manifestPath, "utf8"));
  await writeFile(metadata.manifestPath, JSON.stringify({ ...manifest, sha256: sha256(bytes) }));
  await assert.rejects(
    verifyReleaseAssets({ root, target: "linux-x64", environment: env, skipSystemChecks: true }),
    /bad CRC/,
  );
});
