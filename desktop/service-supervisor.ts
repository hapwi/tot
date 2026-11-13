import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:net";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  SUPERVISOR_SOCKET,
  supervisorSpec,
  type SupervisorReply,
  type SupervisorRequest,
  type SupervisorSpec,
} from "../src/host-service.ts";

const MAX_LOG = 10 * 1024 * 1024;
const STABLE_MS = 60_000;
const MAX_RESTART_MS = 10_000;

type Running = {
  child: ChildProcess;
  exited: Promise<void>;
  stopping: boolean;
  startedAt: number;
};

/**
 * Runs Tot's server and engine as children of the app, in place of systemd or launchd.
 * Processes in the Tot tree reach it through `TOT_SUPERVISOR`, the directory holding the socket,
 * each service's spec, pid file and log.
 */
export class ServiceSupervisor {
  readonly directory: string;
  private running = new Map<string, Running>();
  private restarts = new Map<string, { timer: NodeJS.Timeout; attempt: number }>();
  private attempts = new Map<string, number>();
  private server: Server | null = null;
  private closed = false;
  private graceMs: number;
  constructor(directory: string, options: { graceMs?: number } = {}) {
    this.directory = directory;
    this.graceMs = options.graceMs ?? 30_000;
  }

  async listen() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const socket = join(this.directory, SUPERVISOR_SOCKET);
    await rm(socket, { force: true });
    const server = createServer((connection) => {
      let buffer = "";
      connection.setEncoding("utf8");
      connection.on("data", (chunk) => {
        buffer += chunk;
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          void this.handle(line).then((reply) => {
            if (!connection.destroyed) connection.write(JSON.stringify(reply) + "\n");
          });
        }
      });
      connection.on("error", () => {});
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, () => resolve());
    });
    await chmod(socket, 0o600);
    this.server = server;
  }

  private async handle(line: string): Promise<SupervisorReply> {
    try {
      const request = JSON.parse(line) as SupervisorRequest;
      if (request.action === "start") await this.start(request.unit);
      else if (request.action === "stop") await this.stop(request.unit);
      else if (request.action !== "status") throw new Error("Unknown supervisor action.");
      return { ok: true, status: this.status(request.unit) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  status(unit: string) {
    return this.running.has(unit) ? ("active" as const) : ("inactive" as const);
  }

  async start(unit: string) {
    if (this.closed) throw new Error("Tot is shutting down.");
    const pending = this.restarts.get(unit);
    if (pending) {
      clearTimeout(pending.timer);
      this.restarts.delete(unit);
    }
    if (this.running.has(unit)) return;
    const spec = supervisorSpec(
      JSON.parse(await readFile(join(this.directory, `${unit}.json`), "utf8")),
    );
    await this.stopStale(unit, spec);
    this.launch(unit, spec);
  }

  private async log(unit: string) {
    const path = join(this.directory, `${unit}.log`);
    const size = await stat(path).then(
      (info) => info.size,
      () => 0,
    );
    if (size > MAX_LOG) await rename(path, `${path}.1`).catch(() => {});
    return createWriteStream(path, { flags: "a", mode: 0o600 });
  }

  /** A crashed app can leave its children running; stop the one this unit recorded. */
  private async stopStale(unit: string, spec: SupervisorSpec) {
    const pidFile = join(this.directory, `${unit}.pid`);
    const pid = Number(await readFile(pidFile, "utf8").catch(() => ""));
    if (!Number.isSafeInteger(pid) || pid <= 1) return;
    const command = await processCommand(pid);
    // A launcher may exec into another program, so match the arguments it passes on.
    const identity = spec.args.length > 1 ? spec.args.slice(1) : spec.args;
    if (command === null || !identity.every((arg) => command.includes(arg))) return;
    process.kill(pid, "SIGTERM");
    for (let waited = 0; waited < this.graceMs; waited += 100) {
      if ((await processCommand(pid)) === null) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }

  private launch(unit: string, spec: SupervisorSpec) {
    // UMask=0077 as the systemd units had: everything Tot writes stays private to the user.
    const child = spawn("/bin/sh", ["-c", 'umask 077; exec "$0" "$@"', ...spec.args], {
      cwd: spec.cwd,
      env: spec.environment,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const entry: Running = {
      child,
      stopping: false,
      startedAt: Date.now(),
      exited: new Promise((resolve) => child.once("close", () => resolve())),
    };
    this.running.set(unit, entry);
    void this.log(unit).then((stream) => {
      child.stdout?.pipe(stream, { end: false });
      child.stderr?.pipe(stream, { end: false });
      void entry.exited.then(() => stream.end());
    });
    child.once("spawn", () => {
      if (child.pid)
        void writeFile(join(this.directory, `${unit}.pid`), String(child.pid), { mode: 0o600 });
    });
    child.once("error", () => {});
    void entry.exited.then(() => {
      if (this.running.get(unit) !== entry) return;
      this.running.delete(unit);
      void rm(join(this.directory, `${unit}.pid`), { force: true });
      const failed = child.exitCode !== 0;
      if (entry.stopping || this.closed || !failed || spec.restart === "no") return;
      // Restart=on-failure with backoff; a run that stayed up resets the backoff.
      const attempt = Date.now() - entry.startedAt > STABLE_MS ? 0 : (this.attempts.get(unit) ?? 0);
      this.attempts.set(unit, attempt + 1);
      const delay = Math.min(spec.restartSec * 1000 * 2 ** attempt, MAX_RESTART_MS);
      const timer = setTimeout(() => {
        this.restarts.delete(unit);
        if (!this.closed && !this.running.has(unit)) this.launch(unit, spec);
      }, delay);
      timer.unref();
      this.restarts.set(unit, { timer, attempt });
    });
  }

  async stop(unit: string) {
    const pending = this.restarts.get(unit);
    if (pending) {
      clearTimeout(pending.timer);
      this.restarts.delete(unit);
    }
    this.attempts.delete(unit);
    const entry = this.running.get(unit);
    if (!entry) return;
    entry.stopping = true;
    entry.child.kill("SIGTERM");
    const timer = setTimeout(() => entry.child.kill("SIGKILL"), this.graceMs);
    await entry.exited;
    clearTimeout(timer);
  }

  /** Stops the server before the engine, as the server can restart the engine while it runs. */
  async close(order: readonly string[] = []) {
    this.closed = true;
    for (const unit of order) await this.stop(unit);
    await Promise.all([...this.running.keys()].map((unit) => this.stop(unit)));
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
    this.server = null;
  }
}

async function processCommand(pid: number): Promise<string | null> {
  try {
    process.kill(pid, 0);
  } catch {
    return null;
  }
  if (process.platform === "linux")
    return readFile(`/proc/${pid}/cmdline`, "utf8").then(
      (text) => text.replaceAll("\0", " "),
      () => null,
    );
  return new Promise((resolve) => {
    const ps = spawn("/bin/ps", ["-o", "command=", "-p", String(pid)], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    ps.stdout.on("data", (chunk) => (output += chunk));
    ps.once("close", (code) => resolve(code === 0 && output.trim() ? output.trim() : null));
    ps.once("error", () => resolve(null));
  });
}
