import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  appImageLauncher,
  legacyAppImageLauncher,
  repairAppImageLauncher,
} from "../src/shared/appimage-launcher.ts";
const exec = promisify(execFile);

test("AppImage launches isolate extraction and preserve an inherited updater child", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-launcher-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const image = join(root, "Tot ' image"),
    cache = join(root, "cache ' dir"),
    launcher = join(root, "launcher");
  await writeFile(
    image,
    `#!/bin/sh
printf '%s\\n' "$TMPDIR" "\${APPDIR-unset}" "\${APPIMAGE-unset}" "\${ELECTRON_RUN_AS_NODE-unset}" "\${APPIMAGE_EXIT_AFTER_INSTALL-unset}" "$APPIMAGE_EXTRACT_AND_RUN"
mkdir "$TMPDIR/updater-child"
`,
    { mode: 0o755 },
  );
  await writeFile(launcher, appImageLauncher(image, cache), { mode: 0o755 });
  const env = {
    ...process.env,
    APPDIR: "t3",
    APPIMAGE: "t3",
    ELECTRON_RUN_AS_NODE: "1",
    APPIMAGE_EXIT_AFTER_INSTALL: "1",
  };
  const results = await Promise.all([exec(launcher, [], { env }), exec(launcher, [], { env })]);
  const directories = results.map(({ stdout }) => {
    const [directory, ...flags] = stdout.trim().split("\n");
    assert.deepEqual(flags, ["unset", "unset", "unset", "unset", "1"]);
    return directory;
  });
  assert.notEqual(directories[0], directories[1]);
  for (const directory of directories) await access(join(directory, "updater-child"));
  await writeFile(image, '#!/bin/sh\nprintf "%s\\n" "$TMPDIR"\n', { mode: 0o755 });
  const { stdout } = await exec(launcher);
  await assert.rejects(access(stdout.trim()), { code: "ENOENT" });
});

test("launcher migration repairs only the exact managed legacy image and preserves a backup", async (t) => {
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
  const backup = (await readdir(root)).find((name) => name.startsWith("launcher.backup-"))!;
  assert.equal(await readFile(join(root, backup), "utf8"), legacy);
  assert.equal(repairAppImageLauncher(launcher, image, cache), false);
  await writeFile(launcher, "#!/bin/sh\n# custom launcher\n");
  assert.equal(repairAppImageLauncher(launcher, image, cache), false);
});
