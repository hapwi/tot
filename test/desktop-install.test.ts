import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readlink, stat, symlink, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { prepareDesktopService } from "../scripts/desktop-service.ts";
import { installDesktop } from "../scripts/desktop-install.ts";

const exec = promisify(execFile);
const startupModule = fileURLToPath(new URL("./fixtures/desktop-contracts/service-startup.ts", import.meta.url));
const marker = "# Tot managed user service v1";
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
  for (const directory of ["src", "dist", "vendor/hapstack/skills/hap-mode", "out"])
    await mkdir(join(root, directory), { recursive: true });
  await mkdir(data, { recursive: true });
  await mkdir(artifact, { recursive: true });
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  await writeFile(join(root, "src/server.ts"), "export {};\n");
  await writeFile(join(root, "dist/office.html"), "<main>Office viewer fixture</main>");
  await writeFile(join(root, "dist/pdf-preview.html"), "<main>PDF viewer fixture</main>");
  await writeFile(join(root, "vendor/hapstack/SOURCE.json"), "{}");
  await writeFile(join(root, "vendor/hapstack/skills/hap-mode/SKILL.md"), "fixture workflow");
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
  const node = join(base, "node runtime % $");
  await symlink(process.execPath, node);
  const unitPath = join(home, "config space/systemd/user/tot-local.service");
  const commands: [string, readonly string[]][] = [];
  let shown = "LoadState=not-found\n";
  const run = async (command: string, args: readonly string[]) => {
    commands.push([command, args]);
    if (command === node && args[0] === "--version") return exec(command, args);
    if (command === "systemd-analyze") {
      assert.deepEqual(args, ["--user", "unit-paths"]);
      return { stdout: dirname(unitPath) };
    }
    assert.equal(command, "systemctl");
    if (args[1] === "show") return { stdout: shown };
    assert.deepEqual(args, ["--user", "daemon-reload"]);
    return { stdout: "" };
  };
  const options = { root, home, environment, node, run };
  return {
    base,
    root,
    home,
    environment,
    node,
    data,
    artifact,
    unitPath,
    commands,
    options,
    show(value: string) {
      shown = value;
    },
  };
}

test("normal desktop install provisions a private durable unit, preserves env/data and supports paths with spaces", async (t) => {
  const f = await fixture(t);
  f.environment.TOT_PORT = "43817";
  f.environment.TOT_DESKTOP_SERVICE = "http://localhost:43817";
  const originalEnv = await readFile(join(f.root, ".env.local"));
  const installed = await installDesktop(f.options);
  const unit = await readFile(f.unitPath, "utf8");
  assert.ok(unit.startsWith(marker));
  assert.match(unit, /Restart=on-failure/);
  assert.ok(unit.includes("checkout space %% $$"));
  assert.ok(unit.includes("--env-file-if-exists="));
  assert.ok(unit.includes(".env.local"));
  assert.equal(unit.includes("fixture-only-sentinel"), false);
  assert.equal(unit.includes("https://private.example.invalid"), false);
  assert.equal((await stat(f.unitPath)).mode & 0o777, 0o600);
  assert.deepEqual(await readFile(join(f.root, ".env.local")), originalEnv);
  assert.equal((await stat(join(f.root, ".env.local"))).mode & 0o777, 0o600);
  assert.equal(
    await readFile(join(f.data, "work-reference.txt"), "utf8"),
    "existing-work-13614567",
  );
  assert.equal(installed.service, "http://localhost:43817");
  assert.deepEqual(
    f.commands.filter(([command]) => command === "systemctl").map(([, args]) => args[1]),
    ["show", "daemon-reload"],
  );
  const launch = await exec(installed.launcher, ["argument with spaces"], {
    env: { PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: "1" },
  });
  assert.equal(launch.stdout, "http://localhost:43817\nunset\nargument with spaces\n");
  const override = await exec(installed.launcher, [], {
    env: { PATH: process.env.PATH, TOT_DESKTOP_SERVICE: "http://127.0.0.1:43818" },
  });
  assert.equal(override.stdout.split("\n")[0], "http://127.0.0.1:43818");
  assert.ok((await readFile(installed.entry, "utf8")).includes(`Exec="${installed.launcher}"`));
  await exec("systemd-analyze", ["--user", "--man=no", "--generators=no", "verify", f.unitPath], {
    env: { ...process.env, SYSTEMD_UNIT_PATH: `${dirname(f.unitPath)}:/usr/lib/systemd/user` },
  });
});

test("repeated desktop install retains the same unit inode and existing references", async (t) => {
  const f = await fixture(t);
  await installDesktop(f.options);
  const original = await readFile(f.unitPath),
    before = await stat(f.unitPath);
  f.environment.PATH = `/new/shell/bin:${f.environment.PATH}`;
  f.show(`LoadState=loaded\nTransient=no\nFragmentPath=${f.unitPath}\nDropInPaths=\nMainPID=0\n`);
  const second = await installDesktop(f.options);
  assert.deepEqual(await readFile(f.unitPath), original);
  assert.equal((await stat(f.unitPath)).ino, before.ino);
  assert.equal(
    await readFile(join(f.data, "work-reference.txt"), "utf8"),
    "existing-work-13614567",
  );
  assert.equal(
    (await exec(second.launcher, [], { env: { PATH: process.env.PATH } })).stdout.split("\n")[0],
    "http://127.0.0.1:4317",
  );
});

test("an AppImage client install preserves existing service and state until the user chooses a host role", async (t) => {
  const f = await fixture(t);
  const image = join(f.base, "Tot.AppImage");
  await writeFile(image, "fixture AppImage");
  await mkdir(join(f.artifact, "resources/app"), { recursive: true });
  await writeFile(join(f.artifact, "resources/app/icon.png"), "icon");
  await writeFile(
    join(f.root, "out/desktop-artifact.json"),
    JSON.stringify({ path: f.artifact, appImage: image, platform: "linux", arch: "x64" }),
  );
  const installed = await installDesktop(f.options);
  assert.equal(f.commands.length, 0);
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

test("the exact managed JavaScript unit migrates to TypeScript with a private backup and no restart", async (t) => {
  const f = await fixture(t);
  await (await prepareDesktopService(f.options)).apply();
  const current = await readFile(f.unitPath, "utf8");
  const legacy = current.replace('src/server.ts"', 'src/server.js"');
  assert.notEqual(current, legacy);
  await writeFile(f.unitPath, legacy);
  f.show(`LoadState=loaded\nTransient=no\nFragmentPath=${f.unitPath}\nDropInPaths=\nMainPID=0\n`);
  const prepared = await prepareDesktopService(f.options);
  assert.equal(await readFile(f.unitPath, "utf8"), legacy);
  const installed = await prepared.apply();
  assert.equal(await readFile(f.unitPath, "utf8"), current);
  assert.ok(installed.migratedUnitBackup);
  assert.equal(await readFile(installed.migratedUnitBackup, "utf8"), legacy);
  assert.equal((await stat(installed.migratedUnitBackup)).mode & 0o777, 0o600);
  assert.equal(
    await readFile(join(f.data, "work-reference.txt"), "utf8"),
    "existing-work-13614567",
  );
  assert.ok(f.commands.every(([, args]) => !args.includes("restart") && !args.includes("start")));
  const again = await (await prepareDesktopService(f.options)).apply();
  assert.equal(again.migratedUnitBackup, null);
});

test("a customized legacy unit or a change after preparation is preserved", async (t) => {
  const f = await fixture(t);
  await (await prepareDesktopService(f.options)).apply();
  const legacy = (await readFile(f.unitPath, "utf8")).replace('src/server.ts"', 'src/server.js"');
  const customized = `${legacy}# operator change\n`;
  await writeFile(f.unitPath, customized);
  await assert.rejects(prepareDesktopService(f.options), /unrelated or customized/);
  assert.equal(await readFile(f.unitPath, "utf8"), customized);
  await writeFile(f.unitPath, legacy);
  const prepared = await prepareDesktopService(f.options);
  await writeFile(f.unitPath, customized);
  await assert.rejects(prepared.apply(), /unrelated or customized/);
  assert.equal(await readFile(f.unitPath, "utf8"), customized);
});

test("concurrent provisioning converges on one durable unit without replacing it", async (t) => {
  const f = await fixture(t);
  const [a, b] = await Promise.all([
    prepareDesktopService(f.options),
    prepareDesktopService(f.options),
  ]);
  await Promise.all([a.apply(), b.apply()]);
  assert.equal((await readFile(f.unitPath, "utf8")).split(marker).length, 2);
  assert.deepEqual(
    f.commands.filter(([command]) => command === "systemctl").map(([, args]) => args[1]),
    ["show", "show", "daemon-reload", "daemon-reload"],
  );
});

for (const kind of ["unrelated", "edited-managed", "masked"])
  test(`${kind} existing unit is preserved before desktop installation`, async (t) => {
    const f = await fixture(t);
    await mkdir(dirname(f.unitPath), { recursive: true });
    const custom =
      kind === "edited-managed"
        ? `${marker}\n[Service]\nExecStart=/custom/node /custom/server\n`
        : "[Service]\nExecStart=/unrelated/server\n";
    if (kind === "masked") await symlink("/dev/null", f.unitPath);
    else await writeFile(f.unitPath, custom);
    await assert.rejects(installDesktop(f.options), /unrelated or customized/);
    if (kind !== "masked") assert.equal(await readFile(f.unitPath, "utf8"), custom);
    else assert.equal(await readlink(f.unitPath), "/dev/null");
    assert.equal(existsSync(join(f.home, ".local/bin/tot-desktop")), false);
    assert.equal(
      f.commands.some(([, args]) => args.includes("daemon-reload")),
      false,
    );
  });

for (const state of [
  "LoadState=loaded\nTransient=no\nFragmentPath=/etc/systemd/user/tot-local.service\n",
  "LoadState=loaded\nTransient=no\nDropInPaths=/custom/override.conf\n",
  "LoadState=masked\nFragmentPath=/dev/null\n",
])
  test(`external unit or drop-in blocks provisioning without writes: ${state.split("\n")[0]}`, async (t) => {
    const f = await fixture(t);
    f.show(state);
    await assert.rejects(prepareDesktopService(f.options), /preserved/);
    assert.equal(existsSync(f.unitPath), false);
  });

test("only an exactly matching running transient service can gain a durable definition", async (t) => {
  const f = await fixture(t);
  f.show(
    `LoadState=loaded\nTransient=yes\nFragmentPath=/run/user/fixture/systemd/transient/tot-local.service\nMainPID=1234\nWorkingDirectory=${f.root}\n`,
  );
  const live = {
    argv: [f.node, "--env-file-if-exists=.env.local", "src/server.ts"],
    cwd: f.root,
    environment: { ...f.environment, HOME: f.home, PATH: "/existing/provider/bin:/usr/bin" },
  };
  const plan = await prepareDesktopService({
    ...f.options,
    readProcess: async (pid) => {
      assert.equal(pid, "1234");
      return live;
    },
  });
  await plan.apply();
  assert.ok((await readFile(f.unitPath, "utf8")).includes(marker));
  assert.ok(
    (await readFile(f.unitPath, "utf8")).includes(
      'Environment="PATH=/existing/provider/bin:/usr/bin"',
    ),
  );
  assert.equal(
    f.commands.some(([, args]) =>
      args.some((arg: string) => ["start", "stop", "restart", "enable"].includes(arg)),
    ),
    false,
  );
});

test("drop-ins without an existing base unit are preserved and block new provisioning", async (t) => {
  const f = await fixture(t);
  const directory = join(dirname(f.unitPath), "tot-local.service.d");
  await mkdir(directory, { recursive: true });
  const file = join(directory, "override.conf");
  await writeFile(file, "[Service]\nExecStart=/custom/server\n");
  await assert.rejects(prepareDesktopService(f.options), /drop-ins were preserved/);
  assert.equal(await readFile(file, "utf8"), "[Service]\nExecStart=/custom/server\n");
  assert.equal(existsSync(f.unitPath), false);
});

test("a transient service with custom data or launch arguments is never adopted", async (t) => {
  const f = await fixture(t);
  f.show(
    `LoadState=loaded\nTransient=yes\nFragmentPath=/run/user/fixture/systemd/transient/tot-local.service\nMainPID=1234\nWorkingDirectory=${f.root}\n`,
  );
  for (const extra of [
    { environment: { ...f.environment, TOT_DATA_DIR: "/different/data" } },
    { argv: [f.node, "--env-file-if-exists=.env.local", "src/server.ts", "--custom"] },
  ]) {
    const live = {
      argv: [f.node, "--env-file-if-exists=.env.local", "src/server.ts"],
      cwd: f.root,
      environment: f.environment,
      ...extra,
    };
    await assert.rejects(
      prepareDesktopService({ ...f.options, readProcess: async () => live }),
      /different runtime, environment or data/,
    );
  }
  assert.equal(existsSync(f.unitPath), false);
});

test("changed installer environment does not overwrite an app unit with different settings", async (t) => {
  const f = await fixture(t);
  await (await prepareDesktopService(f.options)).apply();
  const original = await readFile(f.unitPath);
  f.environment.TOT_DATA_DIR = "/different/data";
  await assert.rejects(prepareDesktopService(f.options), /customized/);
  assert.deepEqual(await readFile(f.unitPath), original);
});

test("missing build, old Node, origin mismatch and unavailable user manager fail before provisioning", async (t) => {
  const f = await fixture(t);
  await rm(join(f.root, "dist/pdf-preview.html"));
  await assert.rejects(prepareDesktopService(f.options), /vp run build/);
  await writeFile(join(f.root, "dist/pdf-preview.html"), "ready");
  for (const version of ["v22.0.0", "v26.14.9", "v26.15.0", "v27.0.0-alpha.0"]) {
    await assert.rejects(
      prepareDesktopService({ ...f.options, run: async () => ({ stdout: version }) }),
      /Node 26\.15\.1/,
    );
  }
  await assert.rejects(
    prepareDesktopService({
      ...f.options,
      environment: { ...f.environment, TOT_DESKTOP_SERVICE: "http://127.0.0.1:43819" },
    }),
    /must match/,
  );
  await assert.rejects(
    prepareDesktopService({
      ...f.options,
      run: async (command, args) => {
        if (command === f.node) return exec(command, args);
        throw new Error("No session bus");
      },
    }),
    /user manager is unavailable/,
  );
  assert.equal(existsSync(f.unitPath), false);
});

test("failed daemon reload leaves a recoverable unit and preserves the previous launcher", async (t) => {
  const f = await fixture(t);
  const launcher = join(f.home, ".local/bin/tot-desktop");
  await mkdir(dirname(launcher), { recursive: true });
  await writeFile(launcher, "# Tot managed desktop launcher\nprevious launcher\n");
  const run = async (command: string, args: readonly string[]) => {
    if (args.includes("daemon-reload")) throw new Error("Controlled reload failure");
    return f.options.run(command, args);
  };
  await assert.rejects(installDesktop({ ...f.options, run }), /durable Tot unit is prepared/);
  assert.equal(
    await readFile(launcher, "utf8"),
    "# Tot managed desktop launcher\nprevious launcher\n",
  );
  const installed = await installDesktop(f.options);
  assert.ok((await readFile(installed.launcher, "utf8")).includes("exec env"));
});

function words(value: string, argumentsExpanded = false) {
  return [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) =>
    match[1]
      .replace(/\\(["\\])/g, "$1")
      .replaceAll("%%", "%")
      .replaceAll("$$", () => (argumentsExpanded ? "$" : "$$")),
  );
}

test("after a simulated reboot independent desktop processes start one persistent service with the same env and data", async (t) => {
  const f = await fixture(t);
  const reserve = createServer();
  await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
  const reserved = reserve.address();
  assert.ok(reserved && typeof reserved === "object");
  const port = reserved.port;
  await new Promise<void>((resolve) => reserve.close(() => resolve()));
  await writeFile(
    join(f.root, ".env.local"),
    `TOT_PORT=${port}\nTOT_DATA_DIR=${JSON.stringify(f.data)}\nTOT_PUBLIC_ORIGIN=https://private.example.invalid\nDO_NOT_COPY=fixture-only-sentinel\n`,
    { mode: 0o600 },
  );
  await writeFile(
    join(f.root, "src/server.ts"),
    `import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const preserved = process.env.DO_NOT_COPY === 'fixture-only-sentinel' && process.env.TOT_PUBLIC_ORIGIN === 'https://private.example.invalid' && readFileSync(join(process.env.TOT_DATA_DIR, 'work-reference.txt'), 'utf8') === 'existing-work-13614567';
createServer((_req, res) => res.end(JSON.stringify({ preview: preserved ? 'desktop-only' : 'invalid', authorizedProjectIds: [] }))).listen(Number(process.env.TOT_PORT), '127.0.0.1');\n`,
  );
  await installDesktop(f.options);
  f.commands.length = 0;
  let serviceProcess: ChildProcess | undefined,
    starting: Promise<void> | undefined,
    processCount = 0;
  t.after(() => {
    serviceProcess?.kill();
  });
  const control = createServer(async (_req, res) => {
    starting ??= (async () => {
      processCount++;
      const unit = await readFile(f.unitPath, "utf8");
      const environment = { ...process.env };
      const unset = unit.match(/^UnsetEnvironment=(.*)$/m);
      const start = unit.match(/^ExecStart=(.*)$/m);
      const cwd = unit.match(/^WorkingDirectory=(.*)$/m);
      assert.ok(unset && start && cwd);
      for (const name of unset[1].split(" ")) delete environment[name];
      for (const line of unit.matchAll(/^Environment=(.*)$/gm)) {
        const entry = words(line[1])[0],
          index = entry.indexOf("=");
        environment[entry.slice(0, index)] = entry.slice(index + 1);
      }
      const command = words(start[1], true);
      serviceProcess = spawn(command[0], command.slice(1), {
        cwd: cwd[1].replaceAll("%%", "%"),
        env: environment,
        stdio: "ignore",
      });
    })();
    await starting;
    res.end("requested");
  });
  await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        control.close(() => resolve());
        control.closeAllConnections();
      }),
  );
  const controlAddress = control.address();
  assert.ok(controlAddress && typeof controlAddress === "object");
  const bin = join(f.base, "adapter bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "systemctl"),
    `#!${process.execPath}\nconst assert=require('node:assert/strict');assert.deepEqual(process.argv.slice(2),['--user','start','--no-block','tot-local.service']);fetch('http://127.0.0.1:${controlAddress.port}',{method:'POST'}).then(r=>{if(!r.ok)process.exitCode=1});\n`,
    { mode: 0o700 },
  );
  const source = `import { serviceConnection } from ${JSON.stringify(startupModule)};const connection=serviceConnection({origin:'http://127.0.0.1:${port}'});await connection.connect();connection.close();console.log('ready');`;
  const results = await Promise.all(
    [1, 2].map(() =>
      exec(process.execPath, ["--input-type=module", "-e", source], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        timeout: 10000,
      }),
    ),
  );
  assert.deepEqual(
    results.map((result) => result.stdout.trim()),
    ["ready", "ready"],
  );
  assert.equal(processCount, 1);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/workbench/capabilities`)).status, 200);
  assert.equal(
    await readFile(join(f.data, "work-reference.txt"), "utf8"),
    "existing-work-13614567",
  );
  assert.deepEqual(f.commands, []);
});
