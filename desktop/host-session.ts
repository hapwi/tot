import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import type { HostSessionReply } from "../src/app-host-session.ts";

/** IPC disconnect also releases the host when Electron exits unexpectedly. */
export class DesktopHostSession {
  private child: ChildProcess | null = null;
  private owned = false;
  private closing = false;
  private stopping: Promise<void> | null = null;
  private sequence = 0;
  private pending = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      progress?: (text: string) => void;
    }
  >();
  private root: string;
  private environment: NodeJS.ProcessEnv;
  private instanceId: string | null = null;
  constructor(root: string, environment = process.env) {
    this.root = root;
    this.environment = environment;
  }
  private connection() {
    if (this.child?.connected) return this.child;
    const child = spawn(
      join(this.root, "bin/node"),
      [join(this.root, "scripts/desktop-host-session.ts")],
      {
        cwd: this.root,
        env: this.environment,
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      },
    );
    this.child = child;
    let diagnostic = "";
    child.stderr?.on("data", (chunk) => {
      diagnostic = (diagnostic + chunk.toString()).slice(-65536);
    });
    const ended = (error: Error) => {
      if (this.child !== child) return;
      this.child = null;
      for (const request of this.pending.values()) request.reject(error);
      this.pending.clear();
    };
    child.once("error", ended);
    child.once("exit", () => ended(new Error(diagnostic || "Tot's local host session ended.")));
    child.on("message", (raw) => {
      const message = raw as HostSessionReply;
      const request = this.pending.get(message?.id);
      if (!request) return;
      if (message.kind === "progress") return request.progress?.(message.text);
      if (message.kind !== "result" && message.kind !== "error") return;
      this.pending.delete(message.id);
      if (message.kind === "error")
        request.reject(Object.assign(new Error(message.message), { stderr: message.stderr }));
      else request.resolve(message.value);
    });
    return child;
  }
  private request(
    action: "start" | "install" | "prepare-update" | "stop",
    progress?: (text: string) => void,
  ) {
    if (this.closing && action !== "stop")
      return Promise.reject(new Error("Tot is shutting down."));
    if (action !== "stop") this.owned = true;
    const child = this.connection(),
      id = String(++this.sequence);
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, progress });
      child.send!(
        action === "stop" ? { id, action, instanceId: this.instanceId } : { id, action },
        (error) => {
          if (!error || !this.pending.delete(id)) return;
          reject(error);
        },
      );
    });
  }
  private remember(value: unknown) {
    if (
      value &&
      typeof value === "object" &&
      "instanceId" in value &&
      typeof value.instanceId === "string" &&
      value.instanceId
    )
      this.instanceId = value.instanceId;
  }
  async start() {
    this.remember(await this.request("start"));
  }
  install(progress: (text: string) => void) {
    return this.request("install", progress).then((value) => {
      this.remember(value);
      return value;
    });
  }
  async prepareUpdate() {
    this.remember(await this.request("prepare-update"));
  }
  stop(): Promise<void> {
    if (!this.owned) return Promise.resolve();
    if (this.stopping) return this.stopping;
    this.closing = true;
    this.stopping = this.request("stop")
      .then(() => {
        this.owned = false;
      })
      .finally(() => {
        this.stopping = null;
      });
    return this.stopping;
  }
}
