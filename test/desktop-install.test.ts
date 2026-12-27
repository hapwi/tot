import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { installDesktop } from "../scripts/desktop-install.ts";

const exec = promisify(execFile);
async function fixture(t: test.TestContext) {
  const base = await mkdtemp(join(tmpdir(), "tot-desktop-install-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, `checkout space % $ ' "`),
    home = join(base, "home space");
  const environment: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    XDG_CONFIG_HOME: join(home, "config space"),
    XDG_DATA_HOME: join(home, "data space"),
  };
  const data = join(home, "existing Tot data");
  const artifact = join(base, "packaged app space");
  await mkdir(join(root, "out"), { recursive: true });
  await mkdir(data, { recursive: true });
  await mkdir(artifact, { recursive: true });
  await writeFile(join(data, "work-reference.txt"), "existing-work-13614567");
  await writeFile(
    join(root, ".env.local"),
    `TOT_DATA_DIR=${JSON.stringify(data)}\nTOT_PUBLIC_ORIGIN=https://private.example.invalid\nTOT_T3_PUBLIC_ENDPOINT=https://t3.example.invalid\nDO_NOT_COPY=fixture-only-sentinel\n`,
    { mode: 0o600 },
  );
  await writeFile(
    join(artifact, "tot"),
    '#!/bin/sh\nprintf \'%s\\n\' "$TOT_DESKTOP_SERVICE" "${ELECTRON_RUN_AS_NODE-unset}" "$1"\n',
    { mode: 0o700 },
  );
  await writeFile(
    join(root, "out/desktop-artifact.json"),
    JSON.stringify({ path: artifact, service: "http://127.0.0.1:4317" }),
  );
  const unitPath = join(home, "config space/systemd/user/tot-local.service");
  return { options: { root, home, environment, platform: "linux" as const }, base, artifact, data, home, root, unitPath };
}

test("unpacked installs require the Blood host and never configure, launch or overwrite a service", async (t) => {
  const f = await fixture(t);
  const host = join(f.artifact, "resources/app/host");
  await mkdir(join(host, "bin"), { recursive: true });
  await writeFile(join(host, "bin/node"), "fixture", {mode:0o700});
  await assert.rejects(installDesktop(f.options), /tot-host/);
  assert.equal(existsSync(join(f.home, ".local/bin/tot-desktop")), false);
  await writeFile(join(host, "bin/tot-host"), "#!/bin/sh\nexit 1", {mode:0o700});
  await writeFile(join(host, "tot-host-release.json"), "{}");
  await mkdir(dirname(f.unitPath), {recursive:true});
  await writeFile(f.unitPath, "custom");
  await assert.rejects(installDesktop(f.options), /Unexpected host runtime/);
  await rm(join(host, "bin/node"));
  await assert.rejects(installDesktop(f.options), /requires a Blood host/);
  assert.equal(existsSync(join(f.home, ".local/bin/tot-desktop")), false);
  await writeFile(join(host, "tot-host-release.json"), JSON.stringify({ product: "Tot", hostProgram: "blood-v1" }));
  const first = await installDesktop(f.options);
  const again = await installDesktop(f.options);
  assert.equal(first.launcher, again.launcher);
  const {stdout} = await exec(again.launcher, ["an argument"], {
    env: { PATH: process.env.PATH, ELECTRON_RUN_AS_NODE:"1", TOT_DESKTOP_SERVICE:"http://localhost:1234" },
  });
  assert.equal(stdout, "http://localhost:1234\nunset\nan argument\n");
  assert.equal(await readFile(f.unitPath, "utf8"), "custom");
  assert.equal(await readFile(join(f.data, "work-reference.txt"), "utf8"), "existing-work-13614567");
  await writeFile(again.launcher, "my launcher");
  await assert.rejects(installDesktop(f.options), /unrelated/);
  assert.equal(await readFile(again.launcher, "utf8"), "my launcher");
});

test("an AppImage client install preserves existing service and state until the user chooses a host role", async (t) => {
  const f = await fixture(t);
  const image = join(f.base, "Tot.AppImage");
  await writeFile(image, "fixture AppImage");
  const host = join(f.artifact, "resources/app/host");
  await mkdir(join(host, "bin"), { recursive: true });
  await writeFile(join(host, "bin/tot-host"), "fixture", { mode: 0o700 });
  await writeFile(join(host, "tot-host-release.json"), JSON.stringify({ product: "Tot", hostProgram: "blood-v1" }));
  await writeFile(join(f.artifact, "resources/app/icon.png"), "icon");
  await writeFile(
    join(f.root, "out/desktop-artifact.json"),
    JSON.stringify({ path: f.artifact, appImage: image, platform: "linux", arch: "x64" }),
  );
  const installed = await installDesktop(f.options);
  assert.equal(existsSync(f.unitPath), false);
  const launcher = await readFile(installed.launcher, "utf8");
  assert.equal(installed.entry, join(f.home, "data space/applications/tot-desktop.desktop"));
  const entry = await readFile(installed.entry, "utf8");
  const icon = join(installed.destination, "resources/app/icon.png");
  assert.ok(entry.includes(`Exec="${installed.launcher}"\n`));
  assert.ok(entry.includes(`Icon=${icon}\n`));
  assert.match(entry, /^StartupWMClass=tot-desktop$/m);
  assert.equal(await readFile(icon, "utf8"), "icon");
  assert.match(launcher, /APPIMAGE_EXTRACT_AND_RUN=1/);
  assert.equal(launcher.includes("TOT_DESKTOP_SERVICE="), false);
  assert.equal(
    await readFile(join(installed.destination, "Tot.AppImage"), "utf8"),
    "fixture AppImage",
  );
  assert.equal(
    await readFile(join(f.data, "work-reference.txt"), "utf8"),
    "existing-work-13614567",
  );
});
