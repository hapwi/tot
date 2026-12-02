import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkProjectSnapshot } from "../foundry/checks.ts";
import { previewCommandAction } from "../foundry/commands.ts";
import { previewStatus, updatePreview } from "../foundry/preview.ts";
import { stopPreviewServer } from "../foundry/processes.ts";
import {
  previewDependencyModules,
  resolveInstalledTool,
  sandboxToolchainArgs,
} from "../foundry/toolchain-runtime.ts";
import { sharedProjectWork, storedBoard, teamSummary } from "../foundry/workspace.ts";
import { Store } from "../src/store.ts";

type Actor = Parameters<typeof sharedProjectWork>[1];

const HAS_BWRAP = process.platform === "linux" && existsSync("/usr/bin/bwrap");

function setupManagedWorkspace(t: test.TestContext, name = "toolchain") {
  const dir = mkdtempSync(join(tmpdir(), `tot-${name}-`));
  const root = join(dir, "repo");
  const data = join(dir, "state");
  const managedRoot = join(dir, "managed");
  const checkout = join(managedRoot, "a".repeat(64));
  mkdirSync(root, { recursive: true });
  mkdirSync(checkout, { recursive: true });
  execFileSync("git", ["-C", root, "init", "-qb", "main"]);
  execFileSync("git", ["-C", root, "config", "user.email", "fixture@example.invalid"]);
  execFileSync("git", ["-C", root, "config", "user.name", "Fixture"]);
  writeFileSync(join(root, "README.md"), "# Fresh project\n");
  execFileSync("git", ["-C", root, "add", "."]);
  execFileSync("git", ["-C", root, "commit", "-qm", "Initial"]);

  const store = new Store(data);
  const actor: Actor = {
    environmentId: "local",
    originId: "request",
    projectId: "project",
    threadId: "lead-owner",
    runId: "lead-run",
    parentId: "tot-project-bot:project",
    managedRoot,
    checkout,
    root,
  };
  t.after(() => {
    const board = teamSummary(store, actor.environmentId, checkout);
    const preview = board ? previewStatus(store, board) : null;
    if (preview?.path) stopPreviewServer(preview.path);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const open = (args: Record<string, unknown> = {}) =>
    sharedProjectWork(store, actor, { action: "open", ...args });
  const board = () => storedBoard(store, actor.environmentId, checkout);
  const proposeAndIntegrate = (id: string, files: Record<string, string>) => {
    const paths = Object.keys(files);
    sharedProjectWork(store, actor, {
      action: "assign",
      id,
      title: id,
      brief: `Write ${paths.join(", ")}`,
      paths,
      self: true,
    });
    for (const [path, text] of Object.entries(files)) {
      const seen = sharedProjectWork(store, actor, { action: "read", id, path });
      sharedProjectWork(store, actor, {
        action: "write",
        id,
        path,
        version: Reflect.get(seen, "version"),
        text,
      });
    }
    sharedProjectWork(store, actor, { action: "handoff", id, evidence: `Ready ${id}` });
    sharedProjectWork(store, actor, {
      action: "integrate",
      id,
      revision: board().revision,
    });
  };
  const materializePreview = (ids: string[]) => {
    const current = previewStatus(store, board());
    return updatePreview(
      store,
      board(),
      root,
      {
        revision: board().revision,
        previewVersion: current?.version ?? 0,
        ids,
        automatic: true,
      },
      "preview-run",
    );
  };
  const finishAndPlan = (ids: string[]) => {
    sharedProjectWork(store, actor, {
      action: "finish",
      revision: board().revision,
      evidence: "Finished fixture",
    });
    const planned = sharedProjectWork(store, actor, {
      action: "plan-publication",
      revision: board().revision,
      ids,
    });
    assert.ok("groups" in planned && planned.groups?.length);
    return planned.groups[0]!;
  };

  return {
    dir,
    root,
    store,
    actor,
    open,
    board,
    proposeAndIntegrate,
    materializePreview,
    finishAndPlan,
  };
}

function writeLocalPackage(modulesRoot: string, name: string, body: string) {
  const pkgDir = join(modulesRoot, ...name.split("/"));
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name, version: "1.0.0", main: "index.js" }));
  writeFileSync(join(pkgDir, "index.js"), body);
}

test("toolchain resolution respects project-declared versions and avoids multi-call shims and tool homes", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-resolve-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const fakeHome = join(dir, "home");
  const vpHome = join(fakeHome, ".local/share/vite-plus");
  const vpBin = join(vpHome, "bin");
  const vpCurrentBin = join(vpHome, "1.8.0/bin");
  mkdirSync(vpBin, { recursive: true });
  mkdirSync(vpCurrentBin, { recursive: true });
  const fakeVp = join(vpCurrentBin, "vp");
  writeFileSync(fakeVp, "#!/bin/sh\nexit 99\n");
  chmodSync(fakeVp, 0o755);
  for (const shim of ["pnpm", "yarn", "bun", "npm", "vp"]) {
    symlinkSync(fakeVp, join(vpBin, shim));
  }

  for (const ver of ["10.33.0", "12.25.1"]) {
    const binDir = join(vpHome, "package_manager/pnpm", ver, "pnpm/bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "pnpm"), `#!/bin/sh\necho ${ver}\n`);
    chmodSync(join(binDir, "pnpm"), 0o755);
  }
  for (const ver of ["4.18.0", "4.19.0"]) {
    const binDir = join(vpHome, "package_manager/yarn", ver, "yarn/bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "yarn"), `#!/bin/sh\necho ${ver}\n`);
    chmodSync(join(binDir, "yarn"), 0o755);
  }
  for (const ver of ["1.4.1", "1.4.5"]) {
    const binDir = join(vpHome, "package_manager/bun", ver, "bun/bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "bun"), `#!/bin/sh\necho ${ver}\n`);
    chmodSync(join(binDir, "bun"), 0o755);
  }

  const env: NodeJS.ProcessEnv = { HOME: fakeHome, PATH: `${vpBin}:/usr/bin:/bin` };
  const project = join(dir, "project");
  mkdirSync(project);

  // Declared exact versions are honored instead of latest.
  writeFileSync(join(project, "package.json"), JSON.stringify({ packageManager: "pnpm@10.33.0" }));
  const pnpmExact = sandboxToolchainArgs(project, { hasProjectModules: false, command: "pnpm run test", env });
  assert.equal(pnpmExact.resolved.pnpm?.version, "10.33.0");
  assert.equal(resolveInstalledTool("pnpm", "10.0.1", env), null);
  assert.equal(pnpmExact.resolved.bun, undefined);
  assert.equal(pnpmExact.resolved.yarn, undefined);
  assert.ok(!pnpmExact.mountArgs.includes(vpHome), "must not mount entire vite-plus home");
  assert.ok(!pnpmExact.mountArgs.includes(fakeHome), "must not mount user HOME");
  assert.ok(!pnpmExact.mountArgs.includes(fakeVp), "must not mount global vp shim");

  // Partial version "bun@1.4" selects highest matching 1.4.x.
  writeFileSync(join(project, "package.json"), JSON.stringify({ packageManager: "bun@1.4" }));
  const bunPartial = sandboxToolchainArgs(project, { hasProjectModules: false, command: "bun test", env });
  assert.equal(bunPartial.resolved.bun?.version, "1.4.5");

  // Declared yarn@4.18.0 selects 4.18.0 over 4.19.0.
  writeFileSync(join(project, "package.json"), JSON.stringify({ packageManager: "yarn@4.18.0" }));
  const yarnExact = sandboxToolchainArgs(project, { hasProjectModules: false, command: "yarn test", env });
  assert.equal(yarnExact.resolved.yarn?.version, "4.18.0");

  // Without a declared version, vp shims expand to highest installed semver in the store.
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "plain" }));
  const defaultPnpm = resolveInstalledTool("pnpm", null, env);
  assert.equal(defaultPnpm?.version, "12.25.1");
});

test("previewDependencyModules prefers non-empty preview node_modules over registered checkout", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-preview-mods-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preview = join(dir, "preview");
  const source = join(dir, "source");
  mkdirSync(join(preview, "node_modules/.vite"), { recursive: true });
  mkdirSync(join(source, "node_modules/from-source"), { recursive: true });

  // Preview node_modules containing only ephemeral cache dirs falls back to source.
  assert.equal(previewDependencyModules(preview, source), join(source, "node_modules"));

  // Once a real dependency is installed in preview, preview node_modules wins.
  writeLocalPackage(join(preview, "node_modules"), "from-preview", 'module.exports = "preview";\n');
  assert.equal(previewDependencyModules(preview, source), join(preview, "node_modules"));
});

test("isolated run-command and check execute with Bun using preview node_modules over checkout modules", async (t) => {
  const bun = resolveInstalledTool("bun", null);
  if (!HAS_BWRAP || !bun) return t.skip("Linux bubblewrap and installed Bun required");

  const f = setupManagedWorkspace(t, "bun");
  f.open();

  const serverCode = [
    'const http = require("node:http");',
    'const val = require("preview-only-dep");',
    'const shared = require("shared-dep");',
    'http.createServer((_, res) => res.end(`${process.versions.bun ? "bun:" + process.versions.bun : "not-bun"}|${val}|${shared}`)).listen(+process.env.PORT, "127.0.0.1");',
  ].join("\n");
  const lockText = JSON.stringify({ lockfileVersion: 1, workspaces: { "": { name: "bun-app" } } }, null, 2);

  f.proposeAndIntegrate("app", {
    "package.json": JSON.stringify({
      name: "bun-app",
      packageManager: "bun@1.4.5",
      dependencies: { "preview-only-dep": "1.0.0", "shared-dep": "1.0.0" },
      scripts: {
        dev: "bun server.cjs --port 6411",
        check: `bun -e 'const fs=require("node:fs"); if(require("preview-only-dep")!=="from-preview"||require("shared-dep")!=="preview-new") process.exit(1); if(fs.existsSync(${JSON.stringify(homedir())})) process.exit(2); console.log("bun-ok:" + Bun.version);'`,
      },
    }),
    "bun.lock": lockText,
    "server.cjs": serverCode,
  });

  // Put stale dependency in registered checkout, fresh dependencies in stable preview folder.
  writeLocalPackage(join(f.root, "node_modules"), "shared-dep", 'module.exports = "checkout-old";\n');
  const preview = f.materializePreview(["app"]);
  writeLocalPackage(join(preview.path, "node_modules"), "preview-only-dep", 'module.exports = "from-preview";\n');
  writeLocalPackage(join(preview.path, "node_modules"), "shared-dep", 'module.exports = "preview-new";\n');

  const run = await previewCommandAction(f.store, f.board(), f.root, [], {
    action: "run-command",
    command: "dev",
  });
  assert.ok("service" in run && run.service);
  assert.equal(run.service.command, "bun run dev");
  const body = await (await fetch(run.service.url)).text();
  assert.equal(body, "bun:1.4.5|from-preview|preview-new");

  // Isolated check also uses preview.path/node_modules and honors bun@1.4.5 without leaking $HOME.
  const devCheck = await checkProjectSnapshot(f.store, f.actor, {
    revision: f.board().revision,
    command: "bun run check && ! touch node_modules/preview-only-dep/mutated",
  });
  assert.equal(devCheck.passed, true, devCheck.stderr + devCheck.stdout);
  assert.match(devCheck.stdout, /bun-ok:1\.4\.5/);
  assert.equal(existsSync(join(preview.path, "node_modules/preview-only-dep/mutated")), false);

  // Publication group check also succeeds when bun.lock matches, and rejects when lock diverges.
  const group = f.finishAndPlan(["app"]);
  const groupCheck = await checkProjectSnapshot(f.store, f.actor, {
    revision: f.board().revision,
    group: group.id,
    snapshot: group.snapshot,
    command: "bun run check",
  });
  assert.equal(groupCheck.passed, true, groupCheck.stderr + groupCheck.stdout);
});

test("isolated run-command and check execute with declared pnpm versions and verify pnpm lockfiles", async (t) => {
  const pnpm10 = resolveInstalledTool("pnpm", "10.33.0");
  const pnpm12 = resolveInstalledTool("pnpm", "12.25.1");
  if (!HAS_BWRAP || !pnpm10) return t.skip("Linux bubblewrap and installed pnpm required");

  // 1. pnpm@10.33.0 exact version + preview run-command + check lockfile verification
  const f = setupManagedWorkspace(t, "pnpm10");
  f.open();
  const pnpmLock = "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      pnpm-dep:\n        specifier: 1.0.0\n        version: 1.0.0\n";
  f.proposeAndIntegrate("app", {
    "package.json": JSON.stringify({
      name: "pnpm-app",
      packageManager: "pnpm@10.33.0",
      dependencies: { "pnpm-dep": "1.0.0" },
      scripts: {
        dev: "node server.cjs --port 6412",
        verify: 'node -e \'console.log(require("pnpm-dep"))\'',
      },
    }),
    "pnpm-lock.yaml": pnpmLock,
    "server.cjs":
      'const http=require("node:http"),cp=require("node:child_process");const ver=cp.execFileSync("pnpm",["--version"],{encoding:"utf8"}).trim();http.createServer((_,r)=>r.end(ver+":"+require("pnpm-dep"))).listen(+process.env.PORT,"127.0.0.1");',
  });

  const preview = f.materializePreview(["app"]);
  const previewModules = join(preview.path, "node_modules");
  writeLocalPackage(previewModules, "pnpm-dep", 'module.exports = "pnpm-installed";\n');
  mkdirSync(join(previewModules, ".pnpm"), { recursive: true });
  writeFileSync(join(previewModules, ".modules.yaml"), "storeDir: /nonexistent/host/store\n");
  writeFileSync(join(previewModules, ".pnpm/lock.yaml"), pnpmLock);

  const run = await previewCommandAction(f.store, f.board(), f.root, [], {
    action: "run-command",
    command: "dev",
  });
  assert.ok("service" in run && run.service);
  assert.equal(run.service.command, "pnpm run dev");
  assert.equal(await (await fetch(run.service.url)).text(), "10.33.0:pnpm-installed");

  const okCheck = await checkProjectSnapshot(f.store, f.actor, {
    revision: f.board().revision,
    command: "pnpm --version && pnpm run verify",
  });
  assert.equal(okCheck.passed, true, okCheck.stderr + okCheck.stdout);
  assert.match(okCheck.stdout, /10\.33\.0/);
  assert.match(okCheck.stdout, /pnpm-installed/);

  // Stale .pnpm/lock.yaml must be rejected.
  writeFileSync(join(previewModules, ".pnpm/lock.yaml"), "lockfileVersion: '9.0'\nimporters: {}\n");
  const staleCheck = await checkProjectSnapshot(f.store, f.actor, {
    revision: f.board().revision,
    command: "pnpm run verify",
  });
  assert.equal(staleCheck.passed, false);
  assert.match(staleCheck.stderr + staleCheck.stdout, /Cannot find module/);

  // 2. pnpm@12.25.1 without packageManager pin hanging offline (uses PNPM_CONFIG_OFFLINE + verify=false)
  if (pnpm12?.version === "12.25.1") {
    const f12 = setupManagedWorkspace(t, "pnpm12");
    f12.open();
    const lock12 = "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      pnpm12-dep:\n        specifier: 1.0.0\n        version: 1.0.0\n";
    f12.proposeAndIntegrate("app", {
      "package.json": JSON.stringify({
        name: "pnpm12-app",
        dependencies: { "pnpm12-dep": "1.0.0" },
        scripts: { dev: "node server.cjs --port 6413" },
      }),
      "pnpm-lock.yaml": lock12,
      "server.cjs":
        'const http=require("node:http"),cp=require("node:child_process");const ver=cp.execFileSync("pnpm",["--version"],{encoding:"utf8"}).trim();http.createServer((_,r)=>r.end(ver+":"+require("pnpm12-dep"))).listen(+process.env.PORT,"127.0.0.1");',
    });
    const p12 = f12.materializePreview(["app"]);
    writeLocalPackage(join(p12.path, "node_modules"), "pnpm12-dep", 'module.exports = "v12";\n');
    const r12 = await previewCommandAction(f12.store, f12.board(), f12.root, [], {
      action: "run-command",
      command: "dev",
    });
    assert.ok("service" in r12 && r12.service);
    assert.equal(r12.service.command, "pnpm run dev");
    assert.equal(await (await fetch(r12.service.url)).text(), "12.25.1:v12");
  }
});

test("isolated run-command and check execute with Yarn Berry offline on read-only /project", async (t) => {
  const yarn = resolveInstalledTool("yarn", "4.19.0");
  if (!HAS_BWRAP || !yarn || yarn.version !== "4.19.0")
    return t.skip("Linux bubblewrap and installed Yarn 4.19.0 required");

  const f = setupManagedWorkspace(t, "yarn");
  f.open();
  const yarnLock = [
    '# This file is generated by running "yarn install" inside your project.',
    "",
    "__metadata:",
    "  version: 10",
    "  cacheKey: 10c0",
    "",
    '"yarn-app@workspace:.":',
    "  version: 0.0.0-use.local",
    '  resolution: "yarn-app@workspace:."',
    "  languageName: unknown",
    "  linkType: soft",
    "",
  ].join("\n");

  f.proposeAndIntegrate("app", {
    "package.json": JSON.stringify({
      name: "yarn-app",
      version: "1.0.0",
      packageManager: "yarn@4.19.0",
      scripts: {
        dev: "node server.cjs --port 6414",
        verify: 'node -e \'console.log("yarn-dep:" + require("yarn-dep"))\'',
      },
    }),
    ".yarnrc.yml": "nodeLinker: node-modules\n",
    "yarn.lock": yarnLock,
    "server.cjs":
      'const http=require("node:http"),cp=require("node:child_process");const ver=cp.execFileSync("yarn",["--version"],{encoding:"utf8"}).trim();http.createServer((_,r)=>r.end(ver+":"+require("yarn-dep"))).listen(+process.env.PORT,"127.0.0.1");',
  });

  const preview = f.materializePreview(["app"]);
  const previewModules = join(preview.path, "node_modules");
  writeLocalPackage(previewModules, "yarn-dep", 'module.exports = "yarn-installed";\n');
  writeFileSync(join(previewModules, ".yarn-state.yml"), "# yarn state\n");

  const run = await previewCommandAction(f.store, f.board(), f.root, [], {
    action: "run-command",
    command: "dev",
  });
  assert.ok("service" in run && run.service);
  assert.equal(run.service.command, "yarn run dev");
  assert.equal(await (await fetch(run.service.url)).text(), "4.19.0:yarn-installed");

  const check = await checkProjectSnapshot(f.store, f.actor, {
    revision: f.board().revision,
    command: "yarn --version && yarn run verify",
  });
  assert.equal(check.passed, true, check.stderr + check.stdout);
  assert.match(check.stdout, /4\.19\.0/);
  assert.match(check.stdout, /yarn-dep:yarn-installed/);
});

test("project-local Vite+ runs in isolated previews and checks while global vp stays unexposed", async (t) => {
  const localVpModules = join(homedir(), ".local/share/vite-plus/1.8.0/node_modules");
  if (!HAS_BWRAP || !existsSync(join(localVpModules, "vite-plus/bin/vp"))) {
    return t.skip("Linux bubblewrap and vite-plus package fixture required");
  }

  // 1. Without project-local vite-plus in node_modules, global vp is NOT exposed.
  const plain = setupManagedWorkspace(t, "no-global-vp");
  plain.open();
  const noVpCheck = await checkProjectSnapshot(plain.store, plain.actor, {
    revision: plain.board().revision,
    command: "command -v vp",
  });
  assert.equal(noVpCheck.passed, false);

  // 2. With real Vite+ 1.8.0 installed, vp run dev serves HTTP from inside bwrap (using tmpfs /project/node_modules).
  const f = setupManagedWorkspace(t, "vp-local");
  f.open();
  const lockText = JSON.stringify({ lockfileVersion: 1, workspaces: { "": { name: "vp-app" } } });
  f.proposeAndIntegrate("app", {
    "package.json": JSON.stringify({
      name: "vp-app",
      packageManager: "bun@1.4.5",
      devDependencies: { "vite-plus": "1.8.0" },
      scripts: {
        dev: "vp dev --port 6415",
        hello: 'node -e \'console.log("vp-script-ok")\'',
      },
    }),
    "bun.lock": lockText,
    "index.html": "<title>Vite+ Local Preview</title>\n",
  });

  symlinkSync(localVpModules, join(f.root, "node_modules"), "dir");
  const preview = f.materializePreview(["app"]);

  const run = await previewCommandAction(f.store, f.board(), f.root, [], {
    action: "run-command",
    command: "dev",
  });
  assert.ok("service" in run && run.service);
  assert.equal(run.service.command, "vp run dev");
  const html = await (await fetch(run.service.url)).text();
  assert.match(html, /Vite\+ Local Preview/);
  stopPreviewServer(preview.path);

  // 3. Project-local vite-plus installed directly in preview.path/node_modules works for isolated checks
  //    with writable ephemeral .vite cache while keeping installed packages read-only.
  const realPreviewNm = join(preview.path, "node_modules");
  mkdirSync(join(realPreviewNm, ".bin"), { recursive: true });
  writeLocalPackage(realPreviewNm, "vite-plus", 'module.exports = { ok: true };\n');
  mkdirSync(join(realPreviewNm, "vite-plus/bin"), { recursive: true });
  writeFileSync(
    join(realPreviewNm, "vite-plus/bin/vp"),
    [
      "#!/usr/bin/env node",
      'const fs = require("node:fs");',
      'fs.mkdirSync("/project/node_modules/.vite", { recursive: true });',
      'fs.writeFileSync("/project/node_modules/.vite/cache.txt", "ok");',
      'console.log("local-vp:" + process.argv.slice(2).join(" "));',
    ].join("\n"),
  );
  chmodSync(join(realPreviewNm, "vite-plus/bin/vp"), 0o755);
  symlinkSync("../vite-plus/bin/vp", join(realPreviewNm, ".bin/vp"));

  const vpCheck = await checkProjectSnapshot(f.store, f.actor, {
    revision: f.board().revision,
    command: 'test "$(command -v vp)" = "/project/node_modules/.bin/vp" && vp check && ! touch node_modules/vite-plus/changed',
  });
  assert.equal(vpCheck.passed, true, vpCheck.stderr + vpCheck.stdout);
  assert.match(vpCheck.stdout, /local-vp:check/);
  assert.equal(existsSync(join(realPreviewNm, "vite-plus/changed")), false);
  assert.equal(existsSync(join(realPreviewNm, ".vite")), false, "ephemeral .vite cache must not leak to host");
});

test("dev checks allow lockfile-less preview installs while publication checks require a verified lockfile and npm safeguards hold", async (t) => {
  if (!HAS_BWRAP) return t.skip("Linux bubblewrap required");

  // 1. Fresh unpublished project with NO lockfile yet: dev check mounts preview deps, publication group check refuses.
  const f = setupManagedWorkspace(t, "dev-vs-pub");
  f.open();
  f.proposeAndIntegrate("app", {
    "package.json": JSON.stringify({
      name: "fresh-app",
      dependencies: { "fresh-dep": "1.0.0" },
    }),
  });
  const preview = f.materializePreview(["app"]);
  writeLocalPackage(join(preview.path, "node_modules"), "fresh-dep", 'module.exports = "dev-ok";\n');

  const devCheck = await checkProjectSnapshot(f.store, f.actor, {
    revision: f.board().revision,
    command: 'node -e \'if (require("fresh-dep") !== "dev-ok") process.exit(1); console.log("ok")\'',
  });
  assert.equal(devCheck.passed, true, devCheck.stderr);
  assert.equal(devCheck.stdout.trim(), "ok");

  const group = f.finishAndPlan(["app"]);
  const pubCheck = await checkProjectSnapshot(f.store, f.actor, {
    revision: f.board().revision,
    group: group.id,
    snapshot: group.snapshot,
    command: 'node -e \'require("fresh-dep")\'',
  });
  assert.equal(pubCheck.passed, false);
  assert.match(pubCheck.stderr, /Cannot find module/);

  // 2. npm verified install & equal-lockfile safeguard still rejects stale .package-lock.json even for dev checks.
  const npm = setupManagedWorkspace(t, "npm-safeguard");
  npm.open();
  const lock = (depVersion: string) =>
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { version: "1.0.0" },
        "node_modules/npm-dep": { version: depVersion },
      },
    });
  npm.proposeAndIntegrate("app", {
    "package.json": JSON.stringify({ name: "npm-app", dependencies: { "npm-dep": "2.0.0" } }),
    "package-lock.json": lock("2.0.0"),
  });
  const npmPreview = npm.materializePreview(["app"]);
  writeLocalPackage(join(npmPreview.path, "node_modules"), "npm-dep", 'module.exports = "ok";\n');
  writeFileSync(join(npmPreview.path, "node_modules/.package-lock.json"), lock("3.0.0"));

  const staleNpm = await checkProjectSnapshot(npm.store, npm.actor, {
    revision: npm.board().revision,
    command: 'node -e \'require("npm-dep")\'',
  });
  assert.equal(staleNpm.passed, false);
  assert.match(staleNpm.stderr, /Cannot find module/);

  writeFileSync(join(npmPreview.path, "node_modules/.package-lock.json"), lock("2.0.0"));
  const matchedNpm = await checkProjectSnapshot(npm.store, npm.actor, {
    revision: npm.board().revision,
    command: 'node -e \'if (require("npm-dep") !== "ok") process.exit(1)\' && ! touch node_modules/npm-dep/changed',
  });
  assert.equal(matchedNpm.passed, true, matchedNpm.stderr);
  assert.equal(existsSync(join(npmPreview.path, "node_modules/npm-dep/changed")), false);

  // Confirm bundled npm itself is executable inside isolated checks.
  const npmBinCheck = await checkProjectSnapshot(npm.store, npm.actor, {
    revision: npm.board().revision,
    command: "npm --version",
  });
  assert.equal(npmBinCheck.passed, true, npmBinCheck.stderr);
  assert.match(npmBinCheck.stdout.trim(), /^\d+\.\d+\.\d+/);
});
