import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const bin = process.env.TOT_RUNE_FIXTURE_BIN;
const intake = "tot-local.service";
const engine = "tot-chat.service";
const options = { timeout: 25000, skip: !bin && "Set TOT_RUNE_FIXTURE_BIN to an isolated Rune build" };

async function until<T>(read: () => Promise<T | false>, message: string): Promise<T> {
  const end = Date.now() + 8000;
  do {
    const result = await read();
    if (result) return result;
    await delay(30);
  } while (Date.now() < end);
  throw new Error(message);
}

function running(pid: number) {
  try {
    const state = execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    return Boolean(state.trim() && !state.trim().startsWith("Z"));
  } catch {
    return false;
  }
}

async function fixture(t: TestContext, { bridge = false } = {}) {
  const home = await mkdtemp("/tmp/tot-lease-");
  const base = join(home, process.platform === "darwin" ? "Library/Application Support/tot-host" : "tot-host");
  const directory = join(base, "supervisor");
  const events = join(home, "events");
  const data = join(home, "state");
  const bundle = join(home, "bundle");
  const origin = "http://127.0.0.1:4317"; // Receipt only. Fixture listeners bind ephemeral ports.
  const receipt = join(base, "installation.json");
  const kept = { instanceId: "fixture", origin, version: 1, messages: ["kept"], queue: ["held"], workers: ["retained"] };
  await mkdir(directory, { recursive: true });
  await mkdir(join(bundle, "scripts"), { recursive: true });
  await mkdir(join(bundle, "bin"));
  await symlink(process.execPath, join(bundle, "bin/node"));
  await writeFile(receipt, JSON.stringify(kept));
  await writeFile(data, JSON.stringify(kept));
  const appScript = join(home, "app.mjs");
  await writeFile(appScript, `
    import { spawn } from 'node:child_process';
    import { createInterface } from 'node:readline';
    const helper = spawn(process.argv[2], ['--host-supervisor', process.argv[3]],
      {stdio:['pipe','pipe','inherit']});
    createInterface({input: helper.stdout}).on('line', line => process.send({pid:helper.pid, reply:JSON.parse(line)}));
    process.on('message', command => {
      if (command === 'quit') helper.stdin.end();
      else helper.stdin.write(JSON.stringify(command) + '\\n');
    });
    helper.on('exit', code => {process.exitCode = code; process.disconnect();});
  `);
  const service = join(home, "service.mjs");
  await writeFile(service, `
    import { createServer } from 'node:http';
    import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
    import { watchServiceLease } from ${JSON.stringify(resolve("src/service-lease.ts"))};
    const [name, endpoint, events, data] = process.argv.slice(process.argv[2] === 'serve' ? 3 : 2);
    const note = action => appendFileSync(events, action+':'+name+':'+process.pid+'\\n');
    const server = createServer((_, response) => response.end(readFileSync(data)));
    server.listen(0,'127.0.0.1', () => {writeFileSync(endpoint,String(server.address().port)); note('start');});
    const stop = () => {note('stop');process.stdin.pause();server.close();server.closeAllConnections();};
    process.on('SIGTERM', stop);
    watchServiceLease(stop);
  `);
  const secret = join(home, "secret");
  if (bridge) await writeFile(secret, "fixture secret");
  for (const unit of [intake, engine]) {
    const args = [service, unit, join(directory, `${unit}.port`), events, data];
    const wrapped = bridge && unit === engine;
    await writeFile(join(directory, `${unit}.json`), JSON.stringify({
      args: [process.execPath, ...(wrapped ? [resolve("src/chat/browser-runtime.ts"), service, "serve", ...args.slice(1)] : args)],
      cwd: home,
      environment: wrapped ? { TOT_CHAT_GATEWAY_SECRET_FILE: secret, TOT_CHAT_GATEWAY_URL: "http://127.0.0.1:1" } : {},
      restart: "on-failure", restartSec: 0.02,
    }));
  }
  const apps = new Set<ReturnType<typeof spawn>>();
  t.after(async () => {
    for (const app of apps) {
      if (app.exitCode === null && app.signalCode === null) {
        const exit = once(app, "exit");
        app.kill("SIGKILL");
        await exit;
      }
    }
    await until(async () => !await readFile(join(directory, "supervisor.sock")).catch((error) =>
      error.code === "ENOENT" ? null : "present"), "fixture supervisor failed to retire").catch(() => {});
    await rm(home, { recursive: true, force: true });
  });
  const launch = async () => {
    const app = spawn(process.execPath, [appScript, bin!, directory], {
      env: { HOME: home, XDG_DATA_HOME: home, PATH: "/usr/bin:/bin" },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    apps.add(app);
    const exit = once(app, "exit");
    const [hello] = await Promise.race([once(app, "message"), exit.then(() => { throw new Error("App owner exited before handshake"); })]);
    return { app, exit, ...hello } as { app: typeof app; exit: Promise<unknown[]>; pid: number; reply: { Ok?: null; Err?: string } };
  };
  const command = async (action: string, unit: string) => {
    const socket = createConnection(join(directory, "supervisor.sock"));
    await once(socket, "connect");
    socket.write(JSON.stringify({ action, unit }) + "\n");
    const [reply] = await once(socket, "data");
    socket.end();
    return JSON.parse(String(reply));
  };
  const pid = async (unit: string) => Number(await readFile(join(directory, `${unit}.pid`), "utf8").catch(() => "0"));
  const url = async (unit: string) => `http://127.0.0.1:${await readFile(join(directory, `${unit}.port`), "utf8")}`;
  const start = async (unit: string) => {
    assert.deepEqual(await command("start", unit), { ok: true, status: "active" });
    await until(async () => url(unit).then(fetch).then((response) => response.ok).catch(() => false), `${unit} did not accept connections`);
    return await pid(unit);
  };
  const log = async () => (await readFile(events, "utf8").catch(() => "")).trim().split("\n");
  return { launch, command, start, pid, url, log, receipt, data, kept, bundle, home };
}

test("Rune's host owner serves multiple clients and retires both services before relaunch", options, async (t) => {
  const f = await fixture(t);
  const first = await f.launch();
  assert.deepEqual(first.reply, { Ok: null });
  const intakePid = await f.start(intake);
  const crashedEngine = await f.start(engine);
  const duplicate = await f.launch();
  assert.deepEqual(duplicate.reply, { Err: "owned" });
  await duplicate.exit;
  const endpoint = await f.url(intake);
  const client = (device: string, url = endpoint) => fetch(url, { headers: { "x-fixture-client": device } });
  for (const response of await Promise.all([client("phone"), client("desktop")]))
    assert.deepEqual(await response.json(), f.kept);

  process.kill(crashedEngine, "SIGKILL");
  const enginePid = await until(async () => {
    const next = await f.pid(engine);
    return next > 1 && next !== crashedEngine && next;
  }, "the engine did not restart");
  await until(async () => f.url(engine).then(fetch).then((response) => response.ok).catch(() => false), "replacement engine not ready");
  assert.equal(await f.pid(intake), intakePid);
  first.app.send("quit");
  assert.deepEqual(await first.exit, [0, null]);
  assert(!(running(first.pid) || running(intakePid) || running(enginePid) || running(crashedEngine)));
  assert.deepEqual((await f.log()).slice(-2), [`stop:${intake}:${intakePid}`, `stop:${engine}:${enginePid}`]);
  for (const device of ["phone", "desktop"]) await assert.rejects(client(device));

  const second = await f.launch();
  const nextIntake = await f.start(intake);
  assert.notEqual(nextIntake, intakePid);
  assert.deepEqual(await (await client("phone", await f.url(intake))).json(), f.kept);
  second.app.send("quit");
  assert.deepEqual(await second.exit, [0, null]);
});

test("killing the desktop drains an admitted update before retiring the host", options, async (t) => {
  const f = await fixture(t);
  const first = await f.launch();
  const pids = [await f.start(intake), await f.start(engine)];
  const admitted = join(f.home, "admitted"), complete = join(f.home, "complete");
  await writeFile(join(f.bundle, "scripts/host-install.ts"), `
    import { writeFileSync, existsSync } from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    writeFileSync(${JSON.stringify(admitted)}, 'admitted');
    while (!existsSync(${JSON.stringify(complete)})) await setTimeout(15);
    writeFileSync(${JSON.stringify(f.receipt)}, ${JSON.stringify(JSON.stringify({ ...f.kept, version: 2 }))});
    console.log(JSON.stringify({origin:${JSON.stringify(f.kept.origin)}}));
  `);
  first.app.send({ Install: { bundle: f.bundle, diagnostic: join(f.home, "installer.log"), stable_return: false } });
  await until(async () => readFile(admitted, "utf8").catch(() => false as const), "install was not admitted");
  first.app.kill("SIGKILL");
  await first.exit;
  try {
    assert(pids.every(running), "the owner cannot tear down an accepted install midway");
    await until(async () => (await f.command("host-owner", intake)).error === "Tot is shutting down.",
      "a draining supervisor still appeared to own the host");
    assert.deepEqual(await f.command("status", intake), {ok: true, status: "active"});
  } finally {
    await writeFile(complete, "complete");
  }
  await until(async () => [first.pid, ...pids].every((pid) => !running(pid)), "hard exit left an orphan process");
  assert.deepEqual(JSON.parse(await readFile(f.data, "utf8")), f.kept);
  assert.equal(JSON.parse(await readFile(f.receipt, "utf8")).version, 2);
  const next = await f.launch();
  assert.deepEqual(next.reply, { Ok: null });
  await f.start(intake);
  next.app.send("quit");
  await next.exit;
});

test("losing the supervisor closes the services' fallback leases", options, async (t) => {
  const f = await fixture(t);
  const owner = await f.launch();
  const pids = [await f.start(intake), await f.start(engine)];
  process.kill(owner.pid, "SIGKILL");
  await owner.exit;
  await until(async () => pids.every((pid) => !running(pid)), "supervisor failure left running services");
  const next = await f.launch();
  assert.deepEqual(next.reply, { Ok: null });
  const pid = await f.start(intake);
  assert(!pids.includes(pid));
  next.app.send("quit");
  await next.exit;
});

test("a crashed browser bridge does not leave its native engine running", options, async (t) => {
  const f = await fixture(t, { bridge: true });
  const owner = await f.launch();
  const wrapper = await f.start(engine);
  const servicePid = async () => Number((await f.log()).findLast((line) => line.startsWith(`start:${engine}:`))?.split(":").at(-1));
  const child = await until(async () => (await servicePid()) || false, "native fixture did not start");
  assert.notEqual(wrapper, child);
  process.kill(wrapper, "SIGKILL");
  const replacement = await until(async () => {
    const pid = await servicePid();
    return pid && pid !== child && pid;
  }, "native engine was not restarted");
  await until(async () => !running(wrapper) && !running(child), "the old native engine did not exit");
  owner.app.send("quit");
  await owner.exit;
  assert(!running(replacement));
});
