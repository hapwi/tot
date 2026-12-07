import { execFile, spawn } from "node:child_process";
import { watch } from "node:fs";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type QaLeaseDependency = {
  host: string;
  deviceId: string;
  cacheKey: string;
};

export type QaLeaseSource = {
  supports(host: string): boolean | Promise<boolean>;
  available(dependency: QaLeaseDependency): Promise<boolean>;
  watch(host: string, changed: () => void, disconnected: () => void): (() => void) | undefined;
};

export type TrustedSshQaHost = {
  id: string;
  target: string;
  port?: number;
  identityFile?: string;
};

export type RemoteQaLeaseTransport = {
  available(host: TrustedSshQaHost, dependency: QaLeaseDependency): Promise<boolean>;
  watch(host: TrustedSshQaHost, changed: () => void, disconnected: () => void): (() => void) | undefined;
};

const REMOTE_PATH_PREFIX = 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; ';
const REMOTE_LEASE_ROOT_EXPR = 'require("node:path").join(require("node:os").homedir(),"Library/Caches/dev.tot.native-qa/leases")';
const REMOTE_CHECK_TIMEOUT_MS = 10_000;

export function qaLeaseDependency(value: QaLeaseDependency): QaLeaseDependency {
  if (!value || typeof value.host !== "string" || !/^[a-z0-9][a-z0-9_.:-]{0,127}$/i.test(value.host) ||
      typeof value.deviceId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.deviceId) ||
      typeof value.cacheKey !== "string" || !/^[0-9a-f]{24}$/i.test(value.cacheKey))
    throw new Error("Choose the exact QA host, simulator UDID and build cache key.");
  return { host: value.host, deviceId: value.deviceId.toUpperCase(), cacheKey: value.cacheKey.toLowerCase() };
}

export function trustedSshQaHost(value: unknown): TrustedSshQaHost | null {
  if (!value || typeof value !== "object") return null;
  const host = value as Record<string, unknown>;
  if (typeof host.id !== "string" || host.id === "local" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(host.id) ||
      typeof host.target !== "string" || !/^[^\s-][^\s]*$/.test(host.target))
    return null;
  const port = host.port === undefined ? undefined :
    typeof host.port === "number" && Number.isInteger(host.port) && host.port >= 1 && host.port <= 65535
      ? host.port : null;
  if (port === null) return null;
  const identityFile = host.identityFile === undefined ? undefined :
    typeof host.identityFile === "string" && host.identityFile.trim().length > 0
      ? host.identityFile.trim() : null;
  if (identityFile === null) return null;
  return { id: host.id, target: host.target, ...(port !== undefined ? { port } : {}),
    ...(identityFile !== undefined ? { identityFile } : {}) };
}

function quoteRemoteArg(value: string) {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

function sshArgs(host: TrustedSshQaHost, remoteCommand: string, keepalive = false) {
  return [
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=10",
    ...(keepalive ? ["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"] : []),
    ...(host.port !== undefined ? ["-p", String(host.port)] : []),
    ...(host.identityFile ? ["-i", host.identityFile] : []),
    "--",
    host.target,
    "sh", "-c", quoteRemoteArg(REMOTE_PATH_PREFIX + remoteCommand),
  ];
}

function remoteAvailableCommand(dependency: QaLeaseDependency) {
  const script = `
const fs = require("node:fs");
const path = require("node:path");
const root = ${REMOTE_LEASE_ROOT_EXPR};
const keys = ${JSON.stringify([`device-${dependency.deviceId}`, `build-${dependency.cacheKey}`])};
try {
  const before = fs.lstatSync(root);
  if (!before.isDirectory()) { console.log(JSON.stringify({ available: false })); process.exit(0); }
  for (const key of keys) {
    try { fs.lstatSync(path.join(root, key)); console.log(JSON.stringify({ available: false })); process.exit(0); }
    catch (error) { if (error.code !== "ENOENT") { console.log(JSON.stringify({ available: false })); process.exit(0); } }
  }
  const after = fs.lstatSync(root);
  console.log(JSON.stringify({ available: after.isDirectory() && before.dev === after.dev && before.ino === after.ino }));
} catch {
  console.log(JSON.stringify({ available: false }));
}
`.trim();
  return `command -v node >/dev/null 2>&1 && exec node -e ${quoteRemoteArg(script)}`;
}

function remoteWatchCommand() {
  const script = `
const fs = require("node:fs");
const root = ${REMOTE_LEASE_ROOT_EXPR};
if (!fs.lstatSync(root).isDirectory()) process.exit(1);
let timer = null;
const emit = () => {
  if (timer) return;
  timer = setTimeout(() => { timer = null; process.stdout.write("changed\\n"); }, 50);
};
const watcher = fs.watch(root, { persistent: true }, emit);
watcher.once("error", () => process.exit(1));
watcher.once("close", () => process.exit(1));
process.stdin.resume();
process.stdin.once("end", () => { watcher.close(); process.exit(0); });
process.stdin.once("close", () => { watcher.close(); process.exit(0); });
`.trim();
  return `command -v node >/dev/null 2>&1 && exec node -e ${quoteRemoteArg(script)}`;
}

export function sshQaLeaseTransport(): RemoteQaLeaseTransport {
  const ssh = process.platform === "win32" ? "ssh.exe" : "ssh";
  return {
    async available(host, dependency) {
      const { stdout } = await execFileAsync(ssh, sshArgs(host, remoteAvailableCommand(dependency)), {
        timeout: REMOTE_CHECK_TIMEOUT_MS,
        maxBuffer: 16 * 1024,
      });
      const parsed = JSON.parse(stdout.trim()) as { available?: unknown };
      return parsed.available === true;
    },
    watch(host, changed, disconnected) {
      const child = spawn(ssh, sshArgs(host, remoteWatchCommand(), true), {
        stdio: ["pipe", "pipe", "ignore"],
      });
      child.unref?.();
      let closed = false;
      let buffer = "";
      const notifyDisconnect = () => {
        if (closed) return;
        closed = true;
        disconnected();
      };
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (closed) return;
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        if (lines.some(line => line.trim() === "changed")) changed();
      });
      child.once("error", notifyDisconnect);
      child.once("exit", notifyDisconnect);
      return () => {
        if (closed) return;
        closed = true;
        child.off("error", notifyDisconnect);
        child.off("exit", notifyDisconnect);
        child.stdin.end();
        child.kill("SIGTERM");
      };
    },
  };
}

/** The QA runner owns the leases. Observing their absence never claims or removes one. */
export function localQaLeases(
  root = process.platform === "darwin" ? join(homedir(), "Library/Caches/dev.tot.native-qa/leases") : undefined,
): QaLeaseSource {
  const supports = (host: string) => root !== undefined && host === "local";
  return {
    supports,
    async available(dependency) {
      if (!supports(dependency.host) || root === undefined) return false;
      // An unavailable lease directory is not a release from the runner.
      const before = await lstat(root);
      if (!before.isDirectory()) return false;
      const missing = await Promise.all(
        [`device-${dependency.deviceId}`, `build-${dependency.cacheKey}`].map(key =>
          lstat(join(root, key)).then(() => false, (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return true;
            throw error;
          }),
        ),
      );
      if (!missing.every(Boolean)) return false;
      const after = await lstat(root);
      return after.isDirectory() && before.dev === after.dev && before.ino === after.ino;
    },
    watch(host, changed, disconnected) {
      if (!supports(host) || root === undefined) return;
      const watcher = watch(root, { persistent: false }, changed);
      watcher.once("close", disconnected);
      watcher.once("error", () => watcher.close());
      return () => {
        watcher.off("close", disconnected);
        watcher.close();
      };
    },
  };
}

/** Read-only QA lease source for the local Mac and configured trusted SSH Mac device hosts. */
export function configuredQaLeases(
  listHosts: () => Promise<ReadonlyArray<unknown>>,
  options?: {
    local?: QaLeaseSource;
    transport?: RemoteQaLeaseTransport;
  },
): QaLeaseSource {
  const local = options?.local ?? localQaLeases();
  const transport = options?.transport ?? sshQaLeaseTransport();
  const resolved = new Map<string, TrustedSshQaHost>();

  const lookup = async (host: string): Promise<TrustedSshQaHost | null> => {
    if (host === "local") return null;
    try {
      const hosts = await listHosts();
      for (const entry of hosts) {
        const parsed = trustedSshQaHost(entry);
        if (parsed?.id === host) {
          resolved.set(host, parsed);
          return parsed;
        }
      }
      resolved.delete(host);
      return null;
    } catch {
      return null;
    }
  };

  return {
    async supports(host) {
      if (await local.supports(host)) return true;
      return (await lookup(host)) !== null;
    },
    async available(dependency) {
      if (await local.supports(dependency.host)) return local.available(dependency);
      const host = await lookup(dependency.host);
      if (!host) return false;
      return transport.available(host, dependency);
    },
    watch(host, changed, disconnected) {
      if (host === "local") return local.watch(host, changed, disconnected);
      const target = resolved.get(host);
      if (!target) return undefined;
      return transport.watch(target, changed, disconnected);
    },
  };
}
