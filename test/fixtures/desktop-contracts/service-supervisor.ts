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
} from "../../../src/host-service.ts";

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
  private operations = new Map<string, Promise<void>>();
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

  private async withUnit(unit: string, action: () => Promise<void>) {
    const previous = this.operations.get(unit) ?? Promise.resolve();
    const operation = previous.then(action, action);
    this.operations.set(unit, operation);
    try {
      await operation;
    } finally {
      if (this.operations.get(unit) === operation) this.operations.delete(unit);
    }
  }

  private cancelRestart(unit: string) {
    const pending = this.restarts.get(unit);
    if (pending) {
      clearTimeout(pending.timer);
      this.restarts.delete(unit);
    }
  }

  start(unit: string) {
    return this.withUnit(unit, async () => {
      if (this.closed) throw new Error("Tot is shutting down.");
      const entry = this.running.get(unit);
      if (entry) {
        if (entry.child.exitCode === null && entry.child.signalCode === null) return;
        await entry.exited;
      }
      this.cancelRestart(unit);
      const spec = supervisorSpec(
        JSON.parse(await readFile(join(this.directory, `${unit}.json`), "utf8")),
      );
      await this.stopStale(unit, spec);
      if (this.closed) throw new Error("Tot is shutting down.");
      this.launch(unit, spec);
    });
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
    if (!command || !matchesUnit(command, spec.args)) return;
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    for (let waited = 0; waited < this.graceMs; waited += 100) {
      if ((await processCommand(pid)) !== command) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if ((await processCommand(pid)) !== command) return;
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
    const pidFile = join(this.directory, `${unit}.pid`);
    let pidWritten = Promise.resolve();
    child.once("spawn", () => {
      if (child.pid)
        pidWritten = writeFile(pidFile, String(child.pid), { mode: 0o600 }).catch((error) => {
          console.error(`Could not record the PID for ${unit}.`, error);
        });
    });
    child.once("error", () => {});
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const exited = closed.then(async () => {
      await pidWritten;
      await rm(pidFile, { force: true }).catch((error) => {
        console.error(`Could not remove the PID file for ${unit}.`, error);
      });
      this.running.delete(unit);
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
    const entry: Running = { child, stopping: false, startedAt: Date.now(), exited };
    this.running.set(unit, entry);
    void this.log(unit).then((stream) => {
      child.stdout?.pipe(stream, { end: false });
      child.stderr?.pipe(stream, { end: false });
      void closed.then(() => stream.end());
    });
  }

  stop(unit: string) {
    return this.withUnit(unit, async () => {
      this.cancelRestart(unit);
      this.attempts.delete(unit);
      const entry = this.running.get(unit);
      if (!entry) return;
      entry.stopping = true;
      entry.child.kill("SIGTERM");
      const timer = setTimeout(() => entry.child.kill("SIGKILL"), this.graceMs);
      try {
        await entry.exited;
      } finally {
        clearTimeout(timer);
      }
    });
  }

  /** Stops the server before the engine, as the server can restart the engine while it runs. */
  async close(order: readonly string[] = []) {
    this.closed = true;
    for (const unit of order) await this.stop(unit);
    const units = new Set([...this.running.keys(), ...this.operations.keys()]);
    await Promise.all([...units].map((unit) => this.stop(unit)));
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
    this.server = null;
  }
}

function matchesUnit(command: string, args: readonly string[]) {
  const forwarded = args.slice(1);
  if (process.platform !== "linux") {
    return forwarded.length ? command.endsWith(` ${forwarded.join(" ")}`) : command === args[0];
  }
  const argv = command.split("\0").slice(0, -1);
  if (!forwarded.length) return argv.length === 1 && argv[0] === args[0];
  const offset = argv.length - forwarded.length;
  return offset > 0 && forwarded.every((arg, index) => argv[offset + index] === arg);
}

async function processCommand(pid: number): Promise<string | null> {
  try {
    process.kill(pid, 0);
  } catch {
    return null;
  }
  if (process.platform === "linux")
    return readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => null);
  return new Promise((resolve) => {
    const ps = spawn("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    ps.stdout.on("data", (chunk) => (output += chunk));
    ps.once("close", (code) => resolve(code === 0 && output.trim() ? output.trim() : null));
    ps.once("error", () => resolve(null));
  });
}
