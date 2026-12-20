import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, readFile, readlink } from "node:fs/promises";
import { join, isAbsolute, relative, sep } from "node:path";
import { networkInterfaces } from "node:os";
import { isIP, isIPv4 } from "node:net";
import { parseEnv, promisify, stripVTControlCharacters } from "node:util";
import type { DiscoveredServers, T3ChatClient } from "./t3-client.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
import type { AgentTerminalSummary } from "../shared/agent-terminal-summary.ts";
import type { LivePage } from "../shared/live-page.ts";
import type { PrivateNetwork } from "../private-network.ts";
import { openTerminalPreviewRelay } from "./terminal-preview-relay.ts";
import { previewGuidance } from "./preview-guidance.ts";

type Projection = ChatMethods["orchestration.getThreadProjection"]["output"];
type ShellSnapshot = Awaited<ReturnType<T3ChatClient["shellSnapshot"]>>;
type Metadata = Extract<
  ChatMethods["subscribeTerminalMetadata"]["event"],
  { type: "snapshot" }
>["terminals"];
type DiscoveredServer = DiscoveredServers["servers"][number];
const managed = /^tot-agent:([a-zA-Z0-9 _.-]{1,48}):[a-f0-9-]{36}$/;
const exec = promisify(execFile);

// Only normalize simple foreground dev scripts. Flags for a different app, mode,
// directory or config make a distinct service. Binding changes require restart.
function previewScript(command: string) {
  const normalized = command.trim().replace(/ +/g, " ");
  const script = /^(?:npm|pnpm|bun|yarn|vp) (?:run )?(dev(?::[a-zA-Z0-9_-]+)?|preview)(?= |$)/.exec(normalized);
  const runner = script ?? /^(vite(?: dev)?|next dev)(?= |$)/.exec(normalized);
  if (!runner) return;
  const flags = normalized.slice(runner[0].length);
  if (/^(?: --)?(?: --(?:host(?:name)?(?:(?: |=)[a-zA-Z0-9.:-]+)?|port(?: |=)\d+)| -p \d+)*$/.test(flags))
    return runner[1];
}

const previewIdleMs = 45 * 60_000;

// A package script's name alone is not evidence that it runs a web server.
async function webPreview(preview: string | undefined, cwd: string) {
  const known = (runner?: string) => runner === "vite" || runner === "vite dev" || runner === "next dev";
  if (preview !== "dev" && preview !== "preview") return known(preview);
  try {
    const path = join(cwd, "package.json");
    const file = await lstat(path);
    if (!file.isFile() || file.size > 262144) return false;
    const { scripts } = JSON.parse(await readFile(path, "utf8"));
    const command = scripts?.[preview];
    if (typeof command !== "string" || scripts["pre" + preview] || scripts["post" + preview]) return false;
    return known(previewScript(command.replace(/^vite preview\b/, "vite")));
  } catch {
    return false;
  }
}

// Compare cumulative counters on the actual listener, including short requests
// that finished between sweeps. Never generate traffic to test for idleness.
async function listenerActivity(pid: number) {
  if (process.platform === "linux") {
    const io = await readFile(`/proc/${pid}/io`, "utf8");
    return /^rchar: (\d+)\nwchar: (\d+)$/m.exec(io)?.[0];
  }
  const { stdout } = await exec("/usr/bin/nettop",
    ["-P", "-n", "-x", "-L", "1", "-p", String(pid), "-J", "bytes_in,bytes_out"], { timeout: 2500 });
  for (const line of stdout.split("\n")) {
    const row = /\.(\d+),(\d+),(\d+),?\s*$/.exec(line);
    if (row && Number(row[1]) === pid) return row[2] + ":" + row[3];
  }
}

async function quietPreviewListener(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0 ||
    (process.platform !== "linux" && process.platform !== "darwin")) return;
  try {
    const { stdout } = await exec("ps", ["-axo", "pid=,ppid="], { timeout: 2000, maxBuffer: 2 ** 20 });
    const children = new Map<number, number[]>();
    for (const line of stdout.trim().split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
      if (!match) return;
      const parent = Number(match[2]);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)!.push(Number(match[1]));
    }
    const tree = new Set([pid]);
    for (const id of tree) {
      if (tree.size > 64) return;
      for (const child of children.get(id) ?? []) tree.add(child);
    }
    const { stdout: sockets, stderr } = await exec(process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof",
      ["-nP", "-a", "-p", [...tree].join(","), "-iTCP", "-FpnT"], { timeout: 2500, maxBuffer: 64 * 1024 });
    const listener = /^p(\d+)$/m.exec(sockets);
    const endpoint = /^n(.+)$/m.exec(sockets);
    if (stderr || !listener || !endpoint || sockets.match(/^n/gm)?.length !== 1 ||
      !/^TST=LISTEN$/m.test(sockets) || sockets.includes("->") || /^TQR=[1-9]/m.test(sockets)) return;
    const activity = await listenerActivity(Number(listener[1]));
    if (activity) return JSON.stringify([pid, listener[1], endpoint[1], activity]);
  } catch {
    // Missing tools or unreadable counters cannot establish a quiet window.
    return;
  }
}

function projectIdle(threads: ShellSnapshot["threads"], threadId: string) {
  const owner = threads.find(t => t.id === threadId && !t.deletedAt);
  return owner && !threads.some(t => t.projectId === owner.projectId && !t.deletedAt && (
    t.activeRunId || t.pendingRuntimeRequest || t.pendingBackgroundTasks?.length || t.heldQueueCount ||
    ["preparing", "queued", "starting", "running", "waiting"].includes(t.activityRunStatus ?? t.status)
  ));
}

const convexDev = /^(?:cvx|(?:(?:npx|bunx|pnpm) )?convex dev)(?: --once)?$/;

// Keep saved development settings out of command text, output and worktree files.
export async function previewEnvironment(root: string, cwd: string, command: string) {
  if (root === cwd || (!previewScript(command) &&
      !convexDev.test(command.trim()))) return {};
  const common = async (dir: string) => (await exec("git", [
    "-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir",
  ], { timeout: 2000 })).stdout.trim();
  const dirs = await Promise.all([common(root), common(cwd)]).catch(() => null);
  if (!dirs?.[0] || dirs[0] !== dirs[1]) return {};
  const read = async (dir: string, name: string) => {
    const path = join(dir, name);
    const file = await lstat(path).catch(() => null);
    if (!file?.isFile() || file.size > 262144) return {};
    return parseEnv(await readFile(path, "utf8"));
  };
  const local = [".env.local", ".env.development.local"];
  const saved = Object.assign(Object.create(null), ...await Promise.all(local.map(name => read(root, name))));
  const overrides = Object.assign(Object.create(null), ...await Promise.all(
    [...local, ".env.development", ".env"].map(name => read(cwd, name))));
  if (saved.CONVEX_DEPLOYMENT?.startsWith("prod:")) return {};
  // Only pass application settings. Never change the shell, loader, deployment or package manager.
  const env = Object.fromEntries(Object.entries(saved as Record<string, string>).filter(([key, value]) =>
    /^(?:CONVEX_(?:DEPLOYMENT|URL|SITE_URL)|(?:NEXT_PUBLIC_|VITE_|PUBLIC_|EXPO_PUBLIC_|REACT_APP_)[A-Za-z0-9_]+)$/.test(key) &&
    key.length <= 128 && value.length <= 8192 && !value.includes("\0") &&
    !Object.hasOwn(overrides, key)));
  return Object.keys(env).length ? { env } : {};
}

export function isHostPreviewAddress(url: URL) {
  if (!["http:", "https:"].includes(url.protocol)) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") ||
    /^127\.\d+\.\d+\.\d+$/.test(host) || ["::1", "::", "0.0.0.0"].includes(host) ||
    Boolean(isIP(host) && Object.values(networkInterfaces()).flat().some((row) => row?.address === host));
}

/** The dev launcher forwards this one fixture origin to the Mac unchanged. */
export function isolatedDevBrowserFixture(url: URL, env = process.env) {
  return env.TOT_DEV_HOST === "1" && /^\d{4,5}$/.test(env.TOT_PORT ?? "") &&
    url.origin === `http://127.0.0.1:${env.TOT_PORT}` && !url.username && !url.password &&
    url.pathname === "/dev/browser-check" && !url.hash &&
    (url.search === "" || url.search === "?view=box-score");
}

type PageOwner = { title: string; threadId: string | null; projectId: string };

// A configured proxy can point at loopback even when Next listens on *.
// Resolve missed routes in one pass. Require a single listener owner per port,
// then apply the normal checkout and live HTML checks before sharing a link.
async function configuredListeners(targets: URL[]): Promise<DiscoveredServer[]> {
  if (!targets.length || (process.platform !== "linux" && process.platform !== "darwin")) return [];
  try {
    const { stdout } = await exec(process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof",
      ["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-Fpn"], { timeout: 1500, maxBuffer: 128 * 1024 });
    const listeners = new Map<string, Map<number, Set<string>>>();
    let pid = 0;
    for (const line of stdout.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      const match = line.match(/^n(.+):(\d+)$/);
      if (!pid || !match) continue;
      const [, host, port] = match;
      const owners = listeners.get(port!) ?? new Map<number, Set<string>>();
      owners.set(pid, (owners.get(pid) ?? new Set<string>()).add(host!));
      listeners.set(port!, owners);
    }
    return targets.flatMap((target) => {
      const owners = listeners.get(target.port || (target.protocol === "http:" ? "80" : "443"));
      if (owners?.size !== 1) return [];
      const [pid, hosts] = [...owners][0]!;
      const loopback = target.hostname === "localhost" ? ["127.0.0.1", "[::1]"] : [target.hostname];
      if (!hosts.has("*") && !loopback.some((host) => hosts.has(host))) return [];
      return [{ url: target.href, pid, terminal: null }];
    });
  } catch {
    return [];
  }
}

async function proxyListener(target: URL, expectedPid?: number) {
  if (process.platform !== "linux" && process.platform !== "darwin") return null;
  try {
    const command = process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof";
    const { stdout } = await exec(
      command,
      ["-nP", "-a", ...(expectedPid ? ["-p", String(expectedPid)] : []), `-iTCP@${target.hostname}:${target.port || "443"}`, "-sTCP:LISTEN", "-Fp"],
      { timeout: 1500, maxBuffer: 16 * 1024 },
    );
    const pids = stdout.match(/^p[1-9]\d*$/gm);
    if (pids?.length === 1)
      return { url: target.href, pid: Number(pids[0]!.slice(1)), terminal: null };
  } catch {}
  return null;
}

// A page listed by its direct tailnet address must come from the one process that owns the port.
async function soleListener(port: string, pid: number) {
  if (process.platform !== "linux" && process.platform !== "darwin") return false;
  try {
    const command = process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof";
    const { stdout } = await exec(command, ["-nP", "-a", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"], {
      timeout: 1500,
      maxBuffer: 16 * 1024,
    });
    const pids = new Set(stdout.match(/^p[1-9]\d*$/gm)?.map((row) => Number(row.slice(1))));
    return pids.size === 1 && pids.has(pid);
  } catch {
    return false;
  }
}

async function directPreviewListeners(ip: string | undefined): Promise<DiscoveredServer[]> {
  if (!ip || !isIPv4(ip) || (process.platform !== "linux" && process.platform !== "darwin"))
    return [];
  try {
    const { stdout } = await exec(process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof",
      ["-nP", "+c", "0", "-a", "-i4TCP", "-sTCP:LISTEN", "-Fpcn"],
      { timeout: 1500, maxBuffer: 64 * 1024 });
    const rows: DiscoveredServer[] = [];
    let pid = 0;
    let nextServer = false;
    for (const line of stdout.split("\n")) {
      if (line.startsWith("p")) {
        pid = Number(line.slice(1));
        nextServer = false;
      }
      if (line.startsWith("c")) nextServer = /^cnext-server(?: |$)/.test(line);
      // Next listens on all interfaces by default. Never send HTTP to arbitrary
      // wildcard listeners. The caller also verifies checkout and sole ownership.
      if (!pid || !(line.startsWith(`n${ip}:`) || (nextServer && line.startsWith("n*:")))) continue;
      const port = Number(line.slice(line.lastIndexOf(":") + 1));
      if (Number.isInteger(port) && port >= 1024 && port <= 65535)
        rows.push({ url: `http://${ip}:${port}/`, pid, terminal: null });
    }
    return rows;
  } catch {
    return [];
  }
}

async function listeningDirectory(pid: number) {
  try {
    if (process.platform === "linux") return await readlink(`/proc/${pid}/cwd`);
    if (process.platform === "darwin") {
      const { stdout } = await exec(
        "/usr/sbin/lsof",
        ["-a", "-p", String(pid), "-d", "cwd", "-Fn"],
        {
          timeout: 1500,
          maxBuffer: 16 * 1024,
        },
      );
      return (
        stdout
          .split("\n")
          .find((line) => line.startsWith("n/"))
          ?.slice(1) ?? null
      );
    }
  } catch {}
  return null;
}

function projectPageOwner(shell: ShellSnapshot, cwd: string | null): PageOwner | null {
  if (!cwd) return null;
  const projects = new Map(shell.projects.filter((p) => !p.deletedAt).map((p) => [p.id, p]));
  const roots = [
    ...shell.threads.flatMap((thread) => {
      const project = projects.get(thread.projectId);
      return thread.worktreePath && !thread.deletedAt && project
        ? [{ path: thread.worktreePath, threadId: thread.id, project }]
        : [];
    }),
    ...[...projects.values()].map((project) => ({
      path: project.workspaceRoot,
      threadId: null,
      project,
    })),
  ];
  const owner = roots
    .filter(({ path }) => {
      if (!path || !isAbsolute(path)) return false;
      const inside = relative(path, cwd);
      return !isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`);
    })
    .sort((a, b) => b.path!.length - a.path!.length)[0];
  return owner
    ? {
        title: owner.project.title,
        threadId: owner.threadId,
        projectId: owner.project.id,
      }
    : null;
}

export const terminalTool = {
  name: "tot_terminal",
  description:
    "Use this for development servers and watchers so the user can see output and stop them in Agent terminals. List configured project scripts with scripts. Start a script by scriptId or use command for an authorized foreground process. Run it in the exact project thread or worker checkout. Reuse the returned threadId and terminalId to read output, stop, or restart a session. Project terminals also support terminalId alone. To start a server in a worker’s checkout, pass its threadId. Give foreground dev servers short stable names and use interactiveShell for commands that need a user-defined shell alias. Unused web previews sleep after 45 quiet minutes. Start again on demand. Use keepAlive only when the user wants a persistent server. " +
    previewGuidance,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["scripts", "start", "list", "read", "stop", "restart", "pages"] },
      name: { type: "string" },
      command: { type: "string" },
      scriptId: { type: "string", description: "Start one saved project script by its exact ID. Don’t also pass a command." },
      interactiveShell: { type: "boolean" },
      keepAlive: { type: "boolean" },
      threadId: { type: "string" },
      terminalId: { type: "string" },
      port: {
        type: "integer",
        minimum: 1,
        maximum: 65535,
        description: "Optional local port for pages.",
      },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export const terminalEvidenceTool = {
  name: terminalTool.name,
  description: "After tot_project_review inspect, read existing worker terminal output. Assign commands to workers.",
  inputSchema: {
    type: "object",
    properties: { action: { enum: ["read"] }, threadId: { type: "string" }, terminalId: { type: "string" } },
    required: ["action", "terminalId"],
    additionalProperties: false,
  },
};

// Only Main can select another project. Workers and project bots keep their bound scope.
export const mainTerminalTool = {
  ...terminalTool,
  inputSchema: {
    ...terminalTool.inputSchema,
    properties: {
      ...terminalTool.inputSchema.properties,
      projectId: {
        type: "string",
        description: "Registered project ID for its main checkout. Use threadId instead for a specific worker checkout.",
      },
    },
  },
};

async function snapshot<T>(
  subscribe: (accept: (value: T) => void, signal: AbortSignal) => Promise<void>,
): Promise<T> {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
  try {
    return await new Promise<T>((resolve, reject) => {
      void subscribe(resolve, signal).then(
        () => reject(new Error("The terminal stream ended.")),
        reject,
      );
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  } finally {
    controller.abort();
  }
}

const titleEntities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const localPreviewLink =
  /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(?::\d{1,5})?(?:[/?#][^\s<>"'\])`]*[^\s<>"'\])`.,;!])?(?!\.[a-z0-9])(?=$|[\s<>"'\])`.,;!])/gi;

function previewLabel(terminalId: string | undefined, title: string | null, fallback: string) {
  const terminalName = terminalId && managed.exec(terminalId)?.[1];
  const named =
    terminalName && /^([a-z0-9]+(?:[ _-][a-z0-9]+)*)[ _-]preview$/i.exec(terminalName)?.[1];
  if (named && !/^(?:dev|local|next|project|web)$/i.test(named)) {
    const label = named.replace(/[_-]+/g, " ");
    return label.charAt(0).toUpperCase() + label.slice(1) + " preview";
  }
  return title?.split(/\s+[|–—]\s+/)[0] || fallback;
}

async function readPageTitle(body: ReadableStream<Uint8Array> | null) {
  if (!body) return null;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let head = "";
  let remaining = 65_536;
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      head += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.length;
      if (/<\/(?:title|head)\s*>/i.test(head)) break;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1];
  return (
    title
      ?.replace(/&(#[xX][0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
        if (!code.startsWith("#")) return titleEntities[code] ?? match;
        const hex = code[1]?.toLowerCase() === "x";
        const point = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
        return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
      })
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || null
  );
}

async function readWebPage(url: URL) {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
    });
    const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (response.ok && (type === "text/html" || type === "application/xhtml+xml"))
      return { title: await readPageTitle(response.body).catch(() => null) };
    void response.body?.cancel().catch(() => {});
    return [301, 302, 303, 307, 308].includes(response.status) && response.headers.has("location")
      ? { title: null }
      : null;
  } catch {
    return null;
  }
}

export class AgentTerminals {
  readonly rpc: T3ChatClient;
  private readonly network?: Pick<PrivateNetwork, "previewRoutes">;
  private readonly listener?: () => ReturnType<PrivateNetwork["previewListener"]>;
  private readonly relays = new Map<string, { ownerKey: string; port: number; close: () => void }>();
  constructor(rpc: T3ChatClient, network?: Pick<PrivateNetwork, "previewRoutes">, listener?: () => ReturnType<PrivateNetwork["previewListener"]>) {
    this.listener = listener;
    this.rpc = rpc;
    this.network = network;
  }
  private starting = new Set<string>();
  private previews = new Map<string, string>();
  private idleChecks = new Map<string, { due: number; sample?: string }>();
  private sweeping = false;

  private touchPreview(id: string, keepAlive = false) {
    const check = this.idleChecks.get(id);
    if (keepAlive) this.idleChecks.delete(id);
    else if (check) this.idleChecks.set(id, { ...check, due: Date.now() + previewIdleMs });
  }

  private trackPreview(id: string, preview: string | undefined, eligible: boolean) {
    if (preview) this.previews.set(id, preview);
    else this.previews.delete(id);
    // Establish a baseline on the first regular sweep after launch.
    if (eligible) this.idleChecks.set(id, { due: Date.now() });
    else this.idleChecks.delete(id);
  }

  async suspendIdlePreviews() {
    const now = Date.now();
    if (this.sweeping || this.starting.size || !this.ready ||
      ![...this.idleChecks.values()].some(check => check.due <= now)) return;
    this.sweeping = true;
    const controller = this.controller;
    try {
      const rows = await this.metadata();
      let threads: ShellSnapshot["threads"] | undefined;
      for (const { terminalId, threadId, pid, updatedAt, status } of rows) {
        const check = this.idleChecks.get(terminalId);
        if (!check || check.due > now || status !== "running" || !pid) continue;
        if (check.sample) {
          const due = Date.parse(updatedAt) + previewIdleMs;
          if (!Number.isFinite(due) || due > now) {
            check.due = Number.isFinite(due) ? due : now + previewIdleMs;
            continue;
          }
          threads ??= (await this.rpc.shellSnapshot()).threads;
          if (!projectIdle(threads, threadId)) {
            this.touchPreview(terminalId);
            continue;
          }
        }
        const sample = await quietPreviewListener(pid);
        // Process inspection can take seconds. Confirm project activity again
        // only for an actual close, and never overwrite a concurrent touch.
        const shouldClose = sample && check.sample === sample &&
          projectIdle((await this.rpc.shellSnapshot()).threads, threadId);
        if (controller !== this.controller || !this.ready || this.starting.size ||
          this.idleChecks.get(terminalId) !== check) continue;
        this.idleChecks.set(terminalId, { due: Date.now() + previewIdleMs, sample });
        if (!shouldClose) continue;
        await this.rpc.request("terminal.close", {
          threadId, terminalId, deleteHistory: false, ifPid: pid, ifUpdatedAt: updatedAt,
        }, { mutation: true });
      }
    } finally {
      this.sweeping = false;
    }
  }
  private live = new Map<string, AgentTerminalSummary>();
  private ready = false;
  private controller: AbortController | undefined;
  private inventory?: { until: number; pages: Promise<LivePage[]> };

  // The start page is polled by each client. Share one short-lived discovery
  // result, but always resolve explicit agent and navigation requests afresh.
  livePages() {
    if (this.inventory && Date.now() < this.inventory.until) return this.inventory.pages;
    const pages = this.pages();
    this.inventory = { until: Date.now() + 10_000, pages };
    void pages.catch(() => {
      if (this.inventory?.pages === pages) this.inventory = undefined;
    });
    return pages;
  }

  private pageScan: ReturnType<AgentTerminals["scanPages"]> | undefined;

  current() {
    return [...this.live.values()];
  }

  /** Recheck discovery after a fast-forward without restarting or extending a server's lifetime. */
  async recheckPreview(root: string) {
    const owners = new Set(this.current().filter(row => row.cwd === root &&
      row.status === "running" && this.previews.has(row.terminalId)).map(row => row.threadId));
    if (!owners.size) return;
    this.invalidatePages();
    const pages = await this.getPageScan();
    return pages.some(page => page.threadId && owners.has(page.threadId)) ? "reachable" : "unverified";
  }

  private async scanPages() {
    const terminals = this.ready ? this.current() : await this.metadata();
    const live = new Map(
      terminals
        .filter((row) => managed.test(row.terminalId) && row.status === "running")
        .map((row) => [JSON.stringify([row.threadId, row.terminalId]), row]),
    );
    const network = await this.network?.previewRoutes();
    if (!network || !live.size) {
      for (const relay of this.relays.values()) relay.close();
      this.relays.clear();
    }
    if (!network) return [];
    // Configured private proxies identify HTTP targets even when the worker used its own shell.
    const configuredUrls = [...new Set(network.routes.map(({ target }) => target.href))].slice(
      0,
      32,
    );
    const [{ servers }, directListeners] = await Promise.all([
      snapshot<DiscoveredServers>((onItem, signal) =>
        this.rpc.request("subscribeDiscoveredLocalServers", { configuredUrls }, { onItem, signal }),
      ),
      directPreviewListeners(network.ipv4),
    ]);
    const relayId = (ownerKey: string, pid: number | null, origin: string, ip: string | undefined) =>
      JSON.stringify([ownerKey, pid, origin, ip]);
    const activeIds = new Set(servers.flatMap(({ terminal, url, pid }) => {
      const origin = URL.parse(url)?.origin;
      if (!terminal || !origin) return [];
      const key = JSON.stringify([terminal.threadId, terminal.terminalId]);
      return live.has(key) ? [relayId(key, pid, origin, network.ipv4)] : [];
    }));
    for (const [id, relay] of this.relays) {
      if (activeIds.has(id)) continue;
      relay.close();
      this.relays.delete(id);
    }
    let privateListener: ReturnType<NonNullable<typeof this.listener>> | undefined;
    const discoveredOrigins = new Set(servers.map(({ url }) => URL.parse(url)?.origin));
    const missing = new Map<string, URL>();
    for (const { target } of network.routes) {
      if (configuredUrls.includes(target.href) && !discoveredOrigins.has(target.origin))
        missing.set(target.origin, target);
    }
    const proxyListeners = await configuredListeners([...missing.values()]);
    let workspace: Promise<ShellSnapshot | null> | undefined;
    const getWorkspace = () => (workspace ??= this.rpc.shellSnapshot().catch(() => null));
    // Prefer the managed session (or an existing proxy) over a second direct link.
    const known = [...servers, ...proxyListeners];
    const directOnly = directListeners.filter(listener => !known.some(server =>
      server.pid === listener.pid && URL.parse(server.url)?.port === URL.parse(listener.url)?.port));
    const pages = await Promise.all(
      [...known, ...directOnly].map(async (server) => {
        const owner =
          server.terminal && managed.test(server.terminal.terminalId) ? server.terminal : null;
        const key = owner && JSON.stringify([owner.threadId, owner.terminalId]);
        if (key && !live.has(key)) return [];
        const local = URL.parse(server.url);
        if (!local) return [];
        const port = local.port || (local.protocol === "https:" ? "443" : "80");
        const urls = network.routes
          .filter(
            ({ target }) =>
              target.protocol === local.protocol &&
              target.port === local.port &&
              (target.hostname === local.hostname ||
                (target.hostname === "localhost" && local.hostname === "127.0.0.1") ||
                (target.hostname === "127.0.0.1" && local.hostname === "localhost")),
          )
          .map((route) => route.url);
        let project: PageOwner | null = null;
        if (!owner) {
          if (!server.pid) return [];
          // Without a configured route, only a registered project's own HTTP server that already
          // answers on the tailnet address is listed. Nothing is relayed or reconfigured for it.
          if (
            !urls.length &&
            (server.pid === process.pid ||
              local.protocol !== "http:" ||
              Number(port) < 1024 ||
              network.ports.has(port))
          )
            return [];
          const [shell, cwd] = await Promise.all([getWorkspace(), listeningDirectory(server.pid)]);
          project = shell ? projectPageOwner(shell, cwd) : null;
          if (!project) return [];
          if (!urls.length && !(await soleListener(port, server.pid))) return [];
        }
        const direct = !urls.length && !network.ports.has(port);
        if (direct) {
          const address = new URL(local.href);
          address.hostname = network.dnsName;
          urls.push(address.href);
        }
        if (owner && urls.length) {
          const shell = await getWorkspace();
          const thread = shell?.threads.find((row) => row.id === owner.threadId && !row.deletedAt);
          const entry = shell?.projects.find(
            (row) => row.id === thread?.projectId && !row.deletedAt,
          );
          if (entry)
            project = { title: entry.title, projectId: entry.id, threadId: owner.threadId };
        }
        const matched = await Promise.all(
          urls.map(async (url) => {
            const address = new URL(url);
            const id = key && relayId(key, server.pid, local.origin, network.ipv4);
            const prior = id ? this.relays.get(id) : undefined;
            if (prior) address.port = String(prior.port);
            let page = await readWebPage(address);
            if (direct && key && id && server.pid && this.listener && network.ipv4 &&
                local.protocol === "http:" && Number(port) >= 1024 &&
                ["127.0.0.1", "localhost", "[::1]"].includes(local.hostname)) {
              // Another workspace may be serving the same port on the tailnet interface.
              if (page && !prior) {
                const target = new URL(address);
                target.hostname = network.ipv4;
                const bound = await proxyListener(target);
                if (bound && bound.pid !== server.pid) page = null;
              }
              if (!page && !prior && await readWebPage(local)) {
                privateListener ??= this.listener();
                const listener = await privateListener;
                if (listener?.hostname === address.hostname && !listener.reservedPorts.has(port)) {
                  const loopback = local.hostname === "[::1]" ? "::1" : local.hostname;
                  const pid = server.pid;
                  const owned = async (connectedAddress: string) => {
                    const target = new URL(local);
                    target.hostname = connectedAddress.includes(":") ? `[${connectedAddress}]` : connectedAddress;
                    return (await proxyListener(target, pid))?.pid === pid;
                  };
                  const open = (externalPort: number) =>
                    openTerminalPreviewRelay(listener.ip, loopback, Number(port), owned, externalPort);
                  const relay = await open(Number(port)).catch((error) =>
                    error.code === "EADDRINUSE" ? open(0).catch(() => null) : null);
                  if (relay) {
                    address.port = String(relay.port);
                    page = await readWebPage(address);
                    if (page && this.controller && this.live.get(key)?.status === "running")
                      this.relays.set(id, { ownerKey: key, ...relay });
                    else {
                      relay.close();
                      page = null;
                    }
                  }
                }
              }
            }
            if (!page) return null;
            return {
              name: previewLabel(owner?.terminalId, page.title, project?.title ?? address.host),
              url: address.href,
              port: Number(port),
              protocol: local.protocol,
              hostIp: network.ipv4,
              threadId: owner?.threadId ?? project?.threadId ?? null,
              projectId: project?.projectId ?? null,
            };
          }),
        );
        if (key && this.ready && this.live.get(key)?.status !== "running") return [];
        return matched.filter((page) => page !== null);
      }),
    );
    return pages.flat();
  }

  private scanStale = false;

  private invalidatePages() {
    this.inventory = undefined;
    this.scanStale = !!this.pageScan;
  }

  private getPageScan(): ReturnType<AgentTerminals["scanPages"]> {
    // Scans manage shared relays. Let a stale scan settle, then share one fresh scan.
    if (this.pageScan && this.scanStale) {
      const refresh = () => this.getPageScan();
      return this.pageScan.then(refresh, refresh);
    }
    return (this.pageScan ??= this.scanPages().finally(() => {
      this.pageScan = undefined;
      this.scanStale = false;
    }));
  }

  /** Agent-opened dev pages belong to the Tot host, never to the receiving browser's localhost. */
  async browserPreviewUrl(value: string, threadId: string, projectId?: string) {
    const local = URL.parse(value);
    if (!local || !isHostPreviewAddress(local)) return value;
    if (isolatedDevBrowserFixture(local)) return local.href;
    if (local.username || local.password) throw new Error("Use a dev preview URL without credentials.");
    const port = Number(local.port || (local.protocol === "https:" ? 443 : 80));
    const pages = (await this.getPageScan()).filter((page) =>
      page.port === port && page.protocol === local.protocol);
    const sameThread = pages.filter((page) => page.threadId === threadId);
    const sameProject = projectId ? pages.filter((page) => page.projectId === projectId) : [];
    const candidates = sameThread.length ? sameThread : sameProject.length ? sameProject : pages;
    const urls = new Set(candidates.flatMap((page) => {
      const tailnet = new URL(page.url);
      if (!tailnet.hostname.endsWith(".ts.net")) return [];
      const prefix = tailnet.pathname === "/" ? "" : tailnet.pathname.replace(/\/$/, "");
      tailnet.pathname = local.pathname === "/" && prefix ? prefix : prefix + local.pathname;
      tailnet.search = local.search;
      tailnet.hash = local.hash;
      return [tailnet.href];
    }));
    if (urls.size !== 1)
      throw new Error(urls.size
        ? "More than one live page matches that port. Use the exact Tailnet link from Live pages."
        : "This dev server has no verified Tailnet link. Use Live pages to confirm the server is reachable from this host's Tailnet, then open that link.");
    return urls.values().next().value!;
  }

  async sharePreviewLinks(text: string, threadId: string, projectId?: string) {
    const prose = text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g);
    if (!prose.some((part, index) => index % 2 === 0 && part.search(localPreviewLink) >= 0))
      return text;
    const scan = (async () => {
      const pages = await this.getPageScan();
      return prose
        .map((part, index) =>
          index % 2
            ? part
            : part.replace(localPreviewLink, (match) => {
                const local = URL.parse(match);
                if (!local) return match;
                const port = Number(local.port || (local.protocol === "https:" ? 443 : 80));
                const matching = pages.filter(
                  (page) =>
                    page.port === port &&
                    (!local.hostname.startsWith("100.") || page.hostIp === local.hostname) &&
                    page.protocol === local.protocol &&
                    (page.threadId === threadId || (projectId && page.projectId === projectId)),
                );
                const root = matching
                  .map((page) => new URL(page.url))
                  .find((url) => url.pathname === "/");
                if (!root) return match;
                root.pathname = local.pathname;
                root.search = local.search;
                root.hash = local.hash;
                return root.href;
              }),
        )
        .join("");
    })().catch(() => text);
    const timeout = AbortSignal.timeout(3000);
    return Promise.race([
      scan,
      new Promise<string>((resolve) => {
        timeout.addEventListener("abort", () => resolve(text), { once: true });
      }),
    ]);
  }

  async pages(
    threadId?: string,
    projectThreads?: ReadonlySet<string>,
    port?: unknown,
    projectId?: string,
  ): Promise<LivePage[]> {
    const pages = await this.getPageScan();
    return [
      ...new Map(
        pages
          .filter(
            (page) =>
              (!threadId || page.threadId === threadId) &&
              (!projectThreads ||
                (page.threadId !== null && projectThreads.has(page.threadId)) ||
                (projectId !== undefined && page.projectId === projectId)) &&
              (port === undefined || port === page.port),
          )
          .map(
            ({ name, url, projectId }) =>
              [url, { name, url, ...(projectId ? { projectId } : {}) }] as const,
          ),
      ).values(),
    ];
  }

  watch(changed: () => void) {
    if (this.controller) throw new Error("The terminal metadata feed is already running.");
    const controller = new AbortController();
    this.controller = controller;
    const sweep = setInterval(() => {
      // If the backend is offline, the next tick will check a fresh snapshot.
      void this.suspendIdlePreviews().catch(() => {});
    }, 120_000).unref();
    let retry: ReturnType<typeof setTimeout>;
    const key = (item: { threadId: string; terminalId: string }) =>
      JSON.stringify([item.threadId, item.terminalId]);
    const upsert = (item: Metadata[number]) => {
      const match = managed.exec(item.terminalId);
      if (!match) return false;
      const { threadId, terminalId, cwd, status, exitCode } = item;
      const id = key(item);
      const previous = this.live.get(id);
      if (
        previous &&
        previous.cwd === cwd &&
        previous.status === status &&
        previous.exitCode === exitCode
      )
        return false;
      this.live.set(id, { name: match[1]!, threadId, terminalId, cwd, status, exitCode });
      return true;
    };
    const pruneRelays = () => {
      this.invalidatePages();
      const activeIds = new Set([...this.live.values()].filter((row) =>
        row.status === "running" || row.status === "starting").map((row) => row.terminalId));
      for (const id of this.previews.keys()) if (!activeIds.has(id)) {
        this.previews.delete(id);
        this.idleChecks.delete(id);
      }
      for (const [id, relay] of this.relays) {
        if (!controller.signal.aborted && this.live.get(relay.ownerKey)?.status === "running") continue;
        relay.close();
        this.relays.delete(id);
      }
    };
    const connect = async () => {
      try {
        await this.rpc.request(
          "subscribeTerminalMetadata",
          {},
          {
            signal: controller.signal,
            onItem: (event) => {
              if (controller.signal.aborted) return;
              if (event.type === "snapshot") {
                this.live.clear();
                for (const item of event.terminals) upsert(item);
                this.ready = true;
                pruneRelays();
                changed();
              } else if (
                event.type === "upsert" ? upsert(event.terminal) : this.live.delete(key(event))
              ) {
                pruneRelays();
                changed();
              }
            },
          },
        );
      } catch {
        // A reconnect replaces the inventory with the backend's next snapshot.
      } finally {
        this.ready = false;
        if (!controller.signal.aborted) {
          retry = setTimeout(connect, 2000);
          retry.unref();
        }
      }
    };
    void connect();
    return () => {
      clearInterval(sweep);
      controller.abort();
      pruneRelays();
      clearTimeout(retry);
      this.controller = undefined;
    };
  }
  private metadata() {
    return snapshot<Metadata>((accept, signal) =>
      this.rpc.request(
        "subscribeTerminalMetadata",
        {},
        {
          signal,
          onItem(event) {
            if (event.type === "snapshot") accept(event.terminals);
          },
        },
      ),
    );
  }
  async runningCount() {
    if (this.ready)
      return this.current().filter((row) => row.status === "running" || row.status === "starting")
        .length;
    const rows = await this.metadata();
    return rows.filter(
      (row) =>
        managed.test(row.terminalId) && (row.status === "running" || row.status === "starting"),
    ).length;
  }
  async list(
    threadId?: string,
    projectThreads?: ReadonlySet<string>,
    projectShell?: ShellSnapshot,
  ) {
    const rows = (await this.metadata()).filter(
      (row) =>
        managed.test(row.terminalId) &&
        (!threadId || row.threadId === threadId) &&
        (!projectThreads || projectThreads.has(row.threadId)),
    );
    if (!rows.length) return [];
    const shell = projectShell ?? (await this.rpc.shellSnapshot());
    return rows.map((row) => {
      const thread = shell.threads.find((t) => t.id === row.threadId);
      return {
        terminalId: row.terminalId,
        threadId: row.threadId,
        name: managed.exec(row.terminalId)![1]!,
        cwd: row.cwd,
        status: row.status,
        exitCode: row.exitCode,
        owner: thread?.title ?? row.threadId,
        project: shell.projects.find((p) => p.id === thread?.projectId)?.title ?? null,
      };
    });
  }
  async read(threadId: string, terminalId: string) {
    if (!threadId || !managed.test(terminalId)) throw new Error("Select a managed terminal.");
    this.touchPreview(terminalId);
    const state = await snapshot<ChatMethods["terminal.open"]["output"]>((accept, signal) =>
      this.rpc.request("terminal.observe", { threadId, terminalId }, {
        signal,
        onItem(event) {
          if (event.type === "snapshot") accept(event.snapshot);
        },
      }),
    );
    return {
      status: state.status,
      exitCode: state.exitCode,
      output: stripVTControlCharacters(state.history).slice(-12000),
    };
  }

  async stop(threadId: unknown, terminalId: unknown) {
    if (
      typeof threadId !== "string" ||
      !threadId ||
      typeof terminalId !== "string" ||
      !managed.test(terminalId)
    )
      throw new Error("Select a managed terminal.");
    await this.rpc.request(
      "terminal.close",
      { threadId, terminalId, deleteHistory: true },
      { mutation: true },
    );
    this.idleChecks.delete(terminalId);
    this.previews.delete(terminalId);
    this.invalidatePages();
    return { closed: true };
  }
  private async resolveTerminal(
    terminalId: string,
    threadId?: string,
    projectThreads?: ReadonlySet<string>,
  ) {
    const matches = (await this.metadata()).filter(
      (row) =>
        row.terminalId === terminalId &&
        (threadId === undefined || row.threadId === threadId) &&
        (!projectThreads || projectThreads.has(row.threadId)),
    );
    if (!matches.length)
      throw new Error("The selected terminal no longer exists. List the active terminals.");
    if (matches.length > 1)
      throw new Error("This terminal ID matches more than one thread. Specify its threadId.");
    return matches[0]!;
  }
  async call(
    projection: Projection,
    args: Record<string, unknown>,
    coordinator: boolean,
    guard: () => void,
    projectId?: string,
  ) {
    const thread = projection.thread;
    guard();
    const writable = thread.runtimeMode === "full-access" && thread.interactionMode !== "plan";
    const target = args.threadId ?? thread.id;
    const projectShell = projectId ? await this.rpc.shellSnapshot() : undefined;
    const projectThreads = projectShell
      ? new Set<string>(
          projectShell.threads
            .filter((owner) => owner.projectId === projectId && !owner.deletedAt)
            .map((owner) => owner.id),
        )
      : undefined;
    guard();
    if (
      typeof target !== "string" ||
      (!coordinator && target !== thread.id && !projectThreads?.has(target))
    )
      throw new Error("Select a terminal owned by this thread.");
    const wide = coordinator || projectThreads;
    const terminalThread = wide && args.threadId == null ? undefined : target;
    if (args.action === "pages") {
      const pages = await this.pages(terminalThread, projectThreads, args.port, projectId);
      guard();
      return pages;
    }
    if (args.action === "list") return this.list(terminalThread, projectThreads, projectShell);
    if (args.action === "read" || args.action === "stop") {
      const terminalId = args.terminalId;
      if (typeof terminalId !== "string" || !managed.test(terminalId))
        throw new Error("Select a managed terminal.");
      if (args.action === "stop" && !writable)
        throw new Error("Stopping a terminal requires a full-access execution thread.");
      const threadId =
        terminalThread ??
        (await this.resolveTerminal(terminalId, undefined, projectThreads)).threadId;
      guard();
      if (args.action === "stop") return this.stop(threadId, terminalId);
      const state = await this.read(threadId, terminalId);
      guard();
      return state;
    }
    const restart = args.action === "restart";
    const targetOwner = async (threadId = target) => {
      const owner = threadId === thread.id ? thread
        : (await this.rpc.request("orchestration.getThreadProjection", { threadId })).thread;
      guard();
      if (owner.id !== threadId || owner.deletedAt || owner.archivedAt || (projectId && owner.projectId !== projectId))
        throw new Error("Choose an active thread in the authorized project.");
      return owner;
    };
    if (args.action === "scripts") {
      const owner = await targetOwner();
      const project = (await this.rpc.projectSnapshot()).find((row) => row.id === owner.projectId && !row.deletedAt);
      if (!project) throw new Error("The thread’s project is unavailable.");
      const scripts = await this.rpc.previewScripts(project);
      guard();
      return { threadId: target, scripts: scripts.map(({ id, name }) => ({ id, name })) };
    }
    if (!restart && args.action !== "start") throw new Error("Select a supported terminal action.");
    if (!writable)
      throw new Error("Starting or restarting a terminal requires a full-access execution thread.");
    const ownerForScript = args.scriptId === undefined ? undefined : await targetOwner();
    let command = args.command;
    let scriptName: string | undefined;
    if (args.scriptId !== undefined) {
      if (restart || command !== undefined || typeof args.scriptId !== "string" || !ownerForScript)
        throw new Error("Choose one saved script to start, without a second command.");
      const project = (await this.rpc.projectSnapshot()).find((row) => row.id === ownerForScript.projectId && !row.deletedAt);
      if (!project) throw new Error("The thread’s project is unavailable.");
      const script = (await this.rpc.previewScripts(project)).find(({ id }) => id === args.scriptId);
      guard();
      if (!script) throw new Error("Choose a saved script ID from this project.");
      command = script.command;
      scriptName = "script-" + script.id.replace(/[^a-z0-9_-]/gi, "-").slice(0, 40);
    }
    if (
      typeof command !== "string" ||
      !command.trim() ||
      command.length > 4096 ||
      // oxlint-disable-next-line no-control-regex -- Explicitly filter control bytes.
      /[\x00-\x1f\x7f]/u.test(command)
    )
      throw new Error("Provide one foreground shell command.");
    const shell = args.interactiveShell === true || /^cvx(?: --once)?$/.test(command.trim()) ? '"$SHELL" -ic' : "/bin/sh -c";
    const preview = previewScript(command);
    const dnsName = (await this.network?.previewRoutes())?.dnsName;
    const env = dnsName && /^[a-z0-9.-]+\.ts\.net$/i.test(dnsName) ? `env __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${dnsName} ` : "";
    const data = `exec ${env}${shell} '${command.replaceAll("'", "'\"'\"'")}'\r`;
    if (restart) {
      const { terminalId } = args;
      if (typeof terminalId !== "string" || !managed.test(terminalId))
        throw new Error("Select a managed terminal.");
      const key = terminalId;
      if (this.starting.has(key))
        throw new Error("This terminal is restarting. Read its output before retrying.");
      this.starting.add(key);
      try {
        const row = await this.resolveTerminal(terminalId, terminalThread, projectThreads);
        const id = { threadId: row.threadId, terminalId };
        const eligible = !args.keepAlive && !args.interactiveShell && await webPreview(preview, row.cwd);
        let settings = {};
        if (row.worktreePath && row.worktreePath === row.cwd && (preview || convexDev.test(command.trim()))) {
          const owner = await targetOwner(row.threadId);
          const project = (await this.rpc.projectSnapshot()).find(p => p.id === owner.projectId && !p.deletedAt);
          if (project && owner.worktreePath === row.cwd && owner.runtimeMode === "full-access" && owner.interactionMode !== "plan")
            settings = await previewEnvironment(project.workspaceRoot, row.cwd, command);
        }
        guard();
        await this.rpc.request(
          "terminal.restart",
          { ...id, ...settings, cwd: row.cwd, worktreePath: row.worktreePath, cols: 100, rows: 30 },
          { mutation: true },
        );
        guard();
        await this.rpc.request("terminal.write", { ...id, data }, { mutation: true });
        this.invalidatePages();
        this.trackPreview(terminalId, preview, eligible);
        return { ...id, status: "restarted" };
      } finally {
        this.starting.delete(key);
      }
    }
    const name = args.name ?? scriptName;
    if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,47}$/.test(name))
      throw new Error("Provide a short terminal name.");
    const prefix = "tot-agent:" + name + ":";
    const key = JSON.stringify([target, name]);
    const previewKey = preview && JSON.stringify([target, "preview", preview]);
    if (this.starting.has(key) || (previewKey && this.starting.has(previewKey)))
      throw new Error("This terminal is starting. List it before retrying.");
    this.starting.add(key);
    if (previewKey) this.starting.add(previewKey);
    let checkoutKey: string | undefined;
    try {
      const owner = ownerForScript ?? await targetOwner();
      if (
        owner.id !== target ||
        (projectId && owner.projectId !== projectId) ||
        owner.runtimeMode !== "full-access" ||
        owner.interactionMode === "plan"
      )
        throw new Error("Choose a full-access project thread to host this terminal.");
      const project = (await this.rpc.projectSnapshot()).find((p) => p.id === owner.projectId && !p.deletedAt);
      if (!project) throw new Error("The thread’s project is unavailable.");
      const cwd = owner.worktreePath ?? project.workspaceRoot;
      guard();
      // Reserve before reading metadata so two project threads cannot both
      // observe an empty checkout and launch the same development server.
      if (preview) {
        const reservation = JSON.stringify(["checkout", owner.projectId, cwd, preview]);
        if (this.starting.has(reservation))
          throw new Error("This preview is starting. List it before retrying.");
        checkoutKey = reservation;
        this.starting.add(reservation);
      }
      const rows = await this.metadata();
      guard();
      const running = rows.filter((t) => t.status === "running" || t.status === "starting");

      const existing = rows.find((t) => t.threadId === target && t.terminalId.startsWith(prefix));
      if (existing && (existing.status === "starting" || existing.status === "running")) {
        this.touchPreview(existing.terminalId, args.keepAlive === true);
        return {
          threadId: target,
          terminalId: existing.terminalId,
          status: existing.status,
          reused: true,
        };
      }
      if (preview) {
        const same = running.find((row) =>
          (row.threadId === target || projectThreads?.has(row.threadId)) &&
          row.cwd === cwd && this.previews.get(row.terminalId) === preview);
        if (same) {
          this.touchPreview(same.terminalId, args.keepAlive === true);
          return { threadId: same.threadId, terminalId: same.terminalId, status: same.status, reused: true };
        }
      }
      const eligible = !args.keepAlive && !args.interactiveShell && await webPreview(preview, cwd);
      const settings = await previewEnvironment(project.workspaceRoot, cwd, command);
      const id = { threadId: target, terminalId: existing?.terminalId ?? prefix + randomUUID() };
      guard();
      await this.rpc.request(
        existing ? "terminal.restart" : "terminal.open",
        {
          ...id,
          cols: 100, rows: 30,
          ...settings, cwd,
          worktreePath: owner.worktreePath,
        },
        { mutation: true },
      );
      try {
        guard();
        await this.rpc.request("terminal.write", { ...id, data }, { mutation: true });
      } catch (error) {
        await this.stop(id.threadId, id.terminalId).catch(() => {});
        throw error;
      }
      this.invalidatePages();
      this.trackPreview(id.terminalId, preview, eligible);
      return { ...id, status: "started" };
    } finally {
      if (checkoutKey) this.starting.delete(checkoutKey);
      if (previewKey) this.starting.delete(previewKey);
      this.starting.delete(key);
    }
  }
}
