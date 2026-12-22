import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { execFile, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { verifyBloodTools } from "./blood-tools.ts";
import { withSmokeScratch } from "./smoke-scratch.ts";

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
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(
        `Packaged process exited before becoming ready: ${child.signalCode ?? child.exitCode}`,
      );
    try {
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(500) });
      if (response.ok) return await response.json();
      await response.body?.cancel();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Packaged host readiness timed out: ${url}`);
}
await withSmokeScratch(async (temporary, start) => {
  const port = await freePort();
  const backendPort = await freePort();
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(TOT_|T3_|T3CODE_|ELECTRON_RUN_AS_NODE)/.test(key),
    ),
  );
  verifyBloodTools(join(host, "bin/blood"));
  const node = join(host, "bin/node");
  const backend = start(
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
  const descriptor = await wait(
    `http://127.0.0.1:${backendPort}/.well-known/t3/environment`,
    backend,
  );
  if (!descriptor.environmentId || descriptor.orchestrationProtocolVersion !== 2)
    throw new Error("The packaged native backend is not usable.");
  const server = start(node, [join(host, "src/server.js")], {
    cwd: host,
    env: {
      ...environment,
      TOT_PORT: String(port),
      TOT_DATA_DIR: join(temporary, "state"),
      TOT_HOST_RELEASE: "1",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const machine = await wait(`http://127.0.0.1:${port}/api/machines`, server);
  if (
    !machine.instanceId ||
    machine.host.version !== artifact.version ||
    machine.host.platform !== process.platform
  )
    throw new Error("The packaged Tot host identity is incorrect.");
  const origin = `http://127.0.0.1:${port}`;
  const rootPage = await fetch(origin + "/", { redirect: "error" });
  if (
    !rootPage.ok ||
    !(rootPage.headers.get("content-type") ?? "").startsWith("text/plain") ||
    !(await rootPage.text()).includes("Open Tot on your desktop or iPhone")
  )
    throw new Error("The packaged host does not direct users to native Tot.");
  for (const retired of [
    "/index.html",
    "/manifest.webmanifest",
    "/push-worker.js",
    "/code/environment/conversation",
    "/code/assets/retired.js",
  ]) {
    const response = await fetch(origin + retired, { redirect: "manual" });
    if (response.status !== 404)
      throw new Error(`The packaged host still serves the retired path ${retired}.`);
    await response.body?.cancel();
  }
  for (const viewer of ["/office.html", "/pdf-preview.html", "/?pdf-preview"]) {
    const response = await fetch(origin + viewer, { redirect: "error" });
    if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("text/html"))
      throw new Error(`The packaged host cannot serve document viewer ${viewer}.`);
    await response.body?.cancel();
  }

  // Smoke-check the packaged native Rune entry directly (no Electron runtime).
  const help = await exec(executable, ["--help"], {
    env: { ...environment, HOME: temporary },
    timeout: 15000,
  });
  if (!help.stdout.includes("Usage: tot-rune"))
    throw new Error("The packaged native Tot executable did not answer --help.");
  const version = await exec(executable, ["--version"], {
    env: { ...environment, HOME: temporary },
    timeout: 15000,
  });
  if (version.stdout.trim() !== `tot-rune ${artifact.version}`)
    throw new Error("The packaged native Tot executable reported a different version.");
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
    const appImage = start(artifact.appImage, ["--help"], {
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
    appImage.stdout!.on("data", (chunk: Buffer) => {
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
      const first = await exec(node, [join(host, "scripts/host-install.js")], {
        env,
        timeout: 180000,
        maxBuffer: 1024 * 1024,
      });
      const installed = JSON.parse(first.stdout.trim().split("\n").at(-1)!);
      if (installed.version !== artifact.version || !installed.instanceId || installed.reusedState)
        throw new Error("Fresh Mac host installation did not initialize its own instance.");
      const second = await exec(node, [join(host, "scripts/host-install.js")], {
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
});
