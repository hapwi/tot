import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";

export type TailnetState =
  | "disabled"
  | "starting"
  | "needs_login"
  | "needs_approval"
  | "needs_https"
  | "connecting"
  | "ready"
  | "error";
export type TailnetStatus = {
  state: TailnetState;
  address: string | null;
  authUrl: string | null;
  error: string | null;
};
const states = new Set<TailnetState>([
  "starting",
  "needs_login",
  "needs_approval",
  "needs_https",
  "connecting",
  "ready",
  "error",
]);
export function tailnetHostname(instanceId: string) {
  return `tot-${instanceId
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 12)
    .toLowerCase()}`;
}
export function parseTailnetStatus(line: string): TailnetStatus {
  const value = JSON.parse(line);
  if (!value || !states.has(value.state)) throw new Error("Invalid private network status");
  let address: string | null = null,
    authUrl: string | null = null;
  if (value.address) {
    const url = new URL(value.address);
    if (
      url.protocol !== "https:" ||
      !/^[a-z0-9-]+\.[a-z0-9.-]+\.ts\.net$/.test(url.hostname) ||
      url.port ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error("Invalid private network address");
    address = url.origin;
  }
  if (value.authUrl) {
    const url = new URL(value.authUrl);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "login.tailscale.com" ||
      url.port ||
      url.username ||
      url.password
    )
      throw new Error("Invalid Tailscale sign-in address");
    authUrl = url.href;
  }
  if (value.state === "ready" && !address) throw new Error("Missing private network address");
  return {
    state: value.state,
    address,
    authUrl,
    error: typeof value.error === "string" ? value.error.slice(0, 600) : null,
  };
}

/** A child process, never a system VPN or a public listener. Its state survives Tot updates. */
export class BuiltinTailnet {
  private child: ChildProcessWithoutNullStreams | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private wanted = false;
  private hostname = "";
  private current: TailnetStatus = { state: "disabled", address: null, authUrl: null, error: null };
  readonly options: {
    dataDir: string;
    origin: string;
    binary?: string;
    onStatus: (value: TailnetStatus) => void;
  };
  constructor(options: BuiltinTailnet["options"]) {
    this.options = options;
  }
  get binary() {
    return (
      this.options.binary ??
      process.env.TOT_TAILNET_BINARY ??
      join(import.meta.dirname, "../bin/tot-tailnet")
    );
  }
  get available() {
    return existsSync(this.binary);
  }
  get status() {
    return { ...this.current };
  }
  private update(value: TailnetStatus) {
    this.current = value;
    this.options.onStatus(this.status);
  }
  start(hostname: string) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname))
      throw new Error("Use a device name with 1–63 lowercase letters, numbers or hyphens.");
    if (!this.available)
      throw new Error(
        "This Tot installation does not include built-in Tailscale. Install a Tot package with private networking, or use this computer’s Tailscale.",
      );
    if (this.child) return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.attempts = 0;
    this.hostname = hostname;
    this.wanted = true;
    this.launch();
  }
  private launch() {
    if (!this.wanted) return;
    const stateDir = join(this.options.dataDir, "tailnet");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    this.update({ state: "starting", address: null, authUrl: null, error: null });
    // Do not inherit TS_AUTHKEY, control overrides, proxy credentials or the user's VPN state.
    const env = Object.fromEntries(
      ["PATH", "HOME", "TMPDIR", "SYSTEMROOT"].flatMap((key) =>
        process.env[key] ? [[key, process.env[key]!]] : [],
      ),
    );
    const child = spawn(
      this.binary,
      ["--state-dir", stateDir, "--hostname", this.hostname, "--upstream", this.options.origin],
      { env, stdio: "pipe" },
    );
    this.child = child;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (this.child !== child || !this.wanted) return;
      try {
        this.update(parseTailnetStatus(line));
      } catch {
        this.update({
          state: "error",
          address: null,
          authUrl: null,
          error: "Tot received an invalid private network status. Turn it off and retry.",
        });
        child.kill();
      }
    });
    // Status is structured on stdout. Never forward library logs or sign-in URLs to host logs.
    child.stderr.resume();
    child.on("error", () => {}); // The close handler also covers launch errors.
    child.on("close", () => {
      lines.close();
      if (this.child !== child) return;
      this.child = null;
      if (!this.wanted) return;
      this.update({
        state: "error",
        address: null,
        authUrl: null,
        error: "Tot’s private network stopped. Retrying; turn it off and on if this persists.",
      });
      if (++this.attempts <= 3)
        this.retry = setTimeout(() => {
          this.retry = null;
          this.launch();
        }, 5000 * this.attempts);
    });
  }
  async stop() {
    this.wanted = false;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const child = this.child;
    if (child) {
      const exited = once(child, "close");
      child.stdin.end();
      child.kill();
      const kill = setTimeout(() => child.kill("SIGKILL"), 1500);
      try {
        await exited;
      } finally {
        clearTimeout(kill);
      }
    }
    this.child = null;
    this.update({ state: "disabled", address: null, authUrl: null, error: null });
  }
}
