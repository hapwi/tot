import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runtimeSource, stageDesktopSource } from "../scripts/source-build.ts";

test("packaged host recovery executes the bundled TypeScript service after desktop staging", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-packaged-host-start-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "desktop"),
    output = join(directory, "output");
  const bundle = join(output, "host with spaces");
  await mkdir(source);
  await mkdir(join(bundle, "src"), { recursive: true });
  await writeFile(join(source, "package.json"), '{"type":"module","main":"host-startup.js"}');
  for (const name of ["host-startup.ts", "guards.ts", "release-version.ts", "browser-address.ts"])
    await writeFile(
      join(source, name),
      await readFile(new URL(`../desktop/${name}`, import.meta.url), "utf8"),
    );
  await writeFile(
    join(bundle, "src/host-service.ts"),
    "export async function serviceStart(unit: string) { console.log(unit); }",
  );
  await stageDesktopSource(source, output);
  const { startHostService } = await import(pathToFileURL(join(output, "host-startup.js")).href);
  let stdout = "";
  await startHostService(
    bundle,
    async (_file: string, args: string[], options: { cwd: string }) => {
      const result = await promisify(execFile)(process.execPath, args, options);
      stdout = result.stdout;
    },
  );
  assert.equal(stdout.trim(), "tot-local.service");
});

test("classic browser scripts retain JavaScript syntax and globals after type erasure", () => {
  const source = runtimeSource('const label: string = "Tot"; globalThis.title = label;');
  const context: { title?: string } = {};
  runInNewContext(source, context);
  assert.equal(context.title, "Tot");
  assert.doesNotMatch(source, /export\s*\{/);
});

test("offline connection screens carry their artwork without a host or built client", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-offline-screen-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "desktop"),
    output = join(directory, "staged");
  await mkdir(source);
  await mkdir(join(directory, "public/assets"), { recursive: true });
  await writeFile(join(source, "package.json"), '{"type":"module"}');
  await writeFile(join(source, "main.ts"), "export const offline = true;");
  await writeFile(join(source, "service-screen.html"), '<img src="service-tot.png">');
  await writeFile(join(directory, "public/assets/tot-marble.png"), "existing Tot artwork");
  const notice = "browser-filter-lists.NOTICE.txt";
  const noticeBytes = await readFile(new URL(`../desktop/${notice}`, import.meta.url));
  await writeFile(join(source, notice), noticeBytes);
  await stageDesktopSource(source, output);
  assert.equal(await readFile(join(output, "service-tot.png"), "utf8"), "existing Tot artwork");
  assert.deepEqual(await readFile(join(output, notice)), noticeBytes);
});

test("desktop staging preserves module and sandboxed CommonJS preload filenames", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-source-build-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "source");
  const output = join(directory, "output");
  await mkdir(source);
  await writeFile(
    join(source, "main.ts"),
    'import type { View } from "./types.ts";\nimport { capture } from "./capture.ts";\nvoid capture;\nexport { workbenchActionShortcut } from "./workbench-shortcuts.ts";',
  );
  await writeFile(join(source, "capture.ts"), 'export const capture = (): string => "painted";');
  await writeFile(
    join(source, "workbench-shortcuts.ts"),
    await readFile(new URL("../desktop/workbench-shortcuts.ts", import.meta.url), "utf8"),
  );
  await writeFile(
    join(source, "preload.cts"),
    'const name: string = "Tot"; module.exports = name;',
  );
  await writeFile(join(source, "package.json"), '{"type":"module","main":"main.js"}');
  await stageDesktopSource(source, output);
  const { workbenchActionShortcut } = await import(pathToFileURL(join(output, "main.js")).href);
  assert.equal(
    workbenchActionShortcut({ key: "S", primary: true, shift: true, alt: false }),
    "attach-browser-screenshot",
  );
  const main = await readFile(join(output, "main.js"), "utf8");
  assert.match(main, /from "\.\/capture\.js"/);
  assert.doesNotMatch(main, /types\.ts/);
  assert.match(await readFile(join(output, "preload.cjs"), "utf8"), /module.exports = name/);
  assert.equal(JSON.parse(await readFile(join(output, "package.json"), "utf8")).main, "main.js");
});

test("desktop staging refuses missing runtime imports before producing a package", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-missing-import-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "source"),
    output = join(directory, "output");
  await mkdir(source);
  await writeFile(join(source, "package.json"), '{"type":"module"}');
  await writeFile(
    join(source, "main.ts"),
    'import { helper } from "../src/shared/missing.ts"; void helper;',
  );
  await assert.rejects(stageDesktopSource(source, output), /imports missing/);
});

test("desktop packages include the updater download helper without the source checkout", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-updater-package-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "desktop"),
    output = join(directory, "output");
  await mkdir(source);
  await mkdir(join(directory, "src"));
  await writeFile(join(source, "package.json"), '{"type":"module","main":"mac-update.js"}');
  await writeFile(
    join(source, "mac-update.ts"),
    'export { writeHashedBody } from "../src/update-download.ts";',
  );
  await writeFile(
    join(directory, "src/update-download.ts"),
    await readFile(new URL("../src/update-download.ts", import.meta.url), "utf8"),
  );
  await stageDesktopSource(source, output);
  const { writeHashedBody } = await import(pathToFileURL(join(output, "mac-update.js")).href);
  const destination = join(directory, "download");
  const hash = await writeHashedBody(new Response("Tot").body, destination, {
    limit: 3,
    expectedSize: 3,
  });
  assert.equal(await readFile(destination, "utf8"), "Tot");
  assert.match(hash, /^[a-f0-9]{64}$/);
});

test("desktop packages include the shared browser transport inside their app root", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-browser-package-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "desktop"),
    output = join(directory, "output");
  await mkdir(source);
  await mkdir(join(directory, "src/shared"), { recursive: true });
  await writeFile(join(source, "package.json"), '{"type":"module","main":"device-browser.js"}');
  await writeFile(
    join(source, "device-browser.ts"),
    'import { desktopBrowserKey } from "../src/shared/browser-transport.ts"; export const key = desktopBrowserKey({threadId:"thread",tabId:"tab"});',
  );
  await writeFile(
    join(directory, "src/shared/browser-transport.ts"),
    await readFile(new URL("../src/shared/browser-transport.ts", import.meta.url), "utf8"),
  );
  await writeFile(
    join(directory, "src/shared/browser-duplex.ts"),
    await readFile(new URL("../src/shared/browser-duplex.ts", import.meta.url), "utf8"),
  );
  await stageDesktopSource(source, output);
  const module = await import(pathToFileURL(join(output, "device-browser.js")).href);
  assert.equal(module.key, '["thread","tab"]');
});

test("desktop packages retain host update stage progress without the source checkout", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-host-progress-package-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "desktop"),
    output = join(directory, "output");
  await mkdir(source);
  await mkdir(join(directory, "src/shared"), { recursive: true });
  await writeFile(
    join(source, "package.json"),
    '{"type":"module","main":"host-update-progress.js"}',
  );
  for (const file of ["desktop/host-update-progress.ts", "src/shared/host-update.ts"])
    await writeFile(
      join(directory, file),
      await readFile(new URL(`../${file}`, import.meta.url), "utf8"),
    );
  await stageDesktopSource(source, output);
  const { installerProgress } = await import(
    pathToFileURL(join(output, "host-update-progress.js")).href
  );
  const progress: string[] = [];
  installerProgress((line: string) => progress.push(line))("tot-host-stage:backend\n");
  assert.deepEqual(progress, [
    "Installing and waiting for the matching Tot backend to become ready.",
  ]);
});

test("desktop packages retain shared update timing and workbench JSON helpers", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-update-timing-package-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "desktop"),
    output = join(directory, "output");
  await mkdir(source);
  await mkdir(join(directory, "src/shared"), { recursive: true });
  await writeFile(join(source, "package.json"), '{"type":"module","main":"host-update-client.js"}');
  await writeFile(
    join(source, "host-update-client.ts"),
    'export { hostReconnectWaitMs } from "../src/update-timing.ts"; export { parseJson } from "./verify-workbench.ts";',
  );
  await writeFile(
    join(source, "verify-workbench.ts"),
    'export { parseJson } from "../src/shared/json.ts";',
  );
  for (const file of ["update-timing.ts", "shared/json.ts"])
    await writeFile(
      join(directory, "src", file),
      await readFile(new URL(`../src/${file}`, import.meta.url), "utf8"),
    );
  await stageDesktopSource(source, output);
  const { hostReconnectWaitMs, parseJson } = await import(
    pathToFileURL(join(output, "host-update-client.js")).href
  );
  assert.equal(hostReconnectWaitMs, 500);
  assert.deepEqual(parseJson('{"ready":true}'), { ready: true });
});
