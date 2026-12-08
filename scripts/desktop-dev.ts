// Run the native window and the matching Tot host from this checkout. No host installer,
// system service, saved connection, release packaging, or automatic production data import.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { serviceStart, serviceStatus, supervisorSpecText } from "../src/host-service.ts";

type Options = { check: boolean };
export function devOptions(args: string[]): Options {
  if (args.length === 0) return { check: false };
  if (args.length === 1 && args[0] === "--check") return { check: true };
  throw new Error("Usage: npm run desktop:dev -- [--check]");
}

const environmentKeys = new Set([
  "HOME",
  "PATH",
  "LANG",
  "LC_ALL",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
  "XDG_CURRENT_DESKTOP",
  "XDG_SESSION_TYPE",
  "DBUS_SESSION_BUS_ADDRESS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "PNPM_BIN",
]);

export function devEnvironment(root: string, ports: [number, number], inherited = process.env) {
  const environment = Object.fromEntries(
    Object.entries(inherited).filter(([name]) => environmentKeys.has(name)),
  );
  return {
    ...environment,
    TOT_SUPERVISOR: join(root, "supervisor"),
    TOT_PORT: String(ports[0]),
    TOT_CHAT_PORT: String(ports[1]),
    TOT_DATA_DIR: join(root, "host"),
    TOT_RUNE_DEV_DIR: join(root, "client"),
    TOT_RUNE_BROWSER_DATA: join(root, "browser"),
    TMPDIR: join(root, "tmp"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_CACHE_HOME: join(root, "cache"),
    XDG_STATE_HOME: join(root, "state"),
  };
}

async function availablePorts(): Promise<[number, number]> {
  const sockets = [createServer(), createServer()];
  try {
    const ports = await Promise.all(
      sockets.map(async (server) => {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        return (server.address() as { port: number }).port;
      }),
    );
    return [ports[0]!, ports[1]!];
  } finally {
    await Promise.all(
      sockets.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  }
}

async function runDev(options: Options) {
  const root = await realpath(resolve(import.meta.dirname, ".."));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const commit = git("rev-parse", "HEAD");
  if (git("status", "--porcelain"))
    throw new Error(
      "Start from a clean checkout of the PR or main so the matching backend can be verified.",
    );
  // The supervisor uses a Unix socket. macOS's default TMPDIR can exceed its path limit.
  const session = await mkdtemp("/tmp/tot-dev-");
  const env = devEnvironment(session, await availablePorts());
  await Promise.all(
    [
      env.TOT_SUPERVISOR,
      env.TOT_DATA_DIR,
      env.TOT_RUNE_DEV_DIR,
      env.TOT_RUNE_BROWSER_DATA,
      env.TMPDIR,
      env.XDG_CONFIG_HOME,
      env.XDG_DATA_HOME,
      env.XDG_CACHE_HOME,
      env.XDG_STATE_HOME,
    ].map((path) => mkdir(path, { recursive: true, mode: 0o700 })),
  );
  const appTarget = resolve(process.env.TOT_RUNE_TARGET_DIR ?? join(root, "out/rune-dev"));
  const app = join(appTarget, "debug/tot-rune");
  const origin = `http://127.0.0.1:${env.TOT_PORT}`;
  const children = new Set<ChildProcess>();
  const launch = (command: string, args: string[], stdio: ("pipe" | "ignore" | "inherit")[]) => {
    const child = spawn(command, args, {
      cwd: root,
      env:
        command === "cargo"
          ? { ...env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" }
          : env,
      stdio,
    });
    children.add(child);
    const completion = new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
    void completion.catch(() => {});
    void completion.finally(() => children.delete(child)).catch(() => {});
    return { child, completion };
  };
  const stop = () => {
    for (const child of children) {
      // EOF tells the native supervisor to stop its own processes gracefully.
      if (child.spawnargs.includes("--host-supervisor")) child.stdin?.end();
      else child.kill();
    }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const artifactFile = join(root, "out/tot-chat-artifact.json");
    const artifact = await readFile(artifactFile, "utf8").then(JSON.parse, () => null);
    const matching =
      artifact?.sourceCommit === commit &&
      !artifact.sourceDirty &&
      artifact.platform === process.platform &&
      artifact.arch === process.arch;
    const tasks = [
      launch(
        "cargo",
        [
          "build",
          "--locked",
          "--manifest-path",
          "apps/rune/Cargo.toml",
          "--target-dir",
          appTarget,
          "--bin",
          "tot-rune",
        ],
        ["inherit", "inherit", "inherit"],
      ).completion,
      ...(matching
        ? []
        : [
            launch(
              process.execPath,
              ["scripts/tot-chat-build.ts"],
              ["inherit", "inherit", "inherit"],
            ).completion,
          ]),
    ];
    if ((await Promise.all(tasks)).some((code) => code !== 0))
      throw new Error("The Tot development build failed.");
    if (git("rev-parse", "HEAD") !== commit || git("status", "--porcelain"))
      throw new Error(
        "The checkout changed during the dev build. Run again from the intended revision.",
      );
    const supervisor = launch(
      app,
      ["--host-supervisor", env.TOT_SUPERVISOR],
      ["pipe", "ignore", "inherit"],
    );
    const hostEnvironment = Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    await writeFile(
      join(env.TOT_SUPERVISOR, "tot-local.service.json"),
      supervisorSpecText({
        args: [process.execPath, join(root, "src/server.ts")],
        cwd: root,
        environment: hostEnvironment,
        restart: "no",
        restartSec: 0,
      }),
      { mode: 0o600 },
    );
    const deadline = Date.now() + 12_000;
    for (;;) {
      if (supervisor.child.exitCode !== null) throw new Error("The development supervisor exited.");
      try {
        await serviceStart("tot-local.service", env.TOT_SUPERVISOR);
        break;
      } catch (error) {
        if (Date.now() >= deadline) throw error;
        await delay(100);
      }
    }
    const readHost = async () => {
      for (let attempt = 0; attempt < 45; attempt++) {
        const response = await fetch(`${origin}/api/machines?identity=1`, {
          signal: AbortSignal.timeout(1000),
        }).catch(() => null);
        if (response?.ok) {
          const identity = (await response.json()) as {
            instanceId?: string;
            host?: { sourceCommit?: string };
          };
          if (
            identity.instanceId &&
            identity.host?.sourceCommit === commit &&
            (await serviceStatus("tot-local.service", env.TOT_SUPERVISOR)) === "active"
          )
            return identity.instanceId;
        }
        await delay(250);
      }
      throw new Error(
        `The dev host did not start. See ${join(env.TOT_SUPERVISOR, "tot-local.service.log")}.`,
      );
    };
    const instanceId = await readHost();
    // With a fresh database, setup registers only the backend in this private supervisor.
    const setup = await fetch(`${origin}/api/chat/setup`, {
      method: "POST",
      headers: { origin, "x-tot-request": "1", "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(85_000),
    });
    if (!setup.ok) {
      const data = await setup.json().catch(() => ({}));
      throw new Error(
        `Dev backend setup failed: ${typeof data.error === "string" ? data.error : setup.status}`,
      );
    }
    console.log(
      `Tot Development ${commit.slice(0, 8)} is ready at ${origin}\nIsolated state: ${session}`,
    );
    if (options.check) {
      supervisor.child.stdin?.end();
      if ((await supervisor.completion) !== 0)
        throw new Error("The dev supervisor did not shut down cleanly.");
      return;
    }
    const client = launch(app, ["--connection-stdin"], ["pipe", "inherit", "inherit"]);
    client.child.stdin?.end(
      JSON.stringify({
        endpoint: origin,
        instanceId,
        localInstanceId: instanceId,
        desktopNavigation: true,
      }),
    );
    if ((await client.completion) !== 0) throw new Error("The dev window exited unsuccessfully.");
    supervisor.child.stdin?.end();
    await supervisor.completion;
  } finally {
    stop();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

if (import.meta.main) await runDev(devOptions(process.argv.slice(2)));
