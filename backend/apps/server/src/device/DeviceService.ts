import {
  type DeviceActionInput,
  type DeviceCloseInput,
  type DeviceConfigureInput,
  type DeviceDetail,
  type DeviceDetailInput,
  type DeviceError,
  type DeviceHostId,
  type DeviceId,
  DeviceBootError,
  DeviceHostUnavailableError,
  DeviceNotFoundError,
  DeviceOperationError,
  type DeviceOpenInput,
  type DevicePlatform,
  DevicePlatformUnavailableError,
  type DeviceServiceState,
  type DeviceSession,
  type DeviceShutdownInput,
  type DeviceSummary,
  type SshDeviceHostConfig,
  type DeviceHostSummary,
  LOCAL_DEVICE_HOST_ID,
  type ThreadId,
} from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import { resolveNodeExecutable, nodeRuntimeUnavailableMessage } from "@t3tools/shared/nodeRuntime";
import * as Path from "effect/Path";
import { ensureAgentDevice, ensureDeviceHub } from "./DeviceToolchain.ts";
import * as ServerConfig from "../config.ts";
import {
  agentDeviceConfigPath,
  agentDeviceSession,
  writeAgentDeviceConfig,
} from "./AgentDeviceTarget.ts";
import * as Context from "effect/Context";
import * as Crypto from "@t3tools/shared/crypto";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as ServerSettings from "../serverSettings.ts";
import { isLocalSshDeviceHost, remoteSshDeviceHosts } from "./localSshDeviceHost.ts";

import { readDeviceDetail, runDeviceAction } from "./DeviceActions.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as DeviceHost from "./DeviceHost.ts";
import * as SshDeviceHost from "./SshDeviceHost.ts";
import * as Exit from "effect/Exit";
import * as LocalDeviceHost from "./LocalDeviceHost.ts";

export const DEVICE_HUB_ROUTE_PREFIX = "/api/device-hub";

const BOOT_TIMEOUT = Duration.minutes(3);
const SCREENSHOT_TIMEOUT = Duration.seconds(20);

const HubDevice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  platform: Schema.Literals(["ios", "android"]),
  booted: Schema.Boolean,
  physical: Schema.Boolean,
});
const HubDeviceList = Schema.Struct({
  simulators: Schema.Array(HubDevice),
  emulators: Schema.Array(HubDevice),
  errors: Schema.optional(Schema.Array(Schema.Struct({ message: Schema.String }))),
});
const HubActionResult = Schema.Struct({
  ok: Schema.Boolean,
  id: Schema.optional(Schema.String),
  serial: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const SimctlDeviceInventory = Schema.Struct({
  devices: Schema.Record(Schema.String, Schema.Array(Schema.Unknown)),
});
const SimctlDevice = Schema.Struct({
  udid: Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)),
  name: Schema.String.check(Schema.isNonEmpty()),
  state: Schema.String,
  isAvailable: Schema.Literal(true),
});

function availableIosSimulators(stdout: string, hostId: DeviceHostId): DeviceSummary[] {
  try {
    const { devices } = Schema.decodeUnknownSync(SimctlDeviceInventory)(JSON.parse(stdout));
    return Object.entries(devices).flatMap(([runtime, entries]) => {
      const version = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-(\d+(?:-\d+)*)$/.exec(runtime)?.[1];
      if (!version) return [];
      return entries.flatMap((entry) => {
        const decoded = Schema.decodeUnknownResult(SimctlDevice)(entry);
        if (decoded._tag !== "Success") return [];
        const device = decoded.success;
        return [{
          id: device.udid as DeviceId,
          hostId,
          name: device.name,
          platform: "ios" as const,
          version: `iOS ${version.replaceAll("-", ".")}`,
          booted: device.state.toLowerCase() === "booted",
          physical: false,
        }];
      });
    });
  } catch {
    // Preserve listings from the hub if the optional native inventory failed to decode.
    return [];
  }
}

export interface DeviceScreenshot {
  readonly device: DeviceSummary;
  readonly png: Uint8Array;
}

export interface DeviceReadiness extends DeviceHost.DeviceHostReady {
  readonly hostId: DeviceHostId;
}

export interface DeviceAgentReadiness extends DeviceReadiness {
  readonly agentDevice: DeviceHost.AgentDeviceEndpoint;
}

export class DeviceService extends Context.Service<
  DeviceService,
  {
    readonly agentCli: Effect.Effect<string, DeviceError>;
    readonly testHost: (
      config: SshDeviceHostConfig,
    ) => Effect.Effect<DeviceHostSummary, DeviceError>;
    readonly agentTarget: (input: {
      threadId: ThreadId;
      hostId: DeviceHostId;
      deviceId: DeviceId;
    }) => Effect.Effect<ReadonlyArray<string>, DeviceError>;
    readonly state: Effect.Effect<DeviceServiceState>;
    readonly subscribe: Effect.Effect<PubSub.Subscription<DeviceServiceState>, never, Scope.Scope>;
    readonly configure: (
      input: DeviceConfigureInput,
    ) => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly list: Effect.Effect<DeviceServiceState, DeviceError>;
    readonly updateTool: (tool: "hub" | "agent") => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly inspect: Effect.Effect<DeviceServiceState>;
    readonly retryHost: (hostId: DeviceHostId) => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly installIosRuntime: (hostId: DeviceHostId) => Effect.Effect<void, DeviceError>;
    readonly open: (input: DeviceOpenInput) => Effect.Effect<DeviceSession, DeviceError>;
    readonly close: (input: DeviceCloseInput) => Effect.Effect<void, DeviceError>;
    readonly shutdown: (input: DeviceShutdownInput) => Effect.Effect<void, DeviceError>;
    readonly detail: (input: DeviceDetailInput) => Effect.Effect<DeviceDetail, DeviceError>;
    readonly action: (input: DeviceActionInput) => Effect.Effect<DeviceDetail, DeviceError>;
    readonly screenshot: (input: {
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<DeviceScreenshot, DeviceError>;
    readonly readiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness, DeviceError>;
    readonly readinessIfSupported: (
      hostId?: DeviceHostId,
    ) => Effect.Effect<DeviceReadiness | null, DeviceError>;
    readonly agentReadinessIfSupported: (
      hostId?: DeviceHostId,
    ) => Effect.Effect<DeviceAgentReadiness | null, DeviceError>;
    readonly currentReadiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness | null>;
    readonly sessionsForThread: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<DeviceSession>>;
  }
>()("t3/device/DeviceService") {}

interface ServiceState {
  readonly state: DeviceServiceState;
}

const vendorPrefix = (platform: DevicePlatform) =>
  platform === "ios" ? "/vendor/serve-sim" : "/vendor/serve-emu";

export const makeWithHosts = Effect.fn("DeviceService.makeWithHosts")(function* (
  hosts: ReadonlyMap<DeviceHostId, DeviceHost.DeviceHost["Service"]>,
  testHost: DeviceService["Service"]["testHost"] = (host) =>
    Effect.fail(
      new DeviceHostUnavailableError({
        hostId: host.id,
        reason: "SSH probing is unavailable in this device service.",
      }),
    ),
  configureAgent: (
    hostId: DeviceHostId,
    ready: DeviceHost.DeviceHostAgentReady,
  ) => Effect.Effect<string, DeviceError> = (hostId) =>
    Effect.fail(
      new DeviceHostUnavailableError({
        hostId,
        reason: "Agent configuration is unavailable in this device service.",
      }),
    ),
  installTool?: (tool: "hub" | "agent") => Effect.Effect<unknown, DeviceError>,
) {
  const settings = yield* ServerSettings.ServerSettingsService;
  const crypto = yield* Crypto.Crypto;
  const lifecycleLock = yield* Semaphore.make(1);
  const readDeviceSettings = settings.getSettings.pipe(
    Effect.map((value) => ({
      enabled: value.enableDeviceSupport,
      agentAccessEnabled: value.enableAgentDeviceAccess,
      onboardingCompleted: value.deviceOnboardingCompleted,
    })),
    Effect.mapError(
      (cause) =>
        new DeviceOperationError({ operation: "settings", reason: "settings_failed", cause }),
    ),
  );
  const initialSettings = yield* readDeviceSettings;

  const httpClient = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);
  const statePubSub = yield* PubSub.unbounded<DeviceServiceState>();
  const initialHosts = yield* Effect.forEach(hosts.values(), (host) => host.summary);
  let publishedHosts = new Map(hosts);
  const stateRef = yield* SynchronizedRef.make<ServiceState>({
    state: {
      supportsHostRetry: true,
      supportsToolUpdate: installTool !== undefined,
      supportsToolInspection: true,
      hosts: initialHosts,
      hostStatus: initialSettings.enabled ? "idle" : "disabled",
      hostStatuses: {},
      devices: [],
      sessions: [],
      onboardingCompleted: initialSettings.onboardingCompleted,
      agentAccessEnabled: initialSettings.agentAccessEnabled,
      hubBasePath: DEVICE_HUB_ROUTE_PREFIX,
      revision: 0,
    },
  });

  const publish = (update: (state: DeviceServiceState) => DeviceServiceState) =>
    SynchronizedRef.updateAndGetEffect(stateRef, ({ state }) => {
      const next = { ...update(state), revision: state.revision + 1 };
      return PubSub.publish(statePubSub, next).pipe(Effect.as({ state: next }));
    }).pipe(Effect.map(({ state }) => state));

  const resolveHost = (hostId: DeviceHostId | undefined) =>
    Effect.gen(function* () {
      const id = hostId ?? LOCAL_DEVICE_HOST_ID;
      const host = hosts.get(id);
      if (!host) {
        return yield* new DeviceHostUnavailableError({ hostId: id, reason: "Unknown host." });
      }
      return host;
    });

  const setHostStatus = (
    hostId: DeviceHostId,
    status: DeviceServiceState["hostStatuses"][string],
  ) =>
    Effect.suspend(() =>
      !hosts.has(hostId)
        ? SynchronizedRef.get(stateRef).pipe(Effect.map(({ state }) => state))
        : publish((state) => ({
            ...state,
            ...(hostId === LOCAL_DEVICE_HOST_ID
              ? { hostStatus: status.status, hostStatusDetail: status.detail }
              : {}),
            hostStatuses: { ...state.hostStatuses, [hostId]: status },
          })),
    );

  const readiness: DeviceService["Service"]["readiness"] = Effect.fn("DeviceService.readiness")(
    function* (hostId) {
      const host = yield* resolveHost(hostId);
      if (!(yield* readDeviceSettings).enabled) {
        return yield* new DeviceHostUnavailableError({
          hostId: host.id,
          reason:
            "Device support is off. Enable it in the Device panel before installing or starting device tools.",
        });
      }
      const ready = yield* host
        .ensureReady((status, detail) =>
          setHostStatus(host.id, { status, detail }).pipe(Effect.asVoid),
        )
        .pipe(
          Effect.tapError((error) =>
            setHostStatus(host.id, { status: "failed", detail: error.message }),
          ),
          Effect.mapError(
            (error) =>
              new DeviceHostUnavailableError({
                hostId: host.id,
                reason:
                  error._tag === "NodeRuntimeUnavailableError"
                    ? nodeRuntimeUnavailableMessage("Local device support")
                    : error.step === "probe"
                      ? "Could not connect to this host over SSH."
                      : error.detail ?? `Device support failed during ${error.step}.`,
                cause: error,
              }),
          ),
        );
      if (hosts.get(host.id) !== host)
        return yield* new DeviceHostUnavailableError({
          hostId: host.id,
          reason: "Host configuration changed. Retry the operation.",
        });
      const { state } = yield* SynchronizedRef.get(stateRef);
      if (state.hostStatuses[host.id]?.status !== "ready") {
        yield* setHostStatus(host.id, { status: "ready" });
      }
      return { hostId: host.id, ...ready };
    },
    lifecycleLock.withPermit,
  );

  const readinessIfSupported: DeviceService["Service"]["readinessIfSupported"] = Effect.fn(
    "DeviceService.readinessIfSupported",
  )(function* (hostId) {
    if (!(yield* readDeviceSettings).enabled) return null;
    const host = yield* resolveHost(hostId);
    const summary = yield* host.summary;
    if (summary.kind === "local" && !summary.platforms.some((platform) => platform.available))
      return null;
    return yield* readiness(host.id);
  });

  const agentReadinessIfSupported: DeviceService["Service"]["agentReadinessIfSupported"] =
    Effect.fn("DeviceService.agentReadinessIfSupported")(function* (hostId) {
      const deviceSettings = yield* readDeviceSettings;
      if (!deviceSettings.enabled || !deviceSettings.agentAccessEnabled) return null;
      const host = yield* resolveHost(hostId);
      const summary = yield* host.summary;
      if (summary.kind === "local" && !summary.platforms.some((platform) => platform.available))
        return null;
      const ready = yield* host
        .ensureAgentReady((phase, detail) =>
          setHostStatus(host.id, { status: phase, detail }).pipe(Effect.asVoid),
        )
        .pipe(
          Effect.tapError((error) =>
            setHostStatus(host.id, { status: "failed", detail: error.message }),
          ),
          Effect.mapError(
            (error) =>
              new DeviceHostUnavailableError({
                hostId: host.id,
                reason:
                  error._tag === "NodeRuntimeUnavailableError"
                    ? nodeRuntimeUnavailableMessage("Local device support")
                    : error._tag === "DeviceHostTimeoutError"
                      ? `Agent tools did not start within ${error.timeoutMs} ms.`
                      : error._tag === "AgentDeviceStartError"
                        ? error.message
                        : error.step === "probe"
                          ? "Could not connect to this host over SSH."
                          : error.detail ?? `Device support failed during ${error.step}.`,
                cause: error,
              }),
          ),
        );
      const hostSummaries = yield* Effect.forEach(hosts.values(), (candidate) => candidate.summary);
      yield* publish((state) => ({ ...state, hosts: hostSummaries }));
      yield* setHostStatus(host.id, { status: "ready" });
      return { hostId: host.id, ...ready };
    }, lifecycleLock.withPermit);

  const currentReadiness: DeviceService["Service"]["currentReadiness"] = (hostId) =>
    resolveHost(hostId).pipe(
      Effect.flatMap((host) =>
        host.current.pipe(Effect.map((ready) => (ready ? { hostId: host.id, ...ready } : null))),
      ),
      Effect.orElseSucceed(() => null),
    );

  const executeHub = (hub: DeviceHost.DeviceHubEndpoint, request: HttpClientRequest.HttpClientRequest) =>
    httpClient.execute(hub.token ? HttpClientRequest.bearerToken(request, hub.token) : request);

  const hubJson = <A, I>(
    hub: DeviceHost.DeviceHubEndpoint,
    request: HttpClientRequest.HttpClientRequest,
    schema: Schema.Codec<A, I>,
    operation: string,
    timeout: Duration.Input = Duration.seconds(15),
  ) =>
    executeHub(hub, request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
      Effect.scoped,
      Effect.timeout(timeout),
      Effect.mapError(
        (cause) =>
          new DeviceOperationError({
            operation,
            reason: "request_failed",
            cause,
          }),
      ),
    );

  const fetchDevices = Effect.fn("DeviceService.fetchDevices")(function* (ready: DeviceReadiness) {
    const list = yield* hubJson(
      ready.hub,
      HttpClientRequest.get(`${ready.hub.origin}/api/devices`),
      HubDeviceList,
      "list",
    );
    const toSummary = (device: typeof HubDevice.Type): DeviceSummary => ({
      hostId: ready.hostId,
      id: device.id,
      platform: device.platform,
      name: device.name,
      version: device.version,
      booted: device.booted,
      physical: device.physical,
    });
    const devices = [...list.simulators, ...list.emulators].map(toSummary);
    const host = yield* resolveHost(ready.hostId);
    if ((yield* host.platformAvailability("ios")).available) {
      // The hub's grid omits simulators with no last boot/use date. Tot's picker
      // needs the full available inventory so it can boot one for the first time.
      const discovery = yield* ready.run(
        "xcrun", ["simctl", "list", "devices", "available", "--json"], { timeoutMs: 8_000 },
      ).pipe(Effect.result);
      if (discovery._tag === "Success" && discovery.success.code === 0) {
        const known = new Set(devices.filter((device) => device.platform === "ios").map((device) => device.id));
        for (const device of availableIosSimulators(discovery.success.stdout, ready.hostId)) {
          if (known.has(device.id)) continue;
          devices.push(device);
          known.add(device.id);
        }
      }
    }
    if ((yield* host.platformAvailability("android")).available) {
      const avds = yield* ready.run("emulator", ["-list-avds"]);
      if (avds.code !== 0) {
        return yield* new DeviceOperationError({
          operation: "list",
          reason: "command_failed",
          exitCode: avds.code,
          cause: avds,
        });
      }
      for (const name of avds.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)) {
        if (!devices.some((device) => device.platform === "android" && device.name === name)) {
          devices.push({
            hostId: ready.hostId,
            id: name,
            name,
            platform: "android",
            version: "Android",
            booted: false,
            physical: false,
          });
        }
      }
    }
    return { devices, detail: list.errors?.map((error) => error.message).join("\n") || undefined };
  });

  const refresh = Effect.fn("DeviceService.refresh")(function* (ready: DeviceReadiness) {
    const host = hosts.get(ready.hostId);
    const { devices, detail } = yield* fetchDevices(ready);
    const hostSummaries = yield* Effect.forEach(hosts.values(), (host) => host.summary);
    return yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        if (!(yield* readDeviceSettings).enabled || !host || hosts.get(ready.hostId) !== host)
          return (yield* SynchronizedRef.get(stateRef)).state;
        return yield* publish((state) => ({
          ...state,
          hosts: hostSummaries,
          ...(ready.hostId === LOCAL_DEVICE_HOST_ID ? { hostStatusDetail: detail } : {}),
          devices: [
            ...state.devices.filter((device) => device.hostId !== ready.hostId),
            ...devices,
          ],
          hostStatuses: {
            ...state.hostStatuses,
            [ready.hostId]: { status: "ready", ...(detail ? { detail } : {}) },
          },
        }));
      }),
    );
  });

  const list: DeviceService["Service"]["list"] = Effect.gen(function* () {
    if (!(yield* readDeviceSettings).enabled) return (yield* SynchronizedRef.get(stateRef)).state;
    yield* Effect.forEach(
      hosts.values(),
      (host) =>
        Effect.gen(function* () {
          const ready = yield* readinessIfSupported(host.id);
          if (ready) yield* refresh(ready);
        }).pipe(
          Effect.catch((error) =>
            setHostStatus(host.id, {
              status: "failed",
              detail: error._tag === "DeviceHostUnavailableError" ? error.reason : error.message,
            }),
          ),
        ),
      { concurrency: 4 },
    );
    return (yield* SynchronizedRef.get(stateRef)).state;
  }).pipe(Effect.withSpan("DeviceService.list"));

  const inspect = Effect.gen(function* () {
    yield* Effect.forEach(
      hosts.values(),
      (host) =>
        Effect.gen(function* () {
          const result = yield* (host.inspect ?? host.summary).pipe(Effect.result);
          if (hosts.get(host.id) !== host) return;
          if (result._tag === "Failure") {
            yield* publish((state) => ({
              ...state,
              hosts: state.hosts.map((value) =>
                value.id === host.id
                  ? {
                      ...value,
                      toolInspectionError:
                        "Cannot check versions. Reconnect the host and check again. Installed tools have not been changed.",
                    }
                  : value,
              ),
            }));
            return;
          }
          yield* publish((state) => ({
            ...state,
            hosts: state.hosts.map((value) => (value.id === host.id ? result.success : value)),
          }));
        }),
      { concurrency: 4 },
    );
    return (yield* SynchronizedRef.get(stateRef)).state;
  });

  const retryHost: DeviceService["Service"]["retryHost"] = Effect.fn("DeviceService.retryHost")(
    function* (hostId) {
      yield* resolveHost(hostId);
      if (!(yield* readDeviceSettings).enabled) return (yield* SynchronizedRef.get(stateRef)).state;
      yield* Effect.gen(function* () {
        const ready =
          (yield* agentReadinessIfSupported(hostId)) ?? (yield* readinessIfSupported(hostId));
        if (ready) yield* refresh(ready);
      }).pipe(
        Effect.catch((error) =>
          setHostStatus(hostId, {
            status: "failed",
            detail: error._tag === "DeviceHostUnavailableError" ? error.reason : error.message,
          }),
        ),
      );
      return (yield* SynchronizedRef.get(stateRef)).state;
    },
  );

  const configure: DeviceService["Service"]["configure"] = Effect.fn("DeviceService.configure")(
    function* (input) {
      const currentSettings = yield* readDeviceSettings;
      const nextEnabled = input.enabled ?? currentSettings.enabled;
      const nextAgentAccess = input.agentAccessEnabled ?? currentSettings.agentAccessEnabled;
      yield* lifecycleLock.withPermit(
        Effect.gen(function* () {
          yield* settings
            .updateSettings({
              ...(input.enabled === undefined ? {} : { enableDeviceSupport: input.enabled }),
              ...(input.agentAccessEnabled === undefined
                ? {}
                : { enableAgentDeviceAccess: input.agentAccessEnabled }),
              ...(input.onboardingCompleted === undefined
                ? {}
                : { deviceOnboardingCompleted: input.onboardingCompleted }),
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new DeviceOperationError({
                    operation: "configure",
                    reason: "settings_failed",
                    cause,
                  }),
              ),
            );
          if (!nextEnabled) {
            yield* Effect.forEach(hosts.values(), (host) => host.stop, { discard: true });
          } else if (input.agentAccessEnabled === false) {
            yield* Effect.forEach(hosts.values(), (host) => host.stopAgent, { discard: true });
          }
          yield* publish((state) => ({
            ...state,
            hostStatus: nextEnabled ? "idle" : "disabled",
            hostStatusDetail: undefined,
            hostStatuses: {},
            devices: nextEnabled ? state.devices : [],
            sessions: nextEnabled ? state.sessions : [],
            bootingDevices: nextEnabled ? state.bootingDevices : [],
            agentAccessEnabled: nextAgentAccess,
            onboardingCompleted: input.onboardingCompleted ?? state.onboardingCompleted,
          }));
        }),
      );
      if (nextEnabled && nextAgentAccess && input.agentAccessEnabled === true) {
        yield* agentReadinessIfSupported();
      }
      return yield* list;
    },
  );

  const findDevice = (
    state: DeviceServiceState,
    hostId: DeviceHostId,
    deviceId: DeviceId,
  ): DeviceSummary | undefined =>
    state.devices.find((device) => device.hostId === hostId && device.id === deviceId);

  const ensurePlatform = Effect.fn("DeviceService.ensurePlatform")(function* (
    host: DeviceHost.DeviceHost["Service"],
    platform: DevicePlatform,
  ) {
    const availability = yield* host.platformAvailability(platform);
    if (!availability.available) {
      return yield* new DevicePlatformUnavailableError({
        hostId: host.id,
        platform,
        reason: availability.reason ?? "Platform toolchain missing.",
      });
    }
  });

  const bootFailure = (
    ready: DeviceReadiness,
    device: DeviceSummary,
    diagnostic: string,
    cause: unknown,
  ) =>
    new DeviceBootError({
      hostId: ready.hostId,
      deviceId: device.id,
      reason: /insufficient.*(?:disk|space)|not enough.*(?:disk|space)|no space left/i.test(diagnostic)
        ? "disk_space"
        : /timed? out|timeout/i.test(diagnostic)
          ? "timeout"
          : "launch_failed",
      cause,
    });

  const attachIosStream = Effect.fn("DeviceService.attachIosStream")(function* (
    ready: DeviceReadiness,
    device: DeviceSummary,
  ) {
    // The grid start endpoint both boots the simulator and attaches capture.
    const prefix = `${ready.hub.origin}${vendorPrefix("ios")}`;
    const attach = yield* HttpClientRequest.post(`${prefix}/grid/api/start`).pipe(
      HttpClientRequest.bodyJson({ udid: device.id }),
      Effect.mapError(
        (cause) =>
          new DeviceOperationError({ operation: "attach stream", reason: "invalid_payload", cause }),
      ),
      Effect.flatMap((request) => executeHub(ready.hub, request)),
      // The hub includes a boot diagnostic in its non-2xx JSON response.
      Effect.flatMap((response) =>
        HttpClientResponse.schemaBodyJson(HubActionResult)(response).pipe(
          Effect.map((result) => ({
            ...result,
            ok: result.ok && response.status >= 200 && response.status < 300,
          })),
        ),
      ),
      Effect.scoped,
      Effect.timeout(BOOT_TIMEOUT),
      Effect.mapError((cause) =>
        device.booted
          ? new DeviceOperationError({ operation: "attach stream", reason: "request_failed", cause })
          : bootFailure(ready, device, String(cause), cause),
      ),
    );
    if (!attach.ok) {
      if (!device.booted) return yield* bootFailure(ready, device, attach.error ?? "", attach);
      return yield* new DeviceOperationError({
        operation: "attach stream",
        reason: "hub_rejected",
        cause: new Error(attach.error ?? "The Mac could not start screen capture."),
      });
    }

    // Keep the live feed sharp at desktop panel sizes without encoding the
    // whole Retina framebuffer for every update. PNG capture is independent.
    // An older helper that cannot tune its encoder can still serve the preview.
    yield* HttpClientRequest.patch(
      `${prefix}/helper/${encodeURIComponent(device.id)}/stream-settings`,
    ).pipe(
      HttpClientRequest.bodyJson({
        maxDimension: 1920,
        h264Bitrate: 8_000_000,
        h264Fps: 30,
        mjpegQuality: 0.9,
        mjpegFps: 24,
      }),
      Effect.flatMap((request) => executeHub(ready.hub, request)),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.scoped,
      Effect.timeout(Duration.seconds(3)),
      Effect.ignore,
    );
  });

  /**
   * Android AVDs change id when they boot (AVD name to emulator serial), so the
   * returned id is authoritative.
   */
  const boot = Effect.fn("DeviceService.boot")(function* (
    ready: DeviceReadiness,
    device: DeviceSummary,
  ) {
    const result = yield* HttpClientRequest.post(`${ready.hub.origin}/api/devices/boot`).pipe(
      HttpClientRequest.bodyJson({ platform: device.platform, id: device.id, name: device.name }),
      Effect.mapError(
        (cause) =>
          new DeviceOperationError({ operation: "boot", reason: "invalid_payload", cause }),
      ),
      Effect.flatMap((request) => hubJson(ready.hub, request, HubActionResult, "boot", BOOT_TIMEOUT)),
    );
    if (!result.ok) return yield* bootFailure(ready, device, result.error ?? "", result);
    return result.serial ?? result.id ?? device.id;
  });

  const open: DeviceService["Service"]["open"] = Effect.fn("DeviceService.open")(function* (input) {
    const host = yield* resolveHost(input.hostId);
    yield* ensurePlatform(host, input.platform);
    const ready = yield* readiness(host.id);
    let state = yield* refresh(ready);
    let device = findDevice(state, host.id, input.deviceId);
    if (!device) {
      return yield* new DeviceNotFoundError({ hostId: host.id, deviceId: input.deviceId });
    }
    if (!device.booted && input.boot !== false) {
      const booting = { ...device, threadId: input.threadId };
      yield* publish((current) => ({
        ...current,
        bootingDevices: [
          ...(current.bootingDevices ?? []).filter(
            (entry) => entry.hostId !== booting.hostId || entry.id !== booting.id,
          ),
          booting,
        ],
      }));
      const bootedId = yield* (device.platform === "ios"
        ? attachIosStream(ready, device).pipe(Effect.as(device.id))
        : boot(ready, device)
      ).pipe(
        Effect.ensuring(
          publish((current) => ({
            ...current,
            bootingDevices: (current.bootingDevices ?? []).filter(
              (entry) => entry.hostId !== booting.hostId || entry.id !== booting.id,
            ),
          })),
        ),
      );
      state = yield* refresh(ready);
      device = findDevice(state, host.id, bootedId) ?? findDevice(state, host.id, device.id);
      if (!device) {
        return yield* new DeviceNotFoundError({ hostId: host.id, deviceId: bootedId });
      }
    } else if (device.platform === "ios" && device.booted) {
      yield* attachIosStream(ready, device);
    }
    if (hosts.get(host.id) !== host)
      return yield* new DeviceHostUnavailableError({
        hostId: host.id,
        reason: "Host configuration changed. Retry the operation.",
      });
    const openedAt = DateTime.formatIso(yield* DateTime.now);
    const session: DeviceSession = {
      threadId: input.threadId,
      hostId: host.id,
      deviceId: device.id,
      platform: device.platform,
      openedAt,
      openedBy: input.openedBy ?? "user",
    };
    yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        if (!(yield* readDeviceSettings).enabled)
          return yield* new DeviceHostUnavailableError({
            hostId: host.id,
            reason: "Device support was turned off while the device was opening.",
          });
        yield* publish((current) => ({
          ...current,
          sessions: [
            ...current.sessions.filter(
              (existing) =>
                !(
                  existing.threadId === session.threadId &&
                  existing.hostId === session.hostId &&
                  existing.deviceId === session.deviceId
                ),
            ),
            session,
          ],
        }));
      }),
    );
    return session;
  });

  const shutdownDevice = Effect.fn("DeviceService.shutdownDevice")(function* (
    hostId: DeviceHostId,
    deviceId: DeviceId,
    platform: DevicePlatform,
  ) {
    const ready = yield* readiness(hostId);
    const postShutdown = (path: string, body: Record<string, string>) =>
      HttpClientRequest.post(`${ready.hub.origin}${path}`).pipe(
        HttpClientRequest.bodyJson(body),
        Effect.mapError(
          (cause) =>
            new DeviceOperationError({ operation: "shutdown", reason: "invalid_payload", cause }),
        ),
        Effect.flatMap((request) => hubJson(ready.hub, request, HubActionResult, "shutdown")),
        Effect.flatMap((result) =>
          result.ok
            ? Effect.void
            : Effect.fail(
                new DeviceOperationError({
                  operation: "shutdown",
                  reason: "hub_rejected",
                  cause: result,
                }),
              ),
        ),
      );
    // serve-sim's shutdown closes its in-process capture session before it runs
    // `simctl shutdown`; the hub's generic shutdown can leave that session cached
    // across a reboot. serve-sim runs simctl bare, though, so a simulator that is
    // already off fails there.
    yield* platform === "ios"
      ? postShutdown(`${vendorPrefix("ios")}/grid/api/shutdown`, { udid: deviceId }).pipe(
          Effect.catch((cause) =>
            fetchDevices(ready).pipe(
              Effect.flatMap(({ devices }) =>
                devices.find((device) => device.id === deviceId)?.booted === false
                  ? Effect.logInfo("iOS simulator was already shut down", { deviceId })
                  : Effect.fail(cause),
              ),
            ),
          ),
        )
      : postShutdown("/api/devices/shutdown", { platform, id: deviceId });
    yield* publish((state) => ({
      ...state,
      devices: state.devices.map((device) =>
        device.hostId === ready.hostId && device.id === deviceId
          ? { ...device, booted: false }
          : device,
      ),
      sessions: state.sessions.filter(
        (session) => !(session.hostId === ready.hostId && session.deviceId === deviceId),
      ),
    }));
    // Discovery can stall while an emulator saves its snapshot. A failed
    // refresh must not turn an accepted shutdown into an action failure.
    yield* refresh(ready).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Device discovery unavailable after shutdown", { cause }),
      ),
    );
  });

  const close: DeviceService["Service"]["close"] = Effect.fn("DeviceService.close")(
    function* (input) {
      const closing = yield* lifecycleLock.withPermit(Effect.gen(function* () {
        const { state } = yield* SynchronizedRef.get(stateRef);
        const matches = state.sessions.filter(
          (session) =>
            session.threadId === input.threadId &&
            (input.hostId === undefined || session.hostId === input.hostId) &&
            (input.deviceId === undefined || session.deviceId === input.deviceId) &&
            (input.openedAt === undefined || session.openedAt === input.openedAt),
        );
        for (const session of matches) {
          if (session.openedBy !== "agent") continue;
          const host = yield* resolveHost(session.hostId);
          const ready = yield* host.current;
          if (!ready && (yield* host.summary).kind === "ssh")
            return yield* new DeviceHostUnavailableError({
              hostId: session.hostId,
              reason: "The Mac is reconnecting. Try closing the simulator again when it reconnects.",
            });
          if (!ready?.releaseAgentSession) continue;
          const name = yield* agentDeviceSession(session.threadId, session.hostId, session.deviceId)
            .pipe(Effect.provideService(Crypto.Crypto, crypto));
          yield* ready.releaseAgentSession(name);
        }
        if (matches.length) {
          const closingSessions = new Set(matches);
          yield* publish((current) => ({
            ...current,
            sessions: current.sessions.filter((session) => !closingSessions.has(session)),
          }));
        }
        return matches;
      }));
      if (input.shutdown) {
        yield* Effect.forEach(
          closing,
          (session) => shutdownDevice(session.hostId, session.deviceId, session.platform),
          { discard: true },
        );
      }
    },
  );

  const shutdown: DeviceService["Service"]["shutdown"] = Effect.fn("DeviceService.shutdown")(
    function* (input) {
      const host = yield* resolveHost(input.hostId);
      yield* shutdownDevice(host.id, input.deviceId, input.platform);
      yield* publish((current) => ({
        ...current,
        sessions: current.sessions.filter(
          (session) => !(session.hostId === host.id && session.deviceId === input.deviceId),
        ),
      }));
    },
  );

  const screenshot: DeviceService["Service"]["screenshot"] = Effect.fn("DeviceService.screenshot")(
    function* (input) {
      const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
      const url = `${ready.hub.origin}${vendorPrefix(device.platform)}/api/screenshot?device=${encodeURIComponent(device.id)}`;
      const png = yield* executeHub(ready.hub, HttpClientRequest.post(url)).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.arrayBuffer),
        Effect.map((buffer) => new Uint8Array(buffer)),
        Effect.scoped,
        Effect.timeout(SCREENSHOT_TIMEOUT),
        Effect.mapError(
          (cause) =>
            new DeviceOperationError({
              operation: "screenshot",
              reason: "request_failed",
              cause,
            }),
        ),
      );
      return { device, png };
    },
  );

  const resolveDevice = Effect.fn("DeviceService.resolveDevice")(function* (
    hostId: DeviceHostId | undefined,
    deviceId: DeviceId,
  ) {
    const host = yield* resolveHost(hostId);
    const ready = yield* readiness(host.id);
    const { state } = yield* SynchronizedRef.get(stateRef);
    const device =
      findDevice(state, host.id, deviceId) ?? findDevice(yield* refresh(ready), host.id, deviceId);
    if (!device) return yield* new DeviceNotFoundError({ hostId: host.id, deviceId });
    return { ready, device };
  });

  const detail: DeviceService["Service"]["detail"] = Effect.fn("DeviceService.detail")(
    function* (input) {
      const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
      const read = yield* readDeviceDetail(ready, device.platform, device.id);
      return {
        hostId: ready.hostId,
        deviceId: device.id,
        settings: read.settings,
        foregroundApp: read.foregroundApp,
        readAt: DateTime.formatIso(yield* DateTime.now),
      };
    },
  );

  const action: DeviceService["Service"]["action"] = Effect.fn("DeviceService.action")(
    function* (input) {
      const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
      yield* runDeviceAction(ready, device.platform, input);
      return yield* detail({ hostId: ready.hostId, deviceId: device.id });
    },
  );

  const runtimeInstalls = new Set<DeviceHostId>();
  const publishRuntimeSetup = (
    hostId: DeviceHostId,
    phase: NonNullable<DeviceServiceState["iosRuntimeSetup"]>[string] | null,
  ) => publish((state) => {
    const iosRuntimeSetup = { ...state.iosRuntimeSetup };
    if (phase === null) delete iosRuntimeSetup[hostId];
    else iosRuntimeSetup[hostId] = phase;
    return { ...state, iosRuntimeSetup };
  });
  const installIosRuntime: DeviceService["Service"]["installIosRuntime"] = Effect.fn("DeviceService.installIosRuntime")(
    function* (hostId) {
      const host = yield* resolveHost(hostId);
      const ios = yield* host.platformAvailability("ios");
      const unavailable = (reason: string) => new DeviceHostUnavailableError({ hostId, reason });
      if (!ios.available) return yield* unavailable(ios.reason ?? "This host cannot run Xcode’s iOS Simulator.");
      const ready = yield* readiness(hostId);
      yield* Effect.acquireUseRelease(
        Effect.suspend(() => {
          if (runtimeInstalls.has(hostId))
            return Effect.fail(unavailable("An iOS runtime download is already running on this Mac."));
          runtimeInstalls.add(hostId);
          return Effect.void;
        }),
        () => Effect.gen(function* () {
          yield* publishRuntimeSetup(hostId, "checking");
          const installed = () => ready.run("xcrun", ["simctl", "list", "runtimes", "-j"]).pipe(
            Effect.flatMap(({ code, stdout }) => {
              try {
                if (code !== 0) throw new Error("Cannot list runtimes.");
                const result: { runtimes?: Array<{ identifier?: string; isAvailable?: boolean }> } = JSON.parse(stdout);
                if (!Array.isArray(result.runtimes)) throw new Error("Runtime list is unavailable.");
                return Effect.succeed(result.runtimes.some((runtime) => runtime.isAvailable === true &&
                  runtime.identifier?.startsWith("com.apple.CoreSimulator.SimRuntime.iOS-")));
              } catch {
                return Effect.fail(unavailable("Xcode could not list simulator runtimes. Open Xcode on the Mac and finish its first-launch setup."));
              }
            }),
          );
          if (!(yield* installed())) {
            yield* publishRuntimeSetup(hostId, "installing");
            const result = yield* ready.run("xcodebuild", ["-downloadPlatform", "iOS"], { timeoutMs: 1_800_000 });
            if (result.code !== 0) {
              const output = `${result.stderr}\n${result.stdout}`;
              if (/insufficient (?:disk )?space|no space left on device|not enough (?:free |disk )?space/i.test(output)) {
                const required = /requires\s+(\d+(?:\.\d+)?\s*(?:GB|GiB|MB|MiB))\b/i.exec(output)?.[1];
                return yield* unavailable(
                  required
                    ? `Not enough space on the Mac. Xcode says this iOS runtime requires ${required}. Free space on that Mac and retry.`
                    : "Not enough space on the Mac to install the iOS runtime. Free space on that Mac and retry.",
                );
              }
              return yield* unavailable("Xcode could not install the iOS runtime. Check Xcode → Settings → Components on the Mac, then retry.");
            }
            yield* publishRuntimeSetup(hostId, "verifying");
            if (!(yield* installed().pipe(Effect.orElseSucceed(() => false))))
              return yield* unavailable("Xcode did not confirm an installed iOS runtime. Finish the download in Xcode → Settings → Components on the Mac, then check again.");
          }
          yield* publishRuntimeSetup(hostId, "ready");
        }).pipe(Effect.onError(() => publishRuntimeSetup(hostId, null))),
        () => Effect.sync(() => { runtimeInstalls.delete(hostId); }),
      );
    },
  );

  const sessionsForThread: DeviceService["Service"]["sessionsForThread"] = (threadId) =>
    SynchronizedRef.get(stateRef).pipe(
      Effect.map(({ state }) => state.sessions.filter((session) => session.threadId === threadId)),
    );

  return {
    ...DeviceService.of({
      testHost,
      installIosRuntime,
      updateTool: (tool) =>
        lifecycleLock.withPermit(
          Effect.gen(function* () {
            if (!installTool)
              return yield* new DeviceOperationError({
                operation: "update device tool",
                reason: "request_failed",
                cause: new Error("Tool installation is unavailable in this device service."),
              });
            yield* installTool(tool);
            return yield* inspect;
          }),
        ),
      retryHost,
      inspect,
      agentCli: Effect.fail(
        new DeviceHostUnavailableError({
          hostId: LOCAL_DEVICE_HOST_ID,
          reason: "Agent CLI installation is unavailable in this device service.",
        }),
      ),
      agentTarget: (input) =>
        Effect.gen(function* () {
          const host = yield* resolveHost(input.hostId);
          const ready = yield* agentReadinessIfSupported(input.hostId);
          if (!ready)
            return yield* new DeviceHostUnavailableError({
              hostId: input.hostId,
              reason:
                "Agent device access requires enabled device support, agent access, and an available simulator platform on this host.",
            });
          const configPath = yield* lifecycleLock.withPermit(
            Effect.gen(function* () {
              if (hosts.get(host.id) !== host)
                return yield* new DeviceHostUnavailableError({
                  hostId: host.id,
                  reason: "Host configuration changed. Retry the operation.",
                });
              return yield* configureAgent(input.hostId, ready);
            }),
          );
          const session = yield* agentDeviceSession(
            input.threadId,
            input.hostId,
            input.deviceId,
          ).pipe(Effect.provideService(Crypto.Crypto, crypto));
          return ["--config", configPath, "--session", session];
        }),
      state: SynchronizedRef.get(stateRef).pipe(Effect.map(({ state }) => state)),
      subscribe: PubSub.subscribe(statePubSub),
      configure,
      list,
      open,
      close,
      shutdown,
      detail,
      action,
      screenshot,
      readiness,
      readinessIfSupported,
      agentReadinessIfSupported,
      currentReadiness,
      sessionsForThread,
    }),
    setHostStatus,
    withLifecycleLock: lifecycleLock.withPermit,
    refreshHosts: Effect.gen(function* () {
      const summaries = yield* Effect.forEach(hosts.values(), (host) => host.summary);
      const unchanged = (id: DeviceHostId) =>
        hosts.has(id) && hosts.get(id) === publishedHosts.get(id);
      yield* publish((state) => ({
        ...state,
        hosts: summaries,
        hostStatuses: Object.fromEntries(
          Object.entries(state.hostStatuses).filter(([id]) => unchanged(id)),
        ),
        devices: state.devices.filter((device) => unchanged(device.hostId)),
        sessions: state.sessions.filter((session) => unchanged(session.hostId)),
      }));
      publishedHosts = new Map(hosts);
    }),
  };
});

/** @public */
/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const localHost = yield* DeviceHost.DeviceHost;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scope = yield* Scope.Scope;
  const hosts = new Map<DeviceHostId, DeviceHost.DeviceHost["Service"]>([
    [localHost.id, localHost],
  ]);
  const crypto = yield* Crypto.Crypto;
  const configPath = (hostId: DeviceHostId) =>
    agentDeviceConfigPath(config.stateDir, hostId, path).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
    );
  const configureAgent = (hostId: DeviceHostId, ready: DeviceHost.DeviceHostAgentReady) =>
    Effect.gen(function* () {
      const file = yield* configPath(hostId);
      yield* writeAgentDeviceConfig(file, ready.agentDevice);
      return file;
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new DeviceOperationError({
            operation: "configure agent",
            reason: "settings_failed",
            cause,
          }),
      ),
    );
  const probeContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof SshDeviceHost.probe>>>();
  const localTargetContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof isLocalSshDeviceHost>>>();
  const service = yield* makeWithHosts(
    hosts,
    (host) =>
      Effect.gen(function* () {
        if (yield* isLocalSshDeviceHost(host).pipe(Effect.provide(localTargetContext))) {
          return yield* localHost.summary;
        }
        return yield* SshDeviceHost.probe(host).pipe(Effect.provide(probeContext));
      }).pipe(
        Effect.mapError(
          (error) =>
            new DeviceOperationError({
              operation: "probe host",
              reason: "request_failed",
              cause: error,
            }),
        ),
      ),
    configureAgent,
    (tool) =>
      (tool === "hub" ? ensureDeviceHub(config.baseDir) : ensureAgentDevice(config.baseDir)).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ProcessRunner.ProcessRunner, runner),
        Effect.mapError(
          (cause) =>
            new DeviceOperationError({
              operation: "update device tool",
              reason: "command_failed",
              cause,
            }),
        ),
      ),
  );
  const hostContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof SshDeviceHost.make>>>();
  const configured = new Map<string, { config: SshDeviceHostConfig; scope: Scope.Closeable }>();
  const reconcile = (configuredHosts: ReadonlyArray<SshDeviceHostConfig>) =>
    Effect.gen(function* () {
      const next = yield* remoteSshDeviceHosts(configuredHosts).pipe(
        Effect.provide(localTargetContext),
      );
      const removed = yield* service.withLifecycleLock(
        Effect.gen(function* () {
          const removed: Array<{ id: string; scope: Scope.Closeable }> = [];
          for (const [id, previous] of configured) {
            if (
              next.some(
                (host) =>
                  host.id === id &&
                  host.label === previous.config.label &&
                  host.target === previous.config.target &&
                  host.port === previous.config.port &&
                  host.identityFile === previous.config.identityFile,
              )
            )
              continue;
            hosts.delete(id);
            configured.delete(id);
            removed.push({ id, scope: previous.scope });
          }
          if (removed.length > 0) yield* service.refreshHosts;
          return removed;
        }),
      );
      // Stop old writers before deleting config files or publishing replacements, without blocking healthy hosts.
      yield* Effect.forEach(
        removed,
        ({ id, scope }) =>
          Effect.gen(function* () {
            yield* Scope.close(scope, Exit.void);
            yield* fs.remove(yield* configPath(id), { force: true }).pipe(Effect.ignore);
          }),
        { concurrency: 4, discard: true },
      );
      yield* service.withLifecycleLock(
        Effect.gen(function* () {
          let added = false;
          for (const host of next) {
            if (configured.has(host.id)) continue;
            added = true;
            const hostScope = yield* Scope.fork(scope);
            const instance = yield* SshDeviceHost.make(
              host,
              (ready) =>
                configureAgent(host.id, ready).pipe(
                  Effect.asVoid,
                  Effect.mapError(
                    (error) =>
                      new DeviceHost.DeviceHostError({
                        hostId: host.id,
                        step: "configuring agent access",
                        cause: error,
                      }),
                  ),
                ),
              (status, detail) =>
                service
                  .setHostStatus(host.id, { status, ...(detail ? { detail } : {}) })
                  .pipe(Effect.asVoid),
            ).pipe(Effect.provideService(Scope.Scope, hostScope), Effect.provide(hostContext));
            hosts.set(host.id, instance);
            configured.set(host.id, { config: host, scope: hostScope });
          }
          // Refresh again after removed scopes closed so a late status write from an old host cannot linger.
          if (added || removed.length > 0) yield* service.refreshHosts;
        }),
      );
    });
  const changes = yield* settings.subscribeChanges;
  yield* reconcile((yield* settings.getSettings).deviceHosts);
  yield* changes.pipe(
    Stream.runForEach((value) => reconcile(value.deviceHosts)),
    Effect.forkIn(scope),
  );
  yield* Effect.addFinalizer(() =>
    Effect.forEach(configured.values(), (value) => Scope.close(value.scope, Exit.void), {
      discard: true,
      concurrency: 4,
    }),
  );
  return {
    ...service,
    agentCli: resolveNodeExecutable("Device automation").pipe(
      Effect.andThen(ensureAgentDevice(config.baseDir)),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
      Effect.map((tool) => tool.entryPath),
      Effect.mapError((error) =>
        error._tag === "NodeRuntimeUnavailableError"
          ? new DeviceHostUnavailableError({
              hostId: LOCAL_DEVICE_HOST_ID,
              reason: nodeRuntimeUnavailableMessage("Device automation"),
              cause: error,
            })
          : new DeviceOperationError({
              operation: "install agent CLI",
              reason: "command_failed",
              cause: error,
            }),
      ),
    ),
  };
});

export const layer = Layer.effect(DeviceService, make).pipe(Layer.provide(LocalDeviceHost.layer));

export const stateStream = (service: DeviceService["Service"]): Stream.Stream<DeviceServiceState> =>
  Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading the snapshot so no change between the two
      // is lost; the scope lives as long as the stream does.
      const subscription = yield* service.subscribe;
      const initial = yield* service.state;
      return Stream.concat(Stream.make(initial), Stream.fromSubscription(subscription));
    }),
  ).pipe(Stream.scoped);
