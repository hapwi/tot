import type { CodexMethods, CodexMethod } from "./protocol.ts";
import { isRecord } from "../shared/json.ts";
type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
};
type RpcMessage = {
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: unknown; code?: number };
};
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

// Adapted from the MIT T3 stdio/protocol client. See vendor/t3-runtime/SOURCE.json.
export class CodexTransport extends EventEmitter {
  sessionReady?: { nativeThreadId: string | null | undefined; instructionHash: string };
  pending: Map<string | number, PendingRequest>;
  counter;
  buffer;
  closed;
  child;

  constructor({
    executable,
    home,
    cwd,
    launchArgv = [],
  }: {
    executable: string;
    home: string;
    cwd: string;
    launchArgv?: string[];
  }) {
    super();
    const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home };
    for (const key of Object.keys(env)) if (/^(T3_|T3CODE_)/.test(key)) delete env[key];
    this.pending = new Map();
    this.counter = 0;
    this.buffer = "";
    this.closed = false;
    this.child = spawn(executable, ["app-server", ...launchArgv, "--listen", "stdio://"], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.read(chunk));
    this.child.on("error", () => this.fail("The pinned provider process could not start."));
    this.child.on("exit", () =>
      this.fail("The provider connection closed. Reconcile accepted input before retrying."),
    );
  }
  read(chunk: string) {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer) > 4 * 1024 * 1024) return this.close();
    let end;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      if (!line.trim()) continue;
      let message: RpcMessage;
      try {
        const value: unknown = JSON.parse(line);
        if (!isRecord(value)) throw new Error("Expected an RPC frame.");
        message = value as RpcMessage;
      } catch {
        this.close();
        return;
      }
      if (message.method) this.emit(message.id == null ? "notification" : "request", message);
      else {
        const pending = message.id == null ? undefined : this.pending.get(message.id);
        if (!pending) continue;
        if (message.id != null) this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error)
          pending.reject(
            Object.assign(new Error(publicProviderError(message.error)), {
              rpcCode: message.error.code,
              nonAccepted: true,
            }),
          );
        else pending.resolve(message.result);
      }
    }
  }
  write(message: RpcMessage) {
    const line = JSON.stringify(message) + "\n";
    if (
      this.closed ||
      Buffer.byteLength(line) > 1024 * 1024 ||
      this.child.stdin.writableLength > 2 * 1024 * 1024
    )
      throw new Error("The provider transport is unavailable or its bounded write queue is full.");
    this.child.stdin.write(line);
  }
  request<K extends CodexMethod>(
    method: K,
    params: CodexMethods[K][0],
    timeout = 30000,
  ): Promise<CodexMethods[K][1]> {
    return new Promise<CodexMethods[K][1]>((resolve, reject) => {
      const id = ++this.counter;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            "Provider acceptance is uncertain after a timeout. Do not resend automatically.",
          ),
        );
      }, timeout);
      this.pending.set(id, {
        resolve: (value) => resolve(value as CodexMethods[K][1]),
        reject,
        timer,
      });
      try {
        this.write({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  notify(method: string, params?: unknown) {
    this.write({ method, ...(params === undefined ? {} : { params }) });
  }
  respond(id: string | number, result: unknown) {
    this.write({ id, result });
  }
  reject(id: string | number) {
    this.write({ id, error: { code: -32601, message: "This request is not available in Tot." } });
  }
  fail(message: string | undefined) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    this.pending.clear();
    this.emit("closed");
  }
  close() {
    this.fail("Provider transport closed. Accepted input must be reconciled.");
    this.child.kill("SIGTERM");
  }
}

export function isProviderRejection(
  error: unknown,
): error is Error & { nonAccepted: true; rpcCode?: number } {
  return error instanceof Error && "nonAccepted" in error && error.nonAccepted === true;
}

// Keep bounded public RPC diagnostics, never raw error.data, stderr or frames.
function publicProviderError(error: { message?: unknown }) {
  const message =
    typeof error.message === "string"
      ? error.message.split(/\r?\n/)[0]
      : "The provider rejected this operation.";
  return Array.from(message, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? " " : character;
  })
    .join("")
    .replace(/Bearer\s+\S+|\bsk-[A-Za-z0-9_-]+/gi, "[redacted]")
    .slice(0, 600);
}
