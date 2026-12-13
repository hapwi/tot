import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { isRecord } from "../shared/json.ts";
import type { ChatEvent47, ChatOutput45 } from "../shared/chat-contracts.ts";
import type { T3ChatClient } from "./t3-client.ts";

type SimulatorAccess = {
  owner: string;
  canControl: boolean;
  active: () => boolean;
};

type Input = {
  socket: WebSocket;
  orientation: string;
  portraitBuffer: boolean;
};

type Viewer = {
  owner: string;
  environment: string;
  session: ChatOutput45;
  input?: Promise<Input>;
  close: Set<() => void>;
  ownsSession: boolean;
};

const ORIENTATIONS = ["portrait", "landscape_left", "portrait_upside_down", "landscape_right"] as const;

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

function identifier(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.length > 256 ||
      // oxlint-disable-next-line no-control-regex -- Explicitly filter control bytes.
      /[\u0000-\u001f\u007f/\\]/.test(value))
    fail("Choose a listed simulator and Mac.");
  return value;
}

function coordinate(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)
    fail("Simulator touch must be within the screen.");
  return value;
}

type Control =
  | { type: "touch"; phase: "begin" | "move" | "end"; x: number; y: number }
  | { type: "key"; phase: "down" | "up"; usage: number }
  | { type: "home" | "rotate" };

function command(value: Record<string, unknown>): Control {
  if (value.type === "touch" && (value.phase === "begin" || value.phase === "move" || value.phase === "end"))
    return { type: "touch", phase: value.phase, x: coordinate(value.x), y: coordinate(value.y) };
  if (
    value.type === "key" && (value.phase === "down" || value.phase === "up") &&
    typeof value.usage === "number" && Number.isInteger(value.usage) &&
    ((value.usage >= 4 && value.usage <= 115) || (value.usage >= 224 && value.usage <= 231))
  )
    return { type: "key", phase: value.phase, usage: value.usage };
  if (value.type === "home" || value.type === "rotate") return { type: value.type };
  return fail("Choose a supported simulator input.");
}

function rawPoint(input: Input, x: number, y: number) {
  if (!input.portraitBuffer) return { x, y };
  switch (input.orientation) {
    case "landscape_left": return { x: y, y: 1 - x };
    case "landscape_right": return { x: 1 - y, y: x };
    case "portrait_upside_down": return { x: 1 - x, y: 1 - y };
    default: return { x, y };
  }
}

/** A Rune viewer is tied to the exact opened iOS session, environment, and Tot device.
 *  The owned T3 backend retains permission and device-readiness checks for every operation. */
export class WorkbenchSimulator {
  #viewers = new Map<string, Viewer>();
  #state: ChatEvent47 | undefined;
  #environment: string | undefined;
  #latest?: { ready: Promise<ChatEvent47>; abort: AbortController };
  #opening = new Set<string>();
  #connectingMac = false;

  private readonly rpc: T3ChatClient;
  private readonly currentThread: () => string | undefined;

  constructor(rpc: T3ChatClient, currentThread: () => string | undefined) {
    this.rpc = rpc;
    this.currentThread = currentThread;
  }

  async state() {
    const environment = this.rpc.runtime().environmentId;
    if (this.#environment !== environment) {
      this.#latest?.abort.abort();
      this.#latest = undefined;
      this.#state = undefined;
      this.#environment = environment;
      for (const id of this.#viewers.keys()) this.discard(id);
    }
    if (!this.#latest) {
      const abort = new AbortController();
      const { promise: ready, resolve, reject } = Promise.withResolvers<ChatEvent47>();
      const request = { ready, abort };
      this.#latest = request;
      // State is used for every media/input request. Do not re-scan Macs for each frame.
      void this.rpc.request("subscribeDeviceState", {}, {
        signal: abort.signal, timeoutMs: 10000, onItem: (state) => {
          if (this.#latest !== request) return;
          this.#state = state;
          resolve(state);
          for (const [id, viewer] of this.#viewers)
            if (!this.sessionPresent(viewer)) this.discard(id);
        },
      }).then(
        () => reject(new Error("The simulator state stream ended.")),
        reject,
      ).finally(() => {
        if (this.#latest === request) {
          this.#state = undefined;
          this.#latest = undefined;
          for (const id of this.#viewers.keys()) this.discard(id);
        }
      });
      const timeout = setTimeout(() => {
        if (!this.#state && this.#latest === request) {
          reject(new Error("The simulator state was not available."));
          abort.abort();
        }
      }, 10000);
      timeout.unref();
      void ready.finally(() => clearTimeout(timeout)).catch(() => {});
    }
    return this.#state ?? this.#latest.ready;
  }

  private sessionPresent(viewer: Viewer) {
    const s = viewer.session;
    try {
      if (this.rpc.runtime().environmentId !== viewer.environment) return false;
    } catch {
      return false;
    }
    return this.#state?.sessions.some((session) => session.platform === "ios" &&
      session.threadId === s.threadId && session.hostId === s.hostId &&
      session.deviceId === s.deviceId && session.openedAt === s.openedAt);
  }

  private discard(id: string) {
    const viewer = this.#viewers.get(id);
    if (!viewer) return;
    this.#viewers.delete(id);
    for (const close of viewer.close) close();
    void viewer.input?.then((input) => input.socket.close(), () => {});
  }

  private async viewer(id: unknown, access: SimulatorAccess) {
    if (typeof id !== "string") fail("Open the simulator before using its screen.");
    await this.state();
    const viewer = this.#viewers.get(id);
    if (
      !access.active() || !viewer || viewer.owner !== access.owner ||
      viewer.environment !== this.#environment || !this.sessionPresent(viewer)
    ) fail("That simulator session is no longer open on this device.", 404);
    return viewer;
  }

  async inventory(access: SimulatorAccess) {
    const state = await this.state();
    if (!access.active()) fail("Reconnect to Tot to view simulators.", 403);
    return {
      devices: state.devices.filter((device) => device.platform === "ios" && !device.physical),
      hostStatus: state.hostStatus,
      hostStatusDetail: state.hostStatusDetail,
      hosts: state.hosts.filter((host) => host.platforms.some((p) => p.platform === "ios")),
      hostStatuses: state.hostStatuses,
      iosRuntimeSetup: state.iosRuntimeSetup,
      canControl: access.canControl,
      agentAccessEnabled: state.agentAccessEnabled,
    };
  }

  async operate(value: unknown, access: SimulatorAccess) {
    if (!access.canControl || !access.active()) fail("Simulator controls require full control of this Tot host.", 403);
    if (!isRecord(value)) fail("Choose a simulator action.");
    if (value.action === "discover") {
      await this.rpc.request("device.list", {}, { timeoutMs: 180_000 });
      return this.inventory(access);
    }
    if (value.action === "configure") {
      if (typeof value.enabled !== "boolean" && typeof value.agentAccessEnabled !== "boolean")
        fail("Choose a simulator setting.");
      await this.rpc.request("device.configure", {
        ...(typeof value.enabled === "boolean" ? { enabled: value.enabled } : {}),
        ...(typeof value.agentAccessEnabled === "boolean" ? { agentAccessEnabled: value.agentAccessEnabled } : {}),
      }, { mutation: true });
      return this.inventory(access);
    }
    if (value.action === "connect") {
      const host = value.host;
      const user = value.user;
      if (typeof host !== "string" || host.length > 253 || !/^[a-z\d][a-z\d._-]*$/i.test(host) ||
          (value.alias !== true && (typeof user !== "string" || !/^[a-z\d_][a-z\d_.-]{0,63}$/i.test(user))))
        fail("Use the Mac’s short username and Tailscale hostname, or an existing SSH alias.");
      if (this.#connectingMac) fail("Another Mac connection is already being checked.", 409);
      this.#connectingMac = true;
      try {
        const target = value.alias === true ? host : `${user}@${host}`;
        const environment = this.rpc.runtime().environmentId;
        const current = await this.rpc.request("server.getSettings", {});
        const old = current.deviceHosts?.find((mac) => mac.target === target);
        const candidate = old ?? { id: `mac-${randomUUID()}`, label: host, target };
        const verified = await this.rpc.request("device.testHost", candidate, { timeoutMs: 50_000 });
        const ios = verified.platforms.find((platform) => platform.platform === "ios");
        if (!ios?.available) fail(ios?.reason ?? "Xcode is not available on this Mac.");
        if (!access.active() || this.rpc.runtime().environmentId !== environment)
          fail("The Tot host changed while checking this Mac. Reconnect and try again.", 409);
        const latest = await this.rpc.request("server.getSettings", {});
        if (!latest.deviceHosts?.some((mac) => mac.target === target)) {
          if (!access.active()) fail("Reconnect to Tot to register a Mac.", 403);
          await this.rpc.request("server.updateSettings", {
            patch: { deviceHosts: [...(latest.deviceHosts ?? []), candidate] },
          }, { mutation: true });
        }
        if (!access.active()) fail("Reconnect to Tot to check the Mac.", 403);
        await this.rpc.request("device.configure", { enabled: true }, { mutation: true });
        await this.rpc.request("device.list", {}, { timeoutMs: 180_000 });
        return this.inventory(access);
      } finally {
        this.#connectingMac = false;
      }
    }
    if (value.action === "install") {
      const hostId = identifier(value.hostId);
      const state = await this.state();
      if (!state.hosts.some((host) => host.id === hostId && host.platforms.some((p) => p.platform === "ios")))
        fail("Choose a registered Mac.");
      if (!access.active()) fail("Reconnect to Tot to install a simulator runtime.", 403);
      await this.rpc.request("device.installIosRuntime", { hostId }, { mutation: true, timeoutMs: 600_000 });
      return this.inventory(access);
    }
    if (value.action === "open") {
      const hostId = identifier(value.hostId);
      const deviceId = identifier(value.deviceId);
      const state = await this.state();
      if (!state.devices.some((device) => device.hostId === hostId && device.id === deviceId &&
          device.platform === "ios" && !device.physical)) fail("Choose a listed iOS simulator.");
      const threadId = this.currentThread();
      const environment = this.#environment;
      if (!threadId || !environment) fail("Set up Tot Chat before opening a simulator.", 409);
      const ownership = JSON.stringify([hostId, deviceId]);
      if (this.#opening.has(ownership) || [...this.#viewers.values()].some((viewer) =>
        viewer.session.hostId === hostId && viewer.session.deviceId === deviceId))
        fail("That simulator is already open or opening in another Tot viewer.", 409);
      if (this.#viewers.size + this.#opening.size >= 32) fail("Close a simulator tab before opening another.", 429);
      if (!access.active()) fail("Reconnect to Tot to open a simulator.", 403);
      this.#opening.add(ownership);
      try {
        const existing = state.sessions.find((s) => s.platform === "ios" &&
          s.hostId === hostId && s.deviceId === deviceId);
        const session = existing ?? await this.rpc.request("device.open", {
          threadId, hostId, deviceId, platform: "ios", openedBy: "user",
        }, { mutation: true, timeoutMs: 240_000 });
        if (access.owner && access.active() && this.rpc.runtime().environmentId === environment &&
            session.hostId === hostId && session.deviceId === deviceId && (existing || session.threadId === threadId) &&
            session.platform === "ios") {
          const viewer: Viewer = { owner: access.owner, environment, session, close: new Set(), ownsSession: !existing };
          if (!this.sessionPresent(viewer)) {
            // RPC and subscription events have separate delivery. Only wait for the exact receipt.
            for (let i = 0; i < 20 && !this.sessionPresent(viewer) && access.active(); i++)
              await new Promise((resolve) => setTimeout(resolve, 25));
          }
          if (access.active() && this.sessionPresent(viewer)) {
            const id = randomUUID();
            this.#viewers.set(id, viewer);
            return { sessionId: id };
          }
        }
        fail("The opened simulator session could not be confirmed. Refresh its status.", 409);
      } finally {
        this.#opening.delete(ownership);
      }
    }
    if (value.action === "close") {
      const viewer = await this.viewer(value.sessionId, access);
      const { hostId, threadId, deviceId, openedAt } = viewer.session;
      this.discard(value.sessionId as string);
      if (viewer.ownsSession)
        await this.rpc.request("device.close", { hostId, threadId, deviceId, openedAt, shutdown: false },
          { mutation: true });
      return { closed: true };
    }
    if (value.action === "input") {
      const control = command(value);
      const viewer = await this.viewer(value.sessionId, access);
      const input = await (viewer.input ??= this.connectInput(viewer).catch((error) => {
        viewer.input = undefined;
        throw error;
      }));
      await this.viewer(value.sessionId, access);
      if (input.socket.readyState !== WebSocket.OPEN || input.socket.bufferedAmount > 65536)
        fail("The simulator is reconnecting input.", 503);
      const send = (tag: number, payload: object) =>
        input.socket.send(Buffer.concat([Buffer.of(tag), Buffer.from(JSON.stringify(payload))]));
      if (control.type === "touch") send(0x03, { type: control.phase, ...rawPoint(input, control.x, control.y) });
      else if (control.type === "key") send(0x06, { type: control.phase, usage: control.usage });
      else if (control.type === "home") send(0x04, { button: "home" });
      else {
        const index = ORIENTATIONS.findIndex((it) => it === input.orientation);
        const orientation = ORIENTATIONS[(index + 1) % ORIENTATIONS.length]!;
        input.orientation = orientation;
        send(0x07, { orientation });
      }
      return { accepted: true };
    }
    fail("Choose a supported simulator action.");
  }

  private async connectInput(viewer: Viewer) {
    const socket = await this.rpc.simulatorInput(viewer.session.hostId, viewer.session.deviceId);
    socket.binaryType = "arraybuffer";
    const { promise: ready, resolve, reject } = Promise.withResolvers<void>();
    const input: Input = { socket, orientation: "portrait", portraitBuffer: true };
    const timer = setTimeout(() => {
      reject(new Error("The Mac did not admit simulator input."));
      socket.close();
    }, 8000);
    socket.addEventListener("message", (event) => {
      if (!(event.data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(event.data);
      if (bytes[0] === 0x83) resolve();
      if (bytes[0] === 0x82) {
        try {
          const config: unknown = JSON.parse(Buffer.from(bytes.subarray(1)).toString("utf8"));
          if (!isRecord(config)) return;
          if (config.inputUnavailable === true) {
            reject(new Error("Input is unavailable on this simulator."));
            socket.close();
          }
          if (typeof config.orientation === "string") input.orientation = config.orientation;
          if (typeof config.width === "number" && typeof config.height === "number")
            input.portraitBuffer = config.width <= config.height;
        } catch {}
      }
    });
    const end = () => { viewer.input = undefined; reject(new Error("The simulator input disconnected.")); };
    socket.addEventListener("error", end, { once: true });
    socket.addEventListener("close", end, { once: true });
    try {
      await ready;
      return input;
    } finally {
      clearTimeout(timer);
    }
  }

  async media(res: ServerResponse, id: string | null, kind: "stream" | "screenshot", access: SimulatorAccess) {
    const viewer = await this.viewer(id, access);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    viewer.close.add(cancel);
    res.once("close", cancel);
    const deadline = setTimeout(cancel, kind === "screenshot" ? 15000 : 8000);
    const recheck = setInterval(() => {
      if (!access.active() || !this.sessionPresent(viewer)) cancel();
    }, 1000);
    recheck.unref();
    try {
      const upstream = await this.rpc.simulatorMedia(viewer.session.hostId, viewer.session.deviceId, kind, controller.signal);
      const contentType = upstream.headers.get("content-type") ?? "";
      if (!upstream.ok || !upstream.body ||
          !(kind === "stream" ? contentType.startsWith("multipart/x-mixed-replace;") : contentType === "image/png")) {
        await upstream.body?.cancel();
        fail("The Mac could not supply the simulator screen.", 502);
      }
      clearTimeout(deadline);
      await this.viewer(id, access);
      if (res.destroyed) return;
      res.writeHead(200, { "content-type": contentType, "cache-control": "private, no-store, no-transform",
        "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff" });
      let bytes = 0;
      const reader = upstream.body.getReader();
      try {
        while (!controller.signal.aborted) {
          const next = await reader.read();
          if (next.done) break;
          if (!access.active() || !this.sessionPresent(viewer)) break;
          if (kind === "screenshot" && (bytes += next.value.length) > 16 * 1024 * 1024) break;
          if (!res.write(next.value))
            await new Promise<void>((resolve) => {
              const done = () => { res.off("drain", done); res.off("close", done); resolve(); };
              res.once("drain", done);
              res.once("close", done);
            });
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      res.end();
    } catch (error) {
      if (res.headersSent) res.end();
      else if (!res.destroyed) throw error;
    } finally {
      cancel();
      clearTimeout(deadline);
      clearInterval(recheck);
      viewer.close.delete(cancel);
      res.off("close", cancel);
    }
  }
}
