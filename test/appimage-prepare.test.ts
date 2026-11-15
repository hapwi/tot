import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { prepareAppImageUpdate } from "../desktop/appimage-prepare.ts";

test("a downloaded AppImage update is unpacked where the restarted runtime looks for it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-prepare-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = join(root, "extracted"),
    update = join(root, "Tot-next.AppImage");
  await (await import("node:fs/promises")).mkdir(runtime);
  await writeFile(
    update,
    `#!/bin/sh\n[ "$1" = "--appimage-extract" ] || exit 9\n[ -z "$APPIMAGE_EXTRACT_AND_RUN" ] || exit 8\nmkdir -p squashfs-root && : > squashfs-root/AppRun\n`,
    { mode: 0o644 },
  );
  const digest = createHash("md5").update(readFileSync(update)).digest("hex");
  const env = { ...process.env, TMPDIR: runtime, APPIMAGE_EXTRACT_AND_RUN: "1" };
  assert.equal(await prepareAppImageUpdate(update, env), true);
  await access(join(runtime, `appimage_extracted_${digest}`, "AppRun"));
  assert.deepEqual(await readdir(runtime), [`appimage_extracted_${digest}`], "no partial folders");
  // Already unpacked: nothing to do. Outside extract-and-run there is nothing to prepare.
  assert.equal(await prepareAppImageUpdate(update, env), true);
  assert.equal(await prepareAppImageUpdate(update, { TMPDIR: runtime }), false);
});

test("a failed unpack leaves nothing behind and reports false", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-prepare-fail-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const update = join(root, "broken.AppImage");
  await writeFile(update, "#!/bin/sh\nexit 3\n");
  const env = { ...process.env, TMPDIR: root, APPIMAGE_EXTRACT_AND_RUN: "1" };
  assert.equal(await prepareAppImageUpdate(update, env), false);
  assert.deepEqual(await readdir(root), ["broken.AppImage"]);
});
