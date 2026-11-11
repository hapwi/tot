import { spawn } from "node:child_process";
import { mkdirSync, openSync, closeSync, readFileSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Store } from "./store.ts";

/** A process Tot started in a project folder. It outlives the turn that started it. */
export type TotProcess = {
  id: string;
  projectId: string;
  command: string;
  cwd: string;
  pid: number;
  log: string;
  startedAt: string;
  exitCode?: number | null;
  exitedAt?: string;
};

const MAX_WAIT_SECONDS = 30;
const URL_PATTERN = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?[^\s"'<>)]*/g;

export const processTools = [
  {
    name: "tot_run",
    description:
      "Run a shell command yourself in a registered project's folder, without handing it to a project thread. Use it for quick actions the user asks for: starting a dev server, running a script, checking status. It waits at most waitSeconds (default 15, max 30), returning as soon as the output contains waitFor, the command exits, or the wait ends. A command still running keeps running in the background; check it later with tot_process. Code changes and long investigations still go to project threads. After starting a server the user wants to see, open the returned url yourself with tot_browser_open.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        projectId: { type: "string" },
        command: { type: "string", maxLength: 4000 },
        waitFor: {
          type: "string",
          maxLength: 200,
          description: "Literal text that means the command is ready, such as 'ready' or 'listening'. Not a regular expression. Defaults to the first local URL printed.",
        },
        waitSeconds: { type: "integer", minimum: 0, maximum: MAX_WAIT_SECONDS },
      },
      required: ["projectId", "command"],
    },
  },
  {
    name: "tot_process",
    description:
      "List the processes you started with tot_run, read one's recent output, or stop one.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["list", "read", "stop"] },
        id: { type: "string" },
      },
      required: ["action"],
    },
  },
] as const;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function tail(path: string, bytes = 4000) {
  try {
    const size = statSync(path).size;
    const text = readFileSync(path, "utf8");
    return size > bytes ? text.slice(-bytes) : text;
  } catch {
    return "";
  }
}

const COMMAND_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SHELL",
  "TERM",
  "XDG_RUNTIME_DIR",
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
] as const;
const SECRET_ENV_NAME = /(KEY|TOKEN|SECRET|PASSWORD|COOKIE|CREDENTIAL|PRIVATE)/i;

/** Default child environment for tot_run. A caller-supplied env object is used as-is. */
function commandEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of COMMAND_ENV_KEYS) {
    const value = source[key];
    if (typeof value === "string" && !SECRET_ENV_NAME.test(key)) env[key] = value;
  }
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== "string" || !key.startsWith("TOT_") || SECRET_ENV_NAME.test(key)) continue;
    env[key] = value;
  }
  return env;
}

export class Processes {
  private readonly store: Store;
  private readonly directory: string;
  private readonly exits = new Map<string, Promise<number | null>>();

  constructor(store: Store, dataDir: string) {
    this.store = store;
    this.directory = join(dataDir, "processes");
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
  }

  private save(record: TotProcess) {
    this.store.set(`tot-process:${record.id}`, record);
  }

  private records() {
    return (
      this.store.db
        .prepare("SELECT value FROM settings WHERE key GLOB 'tot-process:*'")
        .all() as { value: string }[]
    )
      .map((row) => JSON.parse(row.value) as TotProcess)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  private view(record: TotProcess) {
    const running = record.exitCode === undefined && alive(record.pid);
    const output = tail(record.log);
    return {
      id: record.id,
      projectId: record.projectId,
      command: record.command,
      status: running ? "running" : "exited",
      ...(running ? {} : { exitCode: record.exitCode ?? null }),
      urls: [...new Set(output.match(URL_PATTERN) ?? [])].slice(0, 5),
      output,
    };
  }

  async run(input: {
    projectId: string;
    cwd: string;
    command: string;
    waitFor?: string;
    waitSeconds?: number;
    env?: NodeJS.ProcessEnv;
  }) {
    if (!input.command.trim()) throw new Error("Give the command to run.");
    const id = randomUUID();
    const log = join(this.directory, `${id}.log`);
    const fd = openSync(log, "a", 0o600);
    const child = spawn("/bin/sh", ["-c", input.command], {
      cwd: input.cwd,
      detached: true,
      stdio: ["ignore", fd, fd],
      env: input.env ?? { ...commandEnvironment(), FORCE_COLOR: "0", CI: "1" },
    });
    closeSync(fd);
    if (!child.pid) throw new Error("The command could not start.");
    child.unref();
    const record: TotProcess = {
      id,
      projectId: input.projectId,
      command: input.command,
      cwd: input.cwd,
      pid: child.pid,
      log,
      startedAt: new Date().toISOString(),
    };
    this.save(record);
    this.exits.set(
      id,
      new Promise((resolve) =>
        child.once("exit", (code) => {
          this.save({ ...record, exitCode: code, exitedAt: new Date().toISOString() });
          resolve(code);
        }),
      ),
    );
    const needle = input.waitFor;
    const deadline = Date.now() + Math.min(input.waitSeconds ?? 15, MAX_WAIT_SECONDS) * 1000;
    const exit = this.exits.get(id)!;
    let exited = false;
    void exit.then(() => (exited = true));
    while (!exited && Date.now() < deadline) {
      const output = tail(log);
      if (needle !== undefined) {
        if (output.includes(needle)) break;
      } else {
        URL_PATTERN.lastIndex = 0;
        if (URL_PATTERN.test(output)) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (exited) await exit;
    return this.view(this.store.get<TotProcess>(`tot-process:${id}`) ?? record);
  }

  command(args: { action?: unknown; id?: unknown }) {
    if (args.action === "list")
      return {
        processes: this.records()
          .slice(0, 20)
          .map((record) => {
            const { output: _output, ...rest } = this.view(record);
            return rest;
          }),
      };
    const record =
      typeof args.id === "string" ? this.store.get<TotProcess>(`tot-process:${args.id}`) : null;
    if (!record) throw new Error("Pick a process from tot_process list.");
    if (args.action === "read") return this.view(record);
    if (args.action === "stop") {
      if (record.exitCode === undefined && alive(record.pid))
        try {
          // The process leads its own group, so this also stops what it started.
          process.kill(-record.pid, "SIGTERM");
        } catch {
          process.kill(record.pid, "SIGTERM");
        }
      return { id: record.id, stopped: true };
    }
    throw new Error("Use action list, read or stop.");
  }
}
