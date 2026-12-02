import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";

const exec = promisify(execFile);

const target = process.argv[2];
const local = process.argv[3] === "--local";
if (local && process.env.GITHUB_ACTIONS === "true")
  throw new Error("The local smoke mode cannot replace the CI installation gate.");
const root = resolve(import.meta.dirname, "..");
const artifact = JSON.parse(
  await readFile(join(root, `out/desktop-artifact-${target}.json`), "utf8"),
);
const host =
  target === "darwin-arm64"
    ? join(artifact.bundle, "Contents/Resources/app/host")
    : join(artifact.path, "resources/app/host");
const executable =
  target === "darwin-arm64"
    ? join(artifact.bundle, "Contents/MacOS/tot")
    : join(artifact.path, "tot");
const temporary = await mkdtemp(join(tmpdir(), "tot-release-smoke-"));
const children: ChildProcess[] = [];
const freePort = async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No smoke-test listener.");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
};
async function wait(url: string, child: ChildProcess) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null)
      throw new Error(`Packaged process exited before becoming ready: ${child.exitCode}`);
    try {
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(500) });
      if (response.ok) return await response.json();
      await response.body?.cancel();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Packaged host readiness timed out: ${url}`);
}
try {
  const port = await freePort();
  const backendPort = await freePort();
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(TOT_|T3_|T3CODE_|ELECTRON_RUN_AS_NODE)/.test(key),
    ),
  );
  const node = join(host, "bin/node");
  if (target === "linux-x64") {
    const cwd = join(temporary, "foundry-project");
    await mkdir(cwd);
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        scripts: { presmoke: "echo foundry-pre", smoke: "echo foundry-ready" },
      }),
    );
    const { stdout } = await exec(
      node,
      [join(host, "lib/node_modules/npm/bin/npm-cli.js"), "--offline", "run", "smoke"],
      { cwd, env: { HOME: temporary, PATH: join(host, "bin") + ":/usr/bin:/bin" } },
    );
    if (!/^foundry-pre$/m.test(stdout) || !/^foundry-ready$/m.test(stdout))
      throw new Error("Packaged npm did not run the project's declared scripts.");
  }
  const backend = spawn(
    node,
    [
      join(host, "runtime/tot-chat/dist/bin.mjs"),
      "serve",
      "--base-dir",
      join(temporary, "native"),
      "--host",
      "127.0.0.1",
      "--port",
      String(backendPort),
    ],
    { env: environment, stdio: ["ignore", "ignore", "inherit"] },
  );
  children.push(backend);
  const descriptor = await wait(
    `http://127.0.0.1:${backendPort}/.well-known/t3/environment`,
    backend,
  );
  if (!descriptor.environmentId || descriptor.orchestrationProtocolVersion !== 2)
    throw new Error("The packaged native backend is not usable.");
  const server = spawn(node, [join(host, "src/server.ts")], {
    cwd: host,
    env: {
      ...environment,
      TOT_PORT: String(port),
      TOT_DATA_DIR: join(temporary, "state"),
      TOT_HOST_RELEASE: "1",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  children.push(server);
  const machine = await wait(`http://127.0.0.1:${port}/api/machines`, server);
  if (
    !machine.instanceId ||
    machine.host.version !== artifact.version ||
    machine.host.platform !== process.platform
  )
    throw new Error("The packaged Tot host identity is incorrect.");
  const response = await fetch(`http://127.0.0.1:${port}/manifest.webmanifest`);
  if (!response.ok || (await response.json()).display !== "standalone")
    throw new Error("The release has no usable phone/PWA manifest.");
  const legacy = await fetch(`http://127.0.0.1:${port}/code/environment/conversation`, {
    redirect: "manual",
  });
  if (legacy.status !== 303 || legacy.headers.get("location") !== "/")
    throw new Error("Old conversation links do not return to Tot.");
  if ((await fetch(`http://127.0.0.1:${port}/code/assets/retired.js`)).status !== 404)
    throw new Error("Retired chat client chunks must stay unavailable.");

  // Smoke-check the packaged native Rune entry directly (no Electron runtime).
  const help = await exec(executable, ["--help"], {
    env: { ...environment, HOME: temporary },
    timeout: 15000,
  });
  if (!help.stdout.includes("Usage: tot-rune"))
    throw new Error("The packaged native Tot executable did not answer --help.");
  let refusedPairingArg = false;
  try {
    await exec(executable, ["https://host.ts.net/#tot-pair=%7B%7D"], {
      env: { ...environment, HOME: temporary },
      timeout: 15000,
    });
  } catch (error) {
    const stderr =
      error && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
    refusedPairingArg = stderr.includes("never go on the command line");
  }
  if (!refusedPairingArg)
    throw new Error("The packaged native Tot executable did not refuse pairing links on argv.");
  if (target === "linux-x64" && typeof artifact.appImage === "string") {
    const appImageTmp = join(temporary, "appimage-tmp");
    await mkdir(appImageTmp, { recursive: true });
    const appImage = spawn(artifact.appImage, ["--help"], {
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...environment,
        HOME: temporary,
        TMPDIR: appImageTmp,
        APPIMAGE_EXTRACT_AND_RUN: "1",
      },
      timeout: 30000,
    });
    // Extract-and-run prints each unpacked path. Check the help text as it streams.
    const expected = "Usage: tot-rune";
    let previous = "";
    let sawHelp = false;
    appImage.stdout.on("data", (chunk: Buffer) => {
      const text = previous + chunk.toString();
      sawHelp ||= text.includes(expected);
      previous = text.slice(1 - expected.length);
    });
    const [code] = await once(appImage, "close");
    if (code !== 0 || !sawHelp)
      throw new Error("The packaged Linux AppImage did not launch the native Tot executable.");
  }

  // launchd labels share the logged-in user's domain even with an isolated HOME.
  // Local verification must never replace or stop an installed hosting app's services.
  if (process.platform === "darwin" && !local) {
    console.log("Checking fresh Mac host installation and reopening.");
    // Only the disposable Mac runner uses these separate state and LaunchAgent files. The home stays
    // short because the host's private Unix sockets must fit macOS's 104-byte socket path limit.
    const home = await mkdtemp("/tmp/tot-host-");
    const env = { ...environment, HOME: home, PATH: process.env.PATH };
    const cleanup = `const {serviceStop}=await import(${JSON.stringify(new URL("../src/host-service.ts", import.meta.url).href)}); await serviceStop('tot-local.service'); await serviceStop('tot-chat.service');`;
    try {
      const first = await exec(node, [join(host, "scripts/host-install.ts")], {
        env,
        timeout: 180000,
        maxBuffer: 1024 * 1024,
      });
      const installed = JSON.parse(first.stdout.trim().split("\n").at(-1)!);
      if (installed.version !== artifact.version || !installed.instanceId || installed.reusedState)
        throw new Error("Fresh Mac host installation did not initialize its own instance.");
      const second = await exec(node, [join(host, "scripts/host-install.ts")], {
        env,
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      });
      const reused = JSON.parse(second.stdout.trim().split("\n").at(-1)!);
      const live = await (await fetch(`${reused.origin}/api/machines`)).json();
      if (!reused.reusedState || live.instanceId !== installed.instanceId)
        throw new Error("Mac host reopening did not retain the existing instance.");
      console.log(
        "Mac LaunchAgent installation and reopening retained the same isolated host instance.",
      );
    } catch (error) {
      // The isolated home is deleted below, so its service logs are the only startup evidence.
      const state = join(home, "Library/Application Support/tot-host");
      for (const log of [join(state, "host.log"), join(state, "state/chat/backend.log")]) {
        const text = await readFile(log, "utf8").catch(() => null);
        console.error(`--- ${log} ---\n${text === null ? "(absent)" : text.slice(-8000)}`);
      }
      throw error;
    } finally {
      try {
        await exec(node, ["--input-type=module", "-e", cleanup], { env, timeout: 30000 });
      } finally {
        await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    }
  }
  console.log(
    `Packaged ${target} native Tot client, host and backend started with isolated state; no Electron runtime, provider turn or external connection was created.`,
  );
} finally {
  for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
  await Promise.all(
    children.map(async (child) => {
      if (child.exitCode !== null) return;
      const force = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await once(child, "exit");
      } finally {
        clearTimeout(force);
      }
    }),
  );
  await rm(temporary, { recursive: true, force: true });
}
