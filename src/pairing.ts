import type {
  PairedDevice,
  PairingGrant,
  PairingInvitation,
  PairingCommand,
  PairingCommandResult,
} from "./shared/pairing.ts";
import { isRecord } from "./shared/json.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, createConnection } from "node:net";
import { chmodSync, type PathOrFileDescriptor, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerResponse, IncomingMessage } from "node:http";

import type { Store } from "./store.ts";

export function forwardedRequest(req: Pick<IncomingMessage, "headers">) {
  return Object.keys(req.headers).some(
    (key) =>
      ["x-forwarded-for", "x-forwarded-host", "forwarded"].includes(key.toLowerCase()) ||
      key.toLowerCase().startsWith("tailscale-"),
  );
}

export const PAIRING_SCOPES = [
  "read",
  "chat:write",
  "settings:write",
  "agents:operate",
  "approvals:answer",
  "t3:connect",
  "work:manage",
];
const writes: Record<string, string> = {
  "/api/host-links/connect": "settings:write",
  "/api/host-links/remove": "settings:write",
  // The fleet handler separately verifies control grants for every mutation.
  "/api/fleet": "read",
  // Review and group chats check approval and chat access per action.
  "/api/review": "read",
  "/api/groups": "read",
  // Browser registration/events and the control stream also pass the server's full-control check.
  "/api/desktop-browser": "agents:operate",
  "/api/desktop-browser/stream": "agents:operate",
  "/api/linked-host-updates": "settings:write",
  "/api/linked-host-update-stage": "settings:write",
  "/api/host-app-update": "settings:write",
  "/api/host-app-update-stage": "settings:write",
  "/api/host-app-update-policy": "settings:write",
  "/api/push/native": "read",
  "/api/push/native/focus": "read",
  "/api/push/native/live-activity": "read",
  "/api/push/focus": "read",
  "/api/push/subscribe": "settings:write",
  "/api/push/unsubscribe": "settings:write",
  "/api/chat/bootstrap": "work:manage",
  "/api/chat/browser-session": "work:manage",
  "/api/chat/input-client": "chat:write",
  "/api/machines/invite": "settings:write",
  "/api/machines/revoke": "settings:write",
  "/api/machines/network": "settings:write",
  "/api/chat/setup": "settings:write",
  // Adding projects from another device: the server's full-control check still applies.
  "/api/projects/add": "settings:write",
  "/api/projects/browse": "settings:write",
  "/api/projects/context": "settings:write",
  "/api/projects/create-workspace": "settings:write",
  "/api/projects/group": "settings:write",
  "/api/projects/import": "settings:write",
  "/api/projects/import/connect": "settings:write",
  "/api/projects/import/disconnect": "settings:write",
  "/api/projects/preferences": "settings:write",
  "/api/project-chat/model": "settings:write",
  "/api/projects/inspect": "settings:write",
  "/api/projects/delete": "settings:write",
  "/api/projects/storage-review": "settings:write",
  "/api/projects/clean-storage": "settings:write",
  "/api/chat/catalog": "settings:write",
  "/api/chat/selection": "settings:write",
  "/api/chat/prepare": "work:manage",
  "/api/chat/request-acknowledgement": "work:manage",
  "/api/chat/activate": "work:manage",
  "/api/chat/cancel": "work:manage",
  "/api/chat/pause": "work:manage",
  "/api/chat/resume": "work:manage",
  "/api/terminals/stop": "work:manage",
  "/api/usage/refresh": "settings:write",
  "/api/usage/redeem": "settings:write",
  "/api/providers/antigravity": "settings:write",
  "/api/providers/check": "settings:write",
  "/api/providers/update": "t3:connect",
  "/api/providers/update-checks": "settings:write",
  "/api/providers/settings": "settings:write",
  "/api/providers/create": "settings:write",
  "/api/providers/remove": "settings:write",
  "/api/provider-plugins/action": "settings:write",
  "/api/provider-plugins/refresh-session": "settings:write",
  "/api/app-connections/create": "settings:write",
  "/api/app-connections/connect": "settings:write",
  "/api/app-connections/disable": "settings:write",
  "/api/app-connections/disconnect": "settings:write",
  "/api/app-connections/grant": "settings:write",
  "/api/app-connections/callback": "settings:write",
  "/api/environments/local": "t3:connect",
  "/api/environments/add": "t3:connect",
  "/api/environments/enable": "t3:connect",
  "/api/environments/remove": "t3:connect",
  "/api/environments/connect": "t3:connect",
  "/api/environments/stream": "t3:connect",
  "/api/environments/discover": "t3:connect",
  "/api/coordinator/configure": "settings:write",
  "/api/coordinator/discover": "settings:write",
  "/api/coordinator/selection": "settings:write",
  "/api/coordinator/login": "t3:connect",
  "/api/coordinator/worker-stream": "t3:connect",
  "/api/coordinator/answer": "approvals:answer",
  "/api/coordinator/reconcile": "work:manage",
  "/api/coordinator/handoff/prepare": "work:manage",
  "/api/coordinator/handoff/ack": "work:manage",
  "/api/coordinator/handoff/activate": "work:manage",
  "/api/coordinator/handoff/cancel": "work:manage",
  "/api/coordinator/handoff/rollback": "work:manage",
  "/api/coordinator/handoff/resume": "work:manage",
  "/api/workbench/office": "work:manage",
  "/api/workbench/office-selection": "work:manage",
  "/api/workbench/client": "chat:write",
  "/api/workbench/github/pull-request/action": "work:manage",
  "/api/workbench/simulator": "work:manage",
  "/api/workbench/action/check": "chat:write",
  "/api/workbench/action/ack": "chat:write",
  "/api/message": "chat:write",
  "/api/voice/call": "chat:write",
  "/api/voice/key": "settings:write",
  "/api/voice/settings": "settings:write",
  "/api/message/context": "chat:write",
  "/api/steer": "chat:write",
  "/api/photos": "chat:write",
  "/api/photo/adopt": "chat:write",
  "/api/photo/discard": "chat:write",
  "/api/prompt-stash": "chat:write",
  "/api/prompt-stash/file": "chat:write",
  "/api/routines": "settings:write",
  "/api/routines/webhook": "settings:write",
  "/api/tasks/events": "settings:write",
  // Clearing finished tasks only hides history; the server still requires full control.
  "/api/tasks/history": "work:manage",
  "/api/in-flight": "chat:write",
  "/api/act-as": "settings:write",
  "/api/act-as/photo-message": "chat:write",
  "/api/act-as/message": "chat:write",
  "/api/persona-chat/message": "chat:write",
  "/api/persona-chat/read": "read",
  "/api/persona-chat/photo-message": "chat:write",
  "/api/project-chat/message": "chat:write",
  "/api/project-chat/photo-message": "chat:write",
  "/api/projects/opened": "chat:write",
  "/api/projects/pin": "chat:write",
  "/api/act-as/picture": "settings:write",
  "/api/preferences": "settings:write",
  "/api/profile/name": "settings:write",
  "/api/memory/fact": "settings:write",
  "/api/memory/forget": "settings:write",
  "/api/memory/journal/forget": "settings:write",
  "/api/ui-theme": "settings:write",
  "/api/selection": "settings:write",
  "/api/hapstack/check": "settings:write",
  "/api/interrupt": "agents:operate",
  "/api/chat/interrupt": "agents:operate",
  "/api/agent/stop": "agents:operate",
  "/api/agent/resume": "agents:operate",
  "/api/agent/native-control": "agents:operate",
  "/api/agent/dismiss": "agents:operate",
  "/api/pending-input/answer": "approvals:answer",
  "/api/secret/answer": "approvals:answer",
  "/api/browser-sign-in/answer": "approvals:answer",
  "/api/worktree-cleanup/answer": "approvals:answer",
  "/api/connect": "t3:connect",
  "/api/discover": "t3:connect",
  "/api/reconcile": "work:manage",
  "/api/work/reference": "work:manage",
  "/api/releases/coverage": "work:manage",
  "/api/releases/receipt": "work:manage",
};
const reads = new Set([
  "/api/terminals",
  "/api/usage/limits",
  "/api/host-links",
  "/api/fleet",
  "/api/fleet/events",
  "/api/app-connections",
  "/api/state/delta",
  "/api/linked-host-updates",
  "/api/host-app-update",
  "/api/host-app-update-policy",
  "/api/desktop-updates",
  "/api/machines",
  "/api/chat/status",
  "/api/projects",
  "/api/providers",
  "/api/voice/settings",
  "/api/provider-plugins",
  "/api/provider-plugins/detail",
  "/api/environments",
  "/api/coordinator/status",
  "/api/workbench/action",
  "/api/workbench/actions",
  "/api/workbench/thread",
  "/api/workbench/changelogs",
  "/api/workbench/pull-requests",
  "/api/workbench/brief",
  "/api/workbench/github/pull-requests",
  "/api/workbench/github/pull-request",
  "/api/workbench/github/pull-request/diff",
  "/api/workbench/targets",
  "/api/workbench/servers",
  "/api/workbench/live-pages",
  "/api/workbench/simulator",
  "/api/workbench/simulator/media",
  "/api/coordinator/activity",
  "/api/memory/export",
  "/api/profile/name",
  "/api/memory/facts",
  "/api/workbench/capabilities",
  "/api/workbench/files",
  "/api/workbench/file",
  "/api/workbench/content",
  "/api/workbench/result-preview",
  "/api/workbench/changes",
  "/api/workbench/changed-projects",
  "/api/workflows",
  "/api/push/native",
  "/api/state",
  "/api/messages",
  "/api/cards/sleeper-avatars",
  "/api/events",
  "/api/pending-input",
  "/api/routines",
  "/api/tasks",
  "/api/tasks/events",
  "/api/tasks/review",
  "/api/in-flight",
  "/api/act-as",
  "/api/act-as/delivery",
  "/api/act-as/picture",
  "/api/media",
  "/api/artifact",
  "/api/photo",
  "/api/prompt-stash",
  "/api/project-icon",
  "/api/agents",
  "/api/agent",
  "/api/worker-activity",
  "/api/memory",
  "/api/review/proof",
]);
const readablePath = (path: string) =>
  reads.has(path) ||
  path === "/api/push" ||
  path.startsWith("/api/desktop-updates/") ||
  /^\/api\/work\/[^/]+$/.test(path);
const digest = (value: string | NodeJS.ArrayBufferView<ArrayBufferLike>) =>
  createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
function reject(status: number, message: string | undefined): never {
  throw Object.assign(new Error(message), { status });
}
const json = (res: ServerResponse<IncomingMessage>, status: number, data: unknown) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
};

export function pairingOrigin(value: string | URL) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    )
  )
    throw new Error("Use an HTTPS origin or loopback HTTP origin without a path.");
  return url.origin;
}

export function remotePairingRequired(origin: string): boolean {
  return !["127.0.0.1", "localhost", "[::1]", "::1"].includes(new URL(origin).hostname);
}

export class Pairing {
  requireRemoteDevices = process.env.TOT_HOST_RELEASE === "1";
  store: Store;
  endpoint: string;
  localOrigins: ReadonlySet<string>;
  onRevoke: (deviceId: string) => void;
  now: () => number;
  instanceId: string;
  pending = new Map<string, PairingGrant>();
  streams = new Map<
    string,
    Set<{ end(): unknown; once(event: "close", callback: () => void): unknown }>
  >();
  controlServer?: ReturnType<typeof createServer>;

  constructor(
    store: Store,
    {
      endpoint,
      localOrigins,
      onRevoke = () => {},
      now = Date.now,
    }: {
      endpoint: string;
      localOrigins: ReadonlySet<string>;
      now?: () => number;
      onRevoke?: (deviceId: string) => void;
    },
  ) {
    this.store = store;
    this.endpoint = pairingOrigin(endpoint);
    this.localOrigins = localOrigins;
    this.onRevoke = onRevoke;
    this.now = now;
    this.instanceId = store.get("pairing:instanceId") ?? randomUUID();
    store.set("pairing:instanceId", this.instanceId);
    const devices = this.devices();
    let migrated = false;
    for (const device of devices) {
      if (device.expiresAt !== null && this.active(device)) {
        device.expiresAt = null;
        migrated = true;
      }
    }
    if (migrated) store.set("pairing:devices", devices);
    this.pending = new Map();
    this.streams = new Map();
  }
  devices() {
    return this.store.get("pairing:devices", []);
  }
  active(device: PairedDevice | null | undefined): device is PairedDevice {
    return (
      !!device &&
      device.revokedAt === null &&
      (device.expiresAt === null || device.expiresAt > this.now()) &&
      device.instanceId === this.instanceId &&
      device.endpoint === this.endpoint
    );
  }
  remoteRequest(req: Pick<IncomingMessage, "headers">) {
    const host = req.headers.host ?? "";
    return (
      this.requireRemoteDevices &&
      (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host) || forwardedRequest(req))
    );
  }
  cookieToken(req: Pick<IncomingMessage, "headers">) {
    return (req.headers.cookie ?? "")
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("tot-device="))
      ?.slice("tot-device=".length);
  }
  cookieDevice(req: Pick<IncomingMessage, "headers">) {
    const token = this.cookieToken(req);
    const device =
      token && /^[\w-]{43}$/.test(token)
        ? this.devices().find((value) => value.tokenHash === digest(token))
        : null;
    if (!this.active(device || null) || !device || device.origin !== this.endpoint) return null;
    return device;
  }
  approve({
    origin,
    label = "My machine",
    access = "read",
  }: {
    origin: unknown;
    label?: unknown;
    access?: unknown;
  }): PairingInvitation {
    if (typeof origin !== "string") throw new Error("Choose an exact pairing origin.");
    const approvedOrigin = pairingOrigin(origin);
    if (
      typeof access !== "string" ||
      !["read", "control"].includes(access) ||
      typeof label !== "string" ||
      !label.trim() ||
      label.length > 64
    )
      throw new Error("Choose read or control access and a machine name up to 64 characters.");
    for (const [key, grant] of this.pending)
      if (grant.expiresAt <= this.now()) this.pending.delete(key);
    if (this.pending.size >= 20)
      throw new Error("Too many pending invitations. Wait for their expiry.");
    const code = secret();
    const invitationId = randomUUID();
    const expiresAt = this.now() + 300000;
    this.pending.set(digest(code), {
      invitationId,
      origin: approvedOrigin,
      label: label.trim(),
      scopes: access === "read" ? ["read"] : PAIRING_SCOPES,
      expiresAt,
    });
    return {
      protocol: "tot-pairing-v1",
      invitationId,
      endpoint: this.endpoint,
      instanceId: this.instanceId,
      origin: approvedOrigin,
      label: label.trim(),
      code,
      expiresAt,
    };
  }
  cancel(code: unknown) {
    if (typeof code !== "string" || !/^[\w-]{43}$/.test(code))
      throw new Error("Invalid pairing link.");
    this.pending.delete(digest(code));
    return { ok: true };
  }
  revoke(deviceId: unknown) {
    const devices = this.devices();
    const device = devices.find((device) => device.deviceId === deviceId);
    if (!device) throw new Error("Unknown device.");
    device.revokedAt = this.now();
    this.store.set("pairing:devices", devices);
    for (const response of this.streams.get(device.deviceId) ?? []) response.end();
    this.streams.delete(device.deviceId);
    this.onRevoke(device.deviceId);
    return { ok: true };
  }
  list() {
    return {
      instanceId: this.instanceId,
      devices: this.devices().map(({ tokenHash: _tokenHash, ...device }) => device),
    };
  }
  async exchange(req: IncomingMessage, res: ServerResponse<IncomingMessage>) {
    if (req.headers["content-type"] !== "application/json") reject(415, "JSON required.");
    let raw = "";
    for await (const part of req) {
      raw += part;
      if (raw.length > 8192) reject(413, "Invitation too large.");
    }
    let input: unknown;
    try {
      input = JSON.parse(raw);
    } catch {
      reject(400, "Invalid invitation.");
    }
    if (
      !isRecord(input) ||
      typeof input.code !== "string" ||
      !/^[\w-]{43}$/.test(input.code) ||
      typeof input.deviceLabel !== "string" ||
      !input.deviceLabel.trim() ||
      input.deviceLabel.length > 64
    )
      reject(400, "Invalid invitation or device name.");
    const key = digest(input.code);
    const grant = this.pending.get(key);
    if (!grant || grant.expiresAt <= this.now() || grant.origin !== req.headers.origin)
      reject(401, "Invitation expired or already used.");
    const accessToken = secret();
    const device = {
      deviceId: randomUUID(),
      invitationId: grant.invitationId,
      instanceId: this.instanceId,
      endpoint: this.endpoint,
      origin: grant.origin,
      label: grant.label,
      deviceLabel: input.deviceLabel.trim(),
      scopes: grant.scopes,
      createdAt: this.now(),
      expiresAt: null,
      revokedAt: null,
      tokenHash: digest(accessToken),
    };
    this.store.set("pairing:devices", [...this.devices(), device]);
    this.pending.delete(key);
    const { tokenHash: _tokenHash, ...record } = device;
    this.deviceCookie(res, device, accessToken);
    json(res, 201, { ...record, accessToken });
  }
  deviceCookie(res: ServerResponse, device: PairedDevice, token: string) {
    if (device.origin !== this.endpoint || !this.endpoint.startsWith("https:")) return;
    // Browsers cap cookie lifetime. Renew the transport cookie without expiring the pairing.
    const seconds =
      device.expiresAt === null
        ? 400 * 86400
        : Math.max(0, Math.floor((device.expiresAt - this.now()) / 1000));
    res.setHeader(
      "set-cookie",
      `tot-device=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`,
    );
  }
  async guard(
    req: IncomingMessage,
    res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
    url: URL,
  ) {
    const remote = this.remoteRequest(req);
    const origin =
      req.headers.origin ??
      (remote && req.headers["sec-fetch-site"] === "same-origin" ? this.endpoint : undefined);
    const pairedRequest = Boolean(
      req.headers.authorization ||
      req.headers["x-tot-instance"] ||
      url.pathname.startsWith("/pairing/"),
    );
    if (
      remote &&
      !url.pathname.startsWith("/pairing/") &&
      !req.headers.authorization &&
      !req.headers["x-tot-instance"]
    ) {
      const device = this.cookieDevice(req);
      if (
        !device ||
        (origin && origin !== this.endpoint) ||
        req.headers["sec-fetch-site"] === "cross-site"
      )
        reject(401, "Approve this device with an invitation from your Tot host.");
      const scope =
        req.method === "GET" && readablePath(url.pathname) ? "read" : writes[url.pathname];
      if (!scope || !["GET", "POST"].includes(req.method ?? "") || !device.scopes.includes(scope))
        reject(403, "This device has not been approved for this action.");
      const token = this.cookieToken(req)!;
      this.deviceCookie(res, device, token);
      return { device };
    }
    if (
      !pairedRequest &&
      req.method !== "OPTIONS" &&
      (!origin || this.localOrigins.has(origin)) &&
      req.headers["sec-fetch-site"] !== "cross-site"
    )
      return { device: null };
    const approvedOrigin =
      [...this.pending.values()].some(
        (grant) => grant.expiresAt > this.now() && grant.origin === origin,
      ) || this.devices().some((device) => device.origin === origin);
    if (!origin || !approvedOrigin) reject(403, "This website has no local pairing approval.");
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-expose-headers", "X-Tot-Instance");
    res.setHeader("x-tot-instance", this.instanceId);
    if (req.method === "OPTIONS") {
      const requestedHeaders = req.headers["access-control-request-headers"];
      const requestedMethod = req.headers["access-control-request-method"];
      if (
        (requestedHeaders != null && typeof requestedHeaders !== "string") ||
        typeof requestedMethod !== "string"
      )
        reject(403, "Preflight rejected.");
      const headers = (requestedHeaders ?? "")
        .toLowerCase()
        .split(",")
        .map((value: string) => value.trim())
        .filter(Boolean);
      if (
        !["GET", "POST"].includes(requestedMethod) ||
        headers.some(
          (header: string) =>
            ![
              "authorization",
              "content-type",
              "x-tot-instance",
              "x-tot-request",
              "x-tot-file-name",
              "x-tot-client",
            ].includes(header),
        )
      )
        reject(403, "Preflight rejected.");
      res.writeHead(204, {
        "access-control-allow-methods": "GET, POST",
        "access-control-allow-headers":
          "Authorization, Content-Type, X-Tot-Instance, X-Tot-Request, X-Tot-File-Name, X-Tot-Client",
      });
      res.end();
      return null;
    }
    if (req.headers["x-tot-instance"] !== this.instanceId) reject(401, "Wrong Tot instance.");
    if ([...url.searchParams.keys()].some((key) => /token|credential|code|secret/i.test(key)))
      reject(400, "Credentials must not appear in URLs.");
    if (
      url.pathname === "/pairing/exchange" &&
      req.method === "POST" &&
      !req.headers.authorization
    ) {
      await this.exchange(req, res);
      return null;
    }
    const token = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
    const device = token
      ? this.devices().find((device: { tokenHash: string }) => device.tokenHash === digest(token))
      : null;
    if (!this.active(device) || device.origin !== origin)
      reject(401, "Machine access expired or was revoked. Pair again on the host.");
    if (url.pathname === "/pairing/revoke" && req.method === "POST") {
      json(res, 200, this.revoke(device.deviceId));
      return null;
    }
    const scope =
      req.method === "GET" && readablePath(url.pathname) ? "read" : writes[url.pathname];
    if (!scope || !["GET", "POST"].includes(req.method ?? "") || !device.scopes.includes(scope))
      reject(403, "This device has not been approved for this action.");
    this.deviceCookie(res, device, token!);
    return { device };
  }
  stream(
    device: PairedDevice | null | undefined,
    response: { end(): unknown; once(event: "close", callback: () => void): unknown },
  ) {
    if (!device) return;
    const streams = this.streams.get(device.deviceId) ?? new Set();
    streams.add(response);
    this.streams.set(device.deviceId, streams);
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const expire = () => {
      if (device.expiresAt === null) return;
      const remaining = device.expiresAt - this.now();
      if (remaining <= 0) {
        response.end();
        return;
      }
      expiry = setTimeout(expire, Math.min(remaining, 2147483647));
      expiry.unref();
    };
    expire();
    response.once("close", () => {
      clearTimeout(expiry);
      streams.delete(response);
      if (!streams.size) this.streams.delete(device.deviceId);
    });
  }
  async control(directory: string) {
    this.controlServer = createServer((socket) => {
      socket.setTimeout(5000, () => socket.destroy());
      let input = "";
      let done = false;
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        if (done) return;
        input += chunk;
        if (input.length > 8192) {
          socket.destroy();
          return;
        }
        if (!input.includes("\n")) return;
        done = true;
        try {
          const command: unknown = JSON.parse(input);
          if (!isRecord(command)) throw new Error("Invalid pairing command.");
          const result =
            command.command === "grant"
              ? this.approve({
                  origin: command.origin,
                  label: command.label,
                  access: command.access,
                })
              : command.command === "list"
                ? this.list()
                : command.command === "revoke"
                  ? this.revoke(command.deviceId)
                  : null;
          if (!result) throw new Error();
          socket.end(`${JSON.stringify(result)}\n`);
        } catch {
          socket.end(
            '{"error":"Local pairing command failed. Check origin, access, and device ID."}\n',
          );
        }
      });
    });
    const path = join(directory, "pairing.sock");
    // A crashed host leaves its socket file behind. Remove it only when nothing answers on it.
    const live = await new Promise<boolean>((resolve) => {
      const probe = createConnection(path);
      probe.once("connect", () => (probe.destroy(), resolve(true)));
      probe.once("error", () => resolve(false));
    });
    if (live) throw new Error("Another Tot host is already using this data folder.");
    rmSync(path, { force: true });
    await new Promise<void>((resolve, reject) => {
      this.controlServer!.once("error", reject);
      this.controlServer!.listen(path, resolve);
    });
    chmodSync(path, 0o600);
  }
  close() {
    this.controlServer?.close();
    for (const streams of this.streams.values()) for (const response of streams) response.end();
  }
}

export function pairingCommand<C extends PairingCommand>(
  directory: string,
  command: C,
): Promise<PairingCommandResult<C>> {
  return new Promise<PairingCommandResult<C>>((resolve, reject) => {
    const socket = createConnection(join(directory, "pairing.sock"));
    let input = "";
    socket.setTimeout(5000, () => socket.destroy(new Error("Local pairing control timed out.")));
    socket.on("connect", () => socket.write(`${JSON.stringify(command)}\n`));
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      input += chunk;
    });
    socket.on("end", () => {
      try {
        const result: unknown = JSON.parse(input);
        if (!isRecord(result)) throw new Error("Invalid pairing result.");
        if (typeof result.error === "string") reject(new Error(result.error));
        else resolve(result as PairingCommandResult<C>);
      } catch {
        reject(new Error("Local pairing control returned an invalid response."));
      }
    });
  });
}
export function saveInvitation(file: PathOrFileDescriptor, invitation: unknown) {
  writeFileSync(file, JSON.stringify(invitation), { flag: "wx", mode: 0o600 });
}
