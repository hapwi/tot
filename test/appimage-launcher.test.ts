import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, readFile, rm, readdir, access, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  appImageExtractDirectory,
  appImageLauncher,
  legacyAppImageLauncher,
  perRunAppImageLauncher,
  refreshAppImageLauncherIcon,
  repairAppImageLauncher,
} from "../src/desktop-support/appimage-launcher.ts";
const exec = promisify(execFile);

// A stand-in AppImage: `--appimage-extract` unpacks (and counts it); a normal run prints its env.
const fakeImage = (marker: string, count: string) => `#!/bin/sh
# ${marker}
if [ "$1" = "--appimage-extract" ]; then
  echo x >> ${JSON.stringify(count)}
  mkdir -p squashfs-root && printf '#!/bin/sh\n' > squashfs-root/AppRun
  exit 0
fi
printf '%s\n' "$TMPDIR" "\${NO_CLEANUP-unset}" "\${APPDIR-unset}" "\${APPIMAGE-unset}" "\${ELECTRON_RUN_AS_NODE-unset}" "\${APPIMAGE_EXIT_AFTER_INSTALL-unset}" "$APPIMAGE_EXTRACT_AND_RUN"
`;

test("a host update reuses the verified tree on the first managed launch", { skip: process.platform !== "linux" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-swap-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const image = join(root, "Tot.AppImage");
  const launcher = join(root, "launcher");
  const cache = join(root, "cache");
  const extracted = appImageExtractDirectory(cache);
  const stage = join(root, "staged");
  const staged = join(stage, "Tot.AppImage");
  const count = join(root, "extractions");
  await mkdir(extracted, { recursive: true });
  await mkdir(join(stage, "squashfs-root"), { recursive: true });
  await writeFile(join(stage, "squashfs-root/AppRun"), "verified", { mode: 0o755 });
  await writeFile(image, fakeImage("old", count), { mode: 0o755 });
  await writeFile(staged, fakeImage("new", count), { mode: 0o755 });
  await writeFile(launcher, appImageLauncher(image, cache), { mode: 0o755 });
  const source = await readFile("apps/rune/src/desktop_surfaces/self_update.rs", "utf8");
  const helper = source.split('pub const UPDATE_HELPER_SCRIPT: &str = r#"')[1].split('"#;')[0];
  await exec("/bin/sh", ["-c", helper, "swap", "99999999", image, staged, stage,
    join(root, "backup"), join(root, "result"), "appimage", "2.0.0", launcher], {
    env: { ...process.env, TMPDIR: extracted, APPDIR: join(extracted, "appimage_extracted_old") },
  });
  const digest = (await exec("md5sum", [image])).stdout.split(" ")[0];
  assert.equal(await readFile(join(extracted, `appimage_extracted_${digest}`, "AppRun"), "utf8"), "verified");
  await assert.rejects(access(count), { code: "ENOENT" });
});

test("each AppImage version unpacks once, atomically, and later launches reuse it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-launcher-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const image = join(root, "Tot ' image"),
    cache = join(root, "cache ' dir"),
    launcher = join(root, "launcher"),
    count = join(root, "extractions");
  const extracted = appImageExtractDirectory(cache);
  await writeFile(image, fakeImage("v1", count), { mode: 0o755 });
  await writeFile(launcher, appImageLauncher(image, cache), { mode: 0o755 });
  const env = {
    ...process.env,
    APPDIR: "t3",
    APPIMAGE: "t3",
    ELECTRON_RUN_AS_NODE: "1",
    APPIMAGE_EXIT_AFTER_INSTALL: "1",
  };
  const launch = async () => {
    const { stdout } = await exec(launcher, [], { env });
    return stdout.trim().split("\n");
  };
  // The runtime gets one stable folder and keeps what it finds there.
  assert.deepEqual(await launch(), [extracted, "1", "unset", "unset", "unset", "unset", "1"]);
  await launch();
  assert.equal((await readFile(count, "utf8")).trim().split("\n").length, 1, "unpacked once");
  const digest = (await exec("md5sum", [image])).stdout.split(" ")[0];
  await access(join(extracted, `appimage_extracted_${digest}`, "AppRun"));
  assert.ok(!(await readdir(extracted)).some((name) => name.startsWith("prepare.")));
  // New versions unpack once each; only the two newest stay.
  await utimes(join(extracted, `appimage_extracted_${digest}`), 1, 1);
  for (const version of ["v2", "v3"]) {
    await writeFile(image, fakeImage(version, count), { mode: 0o755 });
    await launch();
    if (version === "v2") {
      const v2Digest = (await exec("md5sum", [image])).stdout.split(" ")[0];
      await utimes(join(extracted, `appimage_extracted_${v2Digest}`), 2, 2);
    }
  }
  await launch();
  const deadline = Date.now() + 2000;
  while (
    (await readdir(extracted)).filter((name) => name.startsWith("appimage_extracted_")).length > 2 &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal((await readFile(count, "utf8")).trim().split("\n").length, 3);
  assert.equal(
    (await readdir(extracted)).filter((name) => name.startsWith("appimage_extracted_")).length,
    2,
  );
  await assert.rejects(access(join(extracted, `appimage_extracted_${digest}`)));
});

test("launcher migration repairs only the exact managed legacy image and leaves no copies", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-launcher-repair-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const launcher = join(root, "launcher"),
    image = join(root, "Tot ' image"),
    cache = join(root, "cache");
  assert.equal(repairAppImageLauncher(launcher, image, cache), false);
  const legacy = legacyAppImageLauncher(image);
  await writeFile(launcher, legacy);
  assert.equal(repairAppImageLauncher(launcher, image + "other", cache), false);
  assert.equal(repairAppImageLauncher(launcher, image, cache), true);
  assert.equal(await readFile(launcher, "utf8"), appImageLauncher(image, cache));
  assert.deepEqual(await readdir(root), ["launcher"]);
  assert.equal(repairAppImageLauncher(launcher, image, cache), false);
  await writeFile(launcher, perRunAppImageLauncher(image, cache));
  assert.equal(repairAppImageLauncher(launcher, image, cache), true);
  assert.equal(await readFile(launcher, "utf8"), appImageLauncher(image, cache));
  await writeFile(launcher, "#!/bin/sh\n# custom launcher\n");
  assert.equal(repairAppImageLauncher(launcher, image, cache), false);
});

test("an updated AppImage refreshes only the icon referenced by its managed desktop entry", async (t) => {
  const data = await mkdtemp(join(tmpdir(), "tot launcher icon "));
  t.after(() => rm(data, { recursive: true, force: true }));
  const install = join(data, "tot-desktop/app-fixture");
  const image = join(install, "Tot.AppImage");
  const resources = join(install, "resources/app");
  const icon = join(resources, "icon.png");
  const source = join(data, "packaged-icon.png");
  const entry = join(data, "applications/tot-desktop.desktop");
  await mkdir(resources, { recursive: true });
  await mkdir(join(data, "applications"));
  await writeFile(icon, "old icon");
  await writeFile(source, "new icon");
  await writeFile(entry, `[Desktop Entry]\nIcon=${icon}\n`);
  assert.equal(refreshAppImageLauncherIcon(image, source, data), false);
  await writeFile(entry, "[Desktop Entry]\nIcon=CustomTot\nX-Tot-Managed=true\n");
  assert.equal(refreshAppImageLauncherIcon(image, source, data), false);
  assert.equal(await readFile(icon, "utf8"), "old icon");

  const managed = `[Desktop Entry]\nIcon=${icon}\nX-Tot-Managed=true\n`;
  await writeFile(entry, managed);
  assert.equal(refreshAppImageLauncherIcon(image, source, data), true);
  assert.equal(await readFile(icon, "utf8"), "new icon");
  assert.equal(await readFile(entry, "utf8"), managed);
  assert.equal(refreshAppImageLauncherIcon(image, source, data), false);
  assert.deepEqual(await readdir(resources), ["icon.png"]);
});
