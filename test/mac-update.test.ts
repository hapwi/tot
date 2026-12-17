import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { gzipSync } from "node:zlib";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAC_UPDATE_SCRIPT,
  consumeMacUpdateResult,
  macAssetNames,
  parseChecksums,
  removeStaleMacUpdates,
  stageMacUpdate,
  verifyArchiveEntries,
  verifyBundleTree,
  verifyManifest,
  type MacRun,
  type MacDelta,
} from "../src/desktop-support/mac-update.ts";

const version = "0.5.0-alpha.6";
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const commit = "a".repeat(40);

async function fixture(
  options: {
    maps?: boolean;
    delta?: (input: MacDelta) => Promise<void>;
    manifest?: Record<string, unknown>;
    checksum?: string;
    zip?: string;
    entries?: string[];
    plist?: Record<string, string>;
    arch?: string;
    unpacked?: number;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "tot-mac-update-"));
  const applications = join(root, "Applications");
  await mkdir(applications);
  const appPath = join(applications, "Tot.app");
  await mkdir(join(appPath, "Contents"), { recursive: true });
  await writeFile(join(appPath, "Contents/Info.plist"), "old");
  const zip = options.zip ?? "zip bytes";
  const names = macAssetNames(version);
  const blockmap = gzipSync(JSON.stringify({ version: "2", files: [] }));
  const manifest = JSON.stringify({
    schemaVersion: 1,
    product: "Tot",
    version,
    platform: "darwin",
    arch: "arm64",
    archive: names.archive,
    bundleId: "com.hapwi.tot",
    channel: "release",
    sourceRepository: "hapwi/tot",
    sourceTag: `v${version}`,
    sourceCommit: commit,
    sha256: sha(zip),
    ...(options.maps
      ? {
          blockmap: `${names.archive}.blockmap`,
          blockmapSha256: sha(blockmap),
          archiveSize: Buffer.byteLength(zip),
          archiveSha512: createHash("sha512").update(zip).digest("base64"),
        }
      : {}),
    ...options.manifest,
  });
  const checksums =
    options.checksum ?? `${sha(zip)}  ${names.archive}\n${sha(manifest)}  ${names.manifest}\n`;
  const assets: Record<string, string | Buffer> = {
    [names.archive]: zip,
    [names.manifest]: manifest,
    [names.checksums]: checksums,
    ...(options.maps ? { [`${names.archive}.blockmap`]: blockmap } : {}),
  };
  const requested: string[] = [];
  const plist = {
    CFBundleIdentifier: "com.hapwi.tot",
    CFBundleShortVersionString: version,
    CFBundleExecutable: "tot",
    LSMinimumSystemVersion: "13.0",
    ...options.plist,
  };
  const commands: string[] = [];
  const run: MacRun = async (command, args) => {
    commands.push(`${command} ${args.join(" ")}`);
    if (command.endsWith("unzip") && args[0] === "-Z1")
      return (options.entries ?? ["Tot.app/", "Tot.app/Contents/MacOS/tot"]).join("\n");
    if (command.endsWith("unzip"))
      return `2 files, ${options.unpacked ?? 100} bytes uncompressed, 50 bytes compressed:  50.0%`;
    if (command.endsWith("plutil")) return `${plist[args[1] as keyof typeof plist]}\n`;
    if (command.endsWith("file")) return `${options.arch ?? "Mach-O 64-bit executable arm64"}\n`;
    if (command.endsWith("sw_vers")) return "15.0\n";
    return "";
  };
  const extract = async (_archive: string, destination: string) => {
    const bundle = join(destination, "Tot.app");
    await mkdir(join(bundle, "Contents/MacOS"), { recursive: true });
    await writeFile(join(bundle, "Contents/Info.plist"), "new");
    await writeFile(join(bundle, "Contents/MacOS/tot"), "binary");
    await chmod(join(bundle, "Contents/MacOS/tot"), 0o755);
  };
  const progress: number[] = [];
  const stage = () =>
    stageMacUpdate({
      version,
      appPath,
      workDirectory: join(root, "work"),
      fetchAsset: async (name) => {
        requested.push(name);
        return name in assets
          ? new Response(assets[name] as unknown as BodyInit, {
              headers: { "content-length": String(Buffer.byteLength(assets[name])) },
            })
          : new Response("no", { status: 404 });
      },
      onProgress: (percent) => progress.push(percent),
      downloadDelta: options.delta,
      run,
      extract,
      arch: "arm64",
    });
  return { root, appPath, applications, stage, requested, commands, progress };
}

test("a verified release is staged beside the app without touching the installed app", async () => {
  const f = await fixture();
  const earlier = join(f.applications, ".Tot-update-earlier");
  await mkdir(join(earlier, "Tot.app"), { recursive: true });
  const staged = await f.stage();
  await assert.rejects(stat(earlier), "an earlier unpacked download is removed");
  assert.equal(staged.app, join(staged.stage, "Tot.app"));
  assert.equal(await readFile(join(f.appPath, "Contents/Info.plist"), "utf8"), "old");
  assert.equal(await readFile(join(staged.app, "Contents/Info.plist"), "utf8"), "new");
  assert.equal(staged.stage.startsWith(f.applications), true);
  assert.deepEqual(f.requested.toSorted(), Object.values(macAssetNames(version)).toSorted());
  assert.equal(f.progress.at(-1) === 100 && f.progress.some((p) => p >= 95), true);
  assert.ok(f.commands.some((c) => c.includes("codesign --verify --deep --strict")));
  assert.equal(
    f.commands.some((c) => /xattr|spctl|--sign|codesign -/.test(c) && !c.includes("--verify")),
    false,
  );
});

for (const [name, options, message] of [
  [
    "a checksum that does not match the archive",
    {
      checksum: `${"0".repeat(64)}  Tot-${version}-darwin-arm64.zip\n${"1".repeat(64)}  Tot-${version}-darwin-arm64.manifest.json\n`,
    },
    /integrity/,
  ],
  ["a manifest for another version", { manifest: { version: "0.5.0-alpha.7" } }, /manifest/],
  ["a manifest for another platform", { manifest: { arch: "x64" } }, /manifest/],
  ["a development-channel manifest", { manifest: { channel: "development" } }, /manifest/],
  ["a manifest without an exact commit", { manifest: { sourceCommit: "main" } }, /commit/],
  [
    "an archive path that escapes the app",
    { entries: ["Tot.app/ok", "Tot.app/../evil"] },
    /unexpected path/,
  ],
  [
    "an archive with files outside Tot.app",
    { entries: ["Tot.app/ok", "other"] },
    /unexpected path/,
  ],
  ["an oversized unpacked archive", { unpacked: 4 * 1024 ** 3 }, /larger/],
  [
    "app metadata for another bundle",
    { plist: { CFBundleIdentifier: "com.example.other" } },
    /metadata/,
  ],
  ["a bundle that needs a newer macOS", { plist: { LSMinimumSystemVersion: "99.0" } }, /macOS 99/],
  ["a non-arm64 executable", { arch: "Mach-O 64-bit executable x86_64" }, /arm64/],
] as const) {
  test(`staging rejects ${name} and leaves no staged files`, async () => {
    const f = await fixture(options as never);
    await assert.rejects(f.stage(), message);
    assert.deepEqual((await readdir(f.applications)).sort(), ["Tot.app"]);
    assert.deepEqual(await readdir(join(f.root, "work")), []);
  });
}

test("staging refuses an unavailable asset and a translocated app", async () => {
  const f = await fixture();
  await assert.rejects(
    stageMacUpdate({
      version,
      appPath: f.appPath,
      workDirectory: join(f.root, "w"),
      arch: "arm64",
      fetchAsset: async () => new Response("no", { status: 404 }),
    }),
    /could not provide/,
  );
  await assert.rejects(
    stageMacUpdate({
      version,
      appPath: "/private/var/folders/x/AppTranslocation/ABC/d/Tot.app",
      workDirectory: join(f.root, "w"),
      arch: "arm64",
      fetchAsset: async () => new Response(""),
    }),
    /temporary or read-only/,
  );
});

test("downloads past the size limit are cut off", async () => {
  const f = await fixture();
  const big = new Response(
    new ReadableStream({ pull: (controller) => controller.enqueue(new Uint8Array(60 * 1024)) }),
  );
  await assert.rejects(
    stageMacUpdate({
      version,
      appPath: f.appPath,
      workDirectory: join(f.root, "w"),
      arch: "arm64",
      fetchAsset: async () => big,
    }),
    /larger than Tot allows/,
  );
});

test("checksums, manifests and entries are validated strictly", () => {
  const names = macAssetNames(version);
  const h = "a".repeat(64);
  assert.throws(() => parseChecksums(`${h}  ${names.archive}\n`, names));
  assert.throws(() =>
    parseChecksums(`${h}  ${names.archive}\n${h}  ${names.manifest}\n${h}  extra\n`, names),
  );
  assert.throws(() => parseChecksums(`${h} ${names.archive}\n${h}  ${names.manifest}\n`, names));
  assert.deepEqual(
    parseChecksums(`${h}  ${names.archive}\n${"b".repeat(64)}  ${names.manifest}\n`, names),
    { archive: h, manifest: "b".repeat(64) },
  );
  assert.throws(() => verifyManifest(null, version, names.archive, h));
  assert.throws(() => verifyArchiveEntries(["Tot.app/a\u0000"]));
  assert.throws(() => verifyArchiveEntries(["/Tot.app/a"]));
  assert.throws(() => verifyArchiveEntries(["Tot.app/a\\b"]));
  verifyArchiveEntries(["Tot.app/", "Tot.app/Contents/Frameworks/X.framework/Versions/A/X"]);
});

test("extracted bundles reject escaping links and special permissions", async () => {
  const root = await mkdtemp(join(tmpdir(), "tot-tree-"));
  const stage = join(root, "stage");
  const app = join(stage, "Tot.app");
  await mkdir(join(app, "Contents/Frameworks/F/Versions/A"), { recursive: true });
  await writeFile(join(app, "Contents/Frameworks/F/Versions/A/F"), "x");
  await symlink("A", join(app, "Contents/Frameworks/F/Versions/Current"));
  await verifyBundleTree(stage, app);
  await symlink("../../../../../outside", join(app, "Contents/escape"));
  await assert.rejects(verifyBundleTree(stage, app), /leaves the app/);
  await rm(join(app, "Contents/escape"));
  await symlink("/etc/passwd", join(app, "Contents/absolute"));
  await assert.rejects(verifyBundleTree(stage, app), /leaves the app/);
  await rm(join(app, "Contents/absolute"));
  await chmod(join(app, "Contents/Frameworks/F/Versions/A/F"), 0o4755);
  await assert.rejects(verifyBundleTree(stage, app), /unexpected file type/);
  await writeFile(join(stage, "extra"), "x");
  await assert.rejects(verifyBundleTree(stage, app), /unexpected files/);
});

async function swap(
  options: {
    waitFor?: () => Promise<void>;
    removeStaged?: boolean;
    blockedMove?: boolean;
    failNewLaunch?: boolean;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "tot-swap-"));
  const app = join(root, "Tot.app");
  const stagedir = join(root, ".Tot-update-abcdef");
  const staged = join(stagedir, "Tot.app");
  await mkdir(app);
  await writeFile(join(app, "id"), "old");
  await mkdir(staged, { recursive: true });
  await writeFile(join(staged, "id"), "new");
  const oldBackup = join(root, "Tot.app.update-backup-1");
  const manual = join(root, "Tot.app.backup-manual");
  await mkdir(oldBackup);
  await mkdir(manual);
  if (options.removeStaged) await rm(staged, { recursive: true });
  const script = join(root, "apply.sh");
  await writeFile(script, MAC_UPDATE_SCRIPT, { mode: 0o700 });
  const launched = join(root, "launched");
  const relaunch = join(root, "relaunch.sh");
  await writeFile(
    relaunch,
    `#!/bin/sh\n${options.failNewLaunch ? `if [ "$(cat "${app}/id")" = new ]; then exit 1; fi\n` : ""}printf '%s' "$(cat "${app}/id")" > "${launched}"\n`,
    {
      mode: 0o700,
    },
  );
  const parent = spawn("sleep", ["0.6"], { stdio: "ignore" });
  const exited = new Promise((done) => parent.once("exit", done));
  const backup = join(root, "Tot.app.update-backup-2");
  const result = join(root, "last-update.txt");
  const started = Date.now();
  const helper = spawn(
    "/bin/sh",
    [script, String(parent.pid), app, staged, stagedir, backup, result, relaunch],
    { stdio: "ignore" },
  );
  const code = await new Promise((done) => helper.once("exit", done));
  await exited;
  return {
    root,
    app,
    backup,
    result,
    launched,
    code,
    elapsed: Date.now() - started,
    oldBackup,
    manual,
    stagedir,
  };
}

test("the helper swaps atomically, relaunches the new app and drops the old copy", async () => {
  const r = await swap();
  assert.equal(r.code, 0);
  assert.ok(r.elapsed >= 500);
  assert.equal(await readFile(join(r.app, "id"), "utf8"), "new");
  await assert.rejects(stat(r.backup));
  assert.equal(await readFile(r.launched, "utf8"), "new");
  assert.equal((await readFile(r.result, "utf8")).trim(), "ok");
  assert.equal(await consumeMacUpdateResult(r.root), null);
  await assert.rejects(stat(r.result));
  await assert.rejects(stat(r.stagedir));
  assert.ok((await stat(r.oldBackup)).isDirectory(), "the helper leaves earlier copies alone");
  assert.ok((await stat(r.manual)).isDirectory());
});

test("startup keeps only the installed app and unrelated folders", async () => {
  const root = await mkdtemp(join(tmpdir(), "tot-stale-"));
  const app = join(root, "Tot.app");
  const stale = [".Tot-update-a1", "Tot.app.update-backup-1", "Tot.app.backup-20261102"];
  const kept = ["Tot.app", "Other.app", "Other.app.backup-1", ".Other-update-1"];
  for (const name of [...stale, ...kept])
    await mkdir(join(root, name, "Contents"), { recursive: true });
  await writeFile(join(root, "Tot.app.backup-note"), "a file, not an app copy");

  await removeStaleMacUpdates(app, { backups: false });
  const left = (await readdir(root)).filter((name) => stale.includes(name));
  assert.deepEqual(left.toSorted(), stale.slice(1).toSorted());

  await removeStaleMacUpdates(app, { backups: true });
  assert.deepEqual((await readdir(root)).toSorted(), [...kept, "Tot.app.backup-note"].toSorted());
});

test("the helper changes nothing and reopens the old app when the staged update is missing", async () => {
  const r = await swap({ removeStaged: true });
  assert.equal(r.code, 1);
  assert.equal(await readFile(join(r.app, "id"), "utf8"), "old");
  assert.equal(await readFile(r.launched, "utf8"), "old");
  assert.match(await readFile(r.result, "utf8"), /^failed /);
  await assert.rejects(stat(r.backup));
});

test("the helper restores and opens the previous app when the new app fails to launch", async () => {
  const r = await swap({ failNewLaunch: true });
  assert.equal(r.code, 1);
  assert.equal(await readFile(join(r.app, "id"), "utf8"), "old");
  assert.equal(await readFile(r.launched, "utf8"), "old");
  assert.match(await readFile(r.result, "utf8"), /^failed .*previous version was restored/);
  assert.ok((await stat(r.oldBackup)).isDirectory());
});

test("the previous version is restored if the update cannot be put in place", async () => {
  const root = await mkdtemp(join(tmpdir(), "tot-rollback-"));
  const app = join(root, "Tot.app");
  const stagedir = join(root, "stage");
  const staged = join(stagedir, "Tot.app");
  await mkdir(app);
  await writeFile(join(app, "id"), "old");
  await mkdir(staged, { recursive: true });
  await writeFile(join(staged, "id"), "new");
  const shim = join(root, "bin");
  await mkdir(shim);
  // Fails only the second move: staged -> app.
  await writeFile(
    join(shim, "mv"),
    `#!/bin/sh\ncase "$1" in ${staged}) exit 1;; esac\nexec /bin/mv "$@"\n`,
    { mode: 0o755 },
  );
  const script = join(root, "apply.sh");
  await writeFile(script, MAC_UPDATE_SCRIPT, { mode: 0o700 });
  const launched = join(root, "launched");
  const relaunch = join(root, "relaunch.sh");
  await writeFile(relaunch, `#!/bin/sh\nprintf '%s' "$(cat "${app}/id")" > "${launched}"\n`, {
    mode: 0o700,
  });
  const helper = spawn(
    "/bin/sh",
    [
      script,
      "999999",
      app,
      staged,
      stagedir,
      join(root, "Tot.app.update-backup-3"),
      join(root, "last-update.txt"),
      relaunch,
    ],
    { stdio: "ignore", env: { ...process.env, PATH: `${shim}:${process.env.PATH}` } },
  );
  await new Promise((done) => helper.once("exit", done));
  assert.equal(await readFile(join(app, "id"), "utf8"), "old");
  assert.equal(await readFile(launched, "utf8"), "old");
  assert.match(await readFile(join(root, "last-update.txt"), "utf8"), /^failed .*restored/);
  assert.equal(
    await consumeMacUpdateResult(root),
    "Tot could not put the update in place. The previous version was restored.",
  );
  assert.equal(await consumeMacUpdateResult(root), null);
});

test("the helper script takes every path as an argument, never interpolated text", () => {
  assert.equal(/\$\{|`/.test(MAC_UPDATE_SCRIPT), false);
});

test("Mac keeps a verified archive for reconstruction and falls back after corrupt cached or reconstructed bytes", async () => {
  let calls = 0;
  let corrupt = false;
  const f = await fixture({
    maps: true,
    delta: async (input) => {
      calls++;
      assert.equal(await readFile(input.oldFile, "utf8"), "zip bytes");
      await writeFile(input.destination, corrupt ? "corrupt" : "zip bytes");
      input.onProgress(100);
    },
  });
  try {
    await f.stage(); // First download has no old ZIP.
    assert.equal(calls, 0);
    await f.stage(); // Reuse the verified cache, without another full archive request.
    assert.equal(calls, 1);
    assert.equal(f.requested.filter((n) => n.endsWith(".zip")).length, 1);
    corrupt = true;
    await f.stage();
    assert.equal(calls, 2);
    assert.equal(f.requested.filter((n) => n.endsWith(".zip")).length, 2);
    await writeFile(join(f.root, "work/download-cache/previous.zip"), "broken cache");
    await f.stage();
    assert.equal(calls, 2);
    assert.equal(f.requested.filter((n) => n.endsWith(".zip")).length, 3);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
