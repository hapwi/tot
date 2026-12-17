// Run the native window and the matching Tot host from this checkout. No host installer,
// system service, saved connection, release packaging, or automatic production data import.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { serviceStart, serviceStatus, supervisorSpecText } from "../src/host-service.ts";
import { documentViewerEntries } from "./client-build-source.ts";

type Options =
  | { mode: "local" | "check" }
  | { mode: "host"; mac?: string }
  | { mode: "connect"; port: number; instanceId: string };

export function devOptions(args: string[]): Options {
  if (args.length === 0) return { mode: "local" };
  if (args.length === 1 && args[0] === "--check") return { mode: "check" };
  if (args[0] === "--host-only") {
    if (args.length === 1) return { mode: "host" };
    if (args.length === 3 && args[1] === "--mac" && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(args[2]!))
      return { mode: "host", mac: args[2] };
  }
  if (args.length === 3 && args[0] === "--connect") {
    const port = Number(args[1]);
    const instanceId = args[2]!;
    if (
      /^[0-9]+$/.test(args[1]!) &&
      port >= 1024 &&
      port <= 65535 &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(instanceId)
    )
      return { mode: "connect", port, instanceId };
  }
  throw new Error(
    "Usage: vp run desktop:dev [--check | --host-only [--mac SSH_ALIAS] | --connect PORT INSTANCE_ID]",
  );
}

// Local requests use the verified origin. A paired instance header would ask
// the server to authenticate a remote device without providing its credential.
export function localConnection(origin: string, instanceId: string) {
  return { endpoint: origin, localInstanceId: instanceId, desktopNavigation: true };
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
    TOT_DEV_HOST: "1",
    TOT_RUNE_DEV_BROWSER_CHECK: `http://127.0.0.1:${ports[0]}/dev/browser-check`,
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
  const ports =
    options.mode === "connect" ? ([options.port, 0] as [number, number]) : await availablePorts();
  const env = devEnvironment(session, ports);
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
  const appTarget = resolve(
    process.env.TOT_RUNE_TARGET_DIR ?? process.env.CARGO_TARGET_DIR ?? join(root, "apps/rune/target"),
  );
  const app = join(appTarget, "debug/tot-rune");
  const origin = `http://127.0.0.1:${env.TOT_PORT}`;
  const children = new Set<ChildProcess>();
  const launch = (
    command: string,
    args: string[],
    stdio: ("pipe" | "ignore" | "inherit")[],
    overrides: NodeJS.ProcessEnv = {},
  ) => {
    const child = spawn(command, args, {
      cwd: root,
      env: { ...env, ...overrides },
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
  const openWindow = async (instanceId: string) => {
    const client = launch(app, ["--connection-stdin"], ["pipe", "inherit", "inherit"]);
    client.child.stdin?.end(JSON.stringify(localConnection(origin, instanceId)));
    if ((await client.completion) !== 0) throw new Error("The dev window exited unsuccessfully.");
  };
  const identityAtOrigin = async () => {
    const response = await fetch(`${origin}/api/machines?identity=1`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) throw new Error("The development host did not respond.");
    return (await response.json()) as {
      instanceId?: string;
      host?: { sourceCommit?: string };
      chatEnvironmentId?: string;
    };
  };
  try {
    const artifactFile = join(root, "out/tot-chat-artifact.json");
    const artifact = await readFile(artifactFile, "utf8").then(JSON.parse, () => null);
    const matching =
      artifact?.sourceCommit === commit &&
      !artifact.sourceDirty &&
      artifact.platform === process.platform &&
      artifact.arch === process.arch;
    const viewerBuild = await readFile(join(root, "dist/tot-client-build.json"), "utf8")
      .then(JSON.parse)
      .catch(() => null);
    const matchingViewers =
      viewerBuild?.sourceCommit === commit &&
      viewerBuild.sourceDirty === false &&
      viewerBuild.hosted === false &&
      documentViewerEntries.every((name) => typeof viewerBuild.files?.[name] === "string");
    const managerConfig = {
      XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
    };
    const tasks = [
      ...(matchingViewers || options.mode === "connect"
        ? []
        : [
            launch("vp", ["run", "build"], ["inherit", "inherit", "inherit"], managerConfig)
              .completion,
          ]),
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
      ...(matching || options.mode === "connect"
        ? []
        : [
            // Vite+ reads its package-manager setup from the user's config, not the dev state.
            launch(
              process.execPath,
              ["scripts/tot-chat-build.ts"],
              ["inherit", "inherit", "inherit"],
              managerConfig,
            ).completion,
          ]),
    ];
    if ((await Promise.all(tasks)).some((code) => code !== 0))
      throw new Error("The Tot development build failed.");
    if (git("rev-parse", "HEAD") !== commit || git("status", "--porcelain"))
      throw new Error(
        "The checkout changed during the dev build. Run again from the intended revision.",
      );
    if (options.mode === "connect") {
      const identity = await identityAtOrigin();
      if (
        identity.instanceId !== options.instanceId ||
        identity.host?.sourceCommit !== commit ||
        !identity.chatEnvironmentId
      )
        throw new Error(
          "The forwarded host is not the prepared Tot Development instance for this revision.",
        );
      console.log(
        `Tot Development ${commit.slice(0, 8)} is connected to ${origin}\nIsolated client state: ${session}`,
      );
      await openWindow(options.instanceId);
      return;
    }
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
        const identity = await identityAtOrigin().catch(() => null);
        if (
          identity?.instanceId &&
          identity.host?.sourceCommit === commit &&
          (await serviceStatus("tot-local.service", env.TOT_SUPERVISOR)) === "active"
        )
          return identity.instanceId;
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
    if (options.mode === "check") {
      supervisor.child.stdin?.end();
      if ((await supervisor.completion) !== 0)
        throw new Error("The dev supervisor did not shut down cleanly.");
      return;
    }
    if (options.mode === "host") {
      if (options.mac) {
        // Bind only the Mac's loopback address. Keep the same port so origin
        // checks and the browser WebSocket use the exact dev host origin.
        const port = Number(env.TOT_PORT);
        const forward = launch(
          "ssh",
          [
            "-NT",
            "-o",
            "BatchMode=yes",
            "-o",
            "ExitOnForwardFailure=yes",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
            "-R",
            `127.0.0.1:${port}:127.0.0.1:${port}`,
            options.mac,
          ],
          ["ignore", "ignore", "inherit"],
        );
        console.log(`Mac: vp run desktop:dev --connect ${port} ${instanceId}`);
        const exit = await Promise.race([forward.completion, supervisor.completion]);
        if (exit !== 0) throw new Error("The dev host or its SSH connection stopped.");
      } else {
        console.log(`Dev connection: --connect ${env.TOT_PORT} ${instanceId}`);
        await supervisor.completion;
      }
      return;
    }
    await openWindow(instanceId);
    supervisor.child.stdin?.end();
    await supervisor.completion;
  } finally {
    stop();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

if (import.meta.main) await runDev(devOptions(process.argv.slice(2)));
