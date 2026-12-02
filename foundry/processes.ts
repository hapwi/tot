import { spawn } from "node:child_process";
import { createServer, connect, type Server, type Socket } from "node:net";
import { createInterface } from "node:readline";
import { mkdirSync, mkdtempSync, existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { previewDependencyModules, sandboxToolchainArgs } from "./toolchain-runtime.ts";
type Service = {
  owner: string;
  name: string;
  id: string;
  command: string;
  port: number | null;
  url: string;
  state: "starting" | "started" | "running" | "stopped";
  output: string;
  exit: number | string | null;
  listener?: Server;
  sockets: Set<Socket>;
};
type Runtime = ReturnType<typeof createRuntime>;
const runtimes = new Map<string, Runtime>();
const history = new Map<string, Map<string, Service>>();
type PrivateListener = { ip: string; hostname: string; reservedPorts: Set<string> };
let privateListenerAddress: (() => Promise<PrivateListener | null>) | undefined;
export function configurePreviewNetwork(resolveAddress: () => Promise<PrivateListener | null>) {
  privateListenerAddress = resolveAddress;
}
const terminalListeners = new Set<() => void>();
export function watchPreviewTerminals(listener: () => void) {
  terminalListeners.add(listener);
  return () => terminalListeners.delete(listener);
}
function terminalsChanged() {
  for (const listener of terminalListeners) listener();
}
export function previewTerminals() {
  return [...runtimes].flatMap(([cwd, runtime]) =>
    [...runtime.jobs.values()].filter((s) => s.state !== "stopped").map((s) => ({
      terminalId: "foundry:" + s.id,
      threadId: s.owner,
      name: s.name,
      cwd,
      status: s.state === "starting" ? "starting" : "running",
      exitCode: null,
    })),
  );
}
export function stopPreviewTerminal(threadId: unknown, terminalId: unknown) {
  const row = previewTerminals().find((r) => r.threadId === threadId && r.terminalId === terminalId);
  if (!row) throw new Error("The selected Foundry service is no longer running.");
  stopPreviewServer(row.cwd, row.name);
  return { closed: true };
}
const publicState = (s: Service) => ({
  name: s.name,
  url: s.url,
  command: s.command,
  port: s.port,
  state: s.state,
  output: s.output,
  exit: s.exit,
});
export function previewServices(path: string) {
  return [...(history.get(path)?.values() ?? [])].map(publicState);
}
export function previewServerStatus(path: string) {
  const services = previewServices(path);
  return (
    services.find((s) => s.name === "script:dev" && s.state === "running") ??
    services.find((s) => s.port && s.state === "running") ??
    services.at(-1) ??
    null
  );
}
function closeRelay(s: Service) {
  s.listener?.close();
  for (const socket of s.sockets) socket.destroy();
  s.state = "stopped";
}
function createRuntime(path: string, source: string) {
  if (process.platform !== "linux" || !existsSync("/usr/bin/bwrap"))
    throw new Error(
      "Managed project commands require Linux with bubblewrap. Use the preview folder for independent local review.",
    );
  // Mount distribution tools and the installed project dependencies read-only. Writable caches,
  // the process table, loopback and HOME belong exclusively to this preview.
  mkdirSync(join(path, "node_modules"), { recursive: true });
  const system = ["/usr", "/bin", "/sbin", "/lib", "/lib64"]
    .filter(existsSync)
    .flatMap((p) => ["--ro-bind", realpathSync(p), p]);
  const runtimeModules = previewDependencyModules(path, source);
  const toolchain = sandboxToolchainArgs(path, {
    hasProjectModules: true,
    includeAllInstalledManagers: true,
  });
  const runner = fileURLToPath(new URL("./preview-runner.cjs", import.meta.url));
  // Only the close handler removes the relay folder, so nothing may throw between here and spawn.
  const root = mkdtempSync(join(tmpdir(), "tot-relay-"));
  const dir = join(root, "sockets");
  const hosts = join(root, "hosts");
  try {
    mkdirSync(dir);
    writeFileSync(hosts, "127.0.0.1 localhost\n", { mode: 0o600 });
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  const child = spawn(
    "/usr/bin/bwrap",
    [
      "--die-with-parent",
      "--new-session",
      "--unshare-all",
      "--clearenv",
      ...system,
      "--ro-bind",
      hosts,
      "/etc/hosts",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
      ...toolchain.mountArgs,
      "--bind",
      dir,
      "/relay",
      "--ro-bind",
      path,
      "/project",
      "--tmpfs",
      "/project/node_modules",
      ...(runtimeModules ? ["--ro-bind", runtimeModules, "/runtime/node_modules"] : []),
      "--ro-bind",
      runner,
      "/tools/runner.cjs",
      "--chdir",
      "/project",
      ...toolchain.envArgs,
      "--",
      "/tools/node",
      "/tools/runner.cjs",
    ],
    { env: { PATH: "/usr/bin:/bin" }, stdio: ["pipe", "ignore", "pipe", "pipe"] },
  );
  const jobs = new Map<string, Service>();
  const terminate = () => {
    for (const job of jobs.values()) closeRelay(job);
    if (runtimes.get(path)?.child === child) runtimes.delete(path);
    terminalsChanged();
    rmSync(root, { recursive: true, force: true });
  };
  child.once("error", terminate);
  child.once("close", terminate);
  child.stdin!.on("error", () => {});
  child.stderr!.on("data", (chunk) => {
    for (const s of jobs.values()) s.output = (s.output + chunk).slice(-3000);
  });
  createInterface({ input: child.stdio[3] as NodeJS.ReadableStream }).on("line", (line) => {
    const { id, event, value } = JSON.parse(line),
      s = jobs.get(id);
    if (!s) return;
    if (event === "output") s.output = (s.output + value).slice(-3000);
    if (event === "started" && !s.port) s.state = "started";
    if (event === "exit") {
      s.exit = value;
      closeRelay(s);
      jobs.delete(id);
      terminalsChanged();
      if (!jobs.size) child.stdin!.end();
    }
  });
  return { dir, child, jobs };
}
export function stopPreviewServer(path: string, name?: string) {
  const r = runtimes.get(path);
  if (!r) return;
  for (const s of r.jobs.values())
    if (!name || s.name === name) {
      r.child.stdin!.write(JSON.stringify({ action: "stop", id: s.id }) + "\n");
    }
}
export async function startPreviewServer(
  path: string,
  source: string,
  command: string,
  port: number | null,
  name: string,
  owner: string,
) {
  if (
    !command.trim() ||
    command.length > 8192 ||
    (port !== null && (!Number.isSafeInteger(port) || port < 1024 || port > 65535))
  )
    throw new Error("Choose a project command and its local HTTP port, or a background process.");
  const privateListener = port ? await privateListenerAddress?.() : null;
  const listenHost = privateListener?.ip ?? "127.0.0.1";
  let r = runtimes.get(path);
  if (!r || r.child.stdin!.writableEnded) {
    r = createRuntime(path, source);
    runtimes.set(path, r);
  }
  if ([...r.jobs.values()].some((s) => s.name === name || (port !== null && s.port === port)))
    throw new Error("This command or port is already running in the preview.");
  const s: Service = {
    name,
    owner,
    command,
    port,
    url: "",
    id: randomUUID(),
    state: "starting",
    output: "",
    exit: null,
    sockets: new Set(),
  };
  r.jobs.set(s.id, s);
  const saved = history.get(path) ?? new Map();
  saved.set(name, s);
  history.set(path, saved);
  terminalsChanged();
  try {
    if (port) {
      const relay = join(r.dir, s.id),
        listener = createServer((local) => {
          s.sockets.add(local);
          const dest = connect(relay);
          local.on("error", () => dest.destroy());
          dest.on("error", () => local.destroy());
          local.on("close", () => {
            s.sockets.delete(local);
            dest.destroy();
          });
          local.pipe(dest).pipe(local);
        });
      s.listener = listener;
      const listen = (number: number) => new Promise<void>((ok, bad) => {
        listener.once("error", bad);
        listener.listen(number, listenHost, () => {
          listener.off("error", bad);
          ok();
        });
      });
      const preferred = privateListener && !privateListener.reservedPorts.has(String(port)) ? port : 0;
      try {
        await listen(preferred);
      } catch (error) {
        if (!preferred || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
        await listen(0);
      }
      const address = listener.address();
      if (!address || typeof address === "string") throw new Error("Preview listener unavailable.");
      s.url = "http://" + (privateListener?.hostname ?? address.address) + ":" + address.port;
    }
    r.child.stdin!.write(JSON.stringify({ action: "start", id: s.id, command, port, hostname: privateListener?.hostname }) + "\n");
    for (let i = 0; i < 75 && s.state === "starting"; i++) {
      if (port)
        try {
          const response = await fetch(s.url, {
            signal: AbortSignal.timeout(450),
            redirect: "manual",
          });
          await response.body?.cancel();
          if (response.ok || (response.status >= 300 && response.status < 400)) {
            s.state = "running";
            break;
          }
        } catch {}
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (s.state !== "running" && s.state !== "started")
      throw new Error(s.output.trim() || "Command exited or did not respond on the selected port.");
    terminalsChanged();
    return publicState(s);
  } catch (error) {
    stopPreviewServer(path, name);
    throw error;
  }
}
