import {
  automaticLauncher,
  bootstrapDiscovery,
  type ExecutablePolicy,
} from "./provider/executable-policy.ts";
import type { Store } from "./store.ts";
import type { ChatMethods } from "./shared/chat-contracts.ts";
import type {
  ProviderMaintenanceView,
  ProviderRow,
  ProviderUpdateState,
} from "./shared/provider-maintenance.ts";
import { ACTIVE_UPDATE } from "./shared/provider-maintenance.ts";
import { errorMessage } from "./shared/json.ts";

type Config = Awaited<ReturnType<ChatRpc["config"]>>;
type Native = Config["providers"][number];
type Instance = NonNullable<Config["settings"]>["providerInstances"] extends infer Map
  ? Map extends Record<string, infer Item>
    ? Item
    : never
  : never;
type Mutation = NonNullable<
  ChatMethods["server.updateSettings"]["input"]["providerInstanceMutation"]
>;
type ChatRpc = {
  config: () => Promise<{
    environment?: { environmentId: string; label?: string | null };
    providers: NonNullable<ChatMethods["server.getConfig"]["output"]["providers"][number]>[];
    settings?: ChatMethods["server.getConfig"]["output"]["settings"];
  }>;
  request: <
    K extends "server.refreshProviders" | "server.updateSettings" | "server.updateProvider",
  >(
    tag: K,
    payload: ChatMethods[K]["input"],
    options?: { mutation?: boolean; timeoutMs?: number },
  ) => Promise<ChatMethods[K]["output"]>;
};
export type ProviderMaintenanceHost = {
  store: Pick<Store, "get" | "set">;
  rpc: ChatRpc;
  hostName: string;
  /** Provider instances the running Tot Chat conversation is bound to. */
  inUse: () => string[];
  /** Tot Chat is mid-turn or waiting on a decision. */
  busy: () => boolean;
  notify: (topics?: string[]) => void;
  now?: () => number;
};
export type ConfigureInput = {
  instanceId: string;
  enabled?: boolean;
  displayName?: string;
  binaryPath?: string;
  homePath?: string;
  launchArgs?: string;
};

/** Automatic checks stay rare; the native registry already re-resolves the latest version hourly. */
export const AUTOMATIC_CHECK_MS = 6 * 60 * 60_000;
export const MANUAL_CHECK_MS = 30_000;
/** Native installers time out after five minutes. */
const UPDATE_REQUEST_MS = 6 * 60_000;
const PATH_FIELDS = ["binaryPath", "homePath", "launchArgs"] as const;
const SLUG = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown) => (typeof value === "string" ? value : "");

function fieldText(value: unknown, label: string, limit: number) {
  if (typeof value !== "string" || value.length > limit || /[\0\r\n]/.test(value))
    fail(400, `Enter a single-line ${label} up to ${limit} characters.`);
  return value.trim();
}

function updateState(provider: Native): ProviderUpdateState | null {
  const state = provider.updateState;
  return state
    ? {
        status: state.status,
        startedAt: state.startedAt,
        finishedAt: state.finishedAt,
        message:
          state.status === "unchanged" && provider.versionAdvisory?.status === "current"
            ? "Already up to date for this provider's update channel."
            : (state.message?.replaceAll("T3 Code", "Tot") ?? null),
        output: state.output,
      }
    : null;
}

/**
 * Update checks and explicit updates for the providers of this Tot Chat host. Everything goes through the
 * bundled Tot orchestration engine's settings and installer services, never the regular T3 worker
 * connection. Provider credentials remain in their existing secure provider storage.
 */
export class ProviderMaintenance {
  host;
  inflight = new Map<string, Promise<void>>();
  failures = new Map<string, { message: string; at: string }>();
  checking: Promise<void> | null = null;
  reading: Promise<Config> | null = null;
  readAt = 0;
  private refreshingSnapshot: Promise<void> | null = null;
  private snapshotError: string | undefined;
  settingsChanging = 0;
  private manualChecks = new Map<string, Pick<Native, "driver" | "version" | "versionAdvisory">>();
  /**
   * The last advisory that resolved a latest version, per instance. A forced native refresh publishes the
   * probed snapshot first and resolves the latest version afterwards, so for a moment the same installed
   * version reports no latest version. Showing or gating on that moment would call an outdated provider
   * current, which made the first Update click after a notice fail with "already up to date".
   */
  private resolvedAdvisories = new Map<
    string,
    Pick<Native, "driver" | "version" | "versionAdvisory">
  >();
  async installedSnapshot() {
    if (this.reading) return this.reading;
    this.reading = (async () => {
      let config = await this.host.rpc.config();
      if (!this.host.busy() && !this.settingsChanging) {
        for (const provider of config.providers) {
          if (provider.driver !== "codex") continue;
          const instance = record(config.settings?.providerInstances)[provider.instanceId] as
            | Instance
            | undefined;
          if (!instance) continue;
          const settings = record(instance.config);
          const key = `provider-executable-policy:${provider.instanceId}`;
          if (
            bootstrapDiscovery(
              this.host.store.get("provider-config") ?? null,
              this.host.store.get("chat-config") ?? null,
              provider.instanceId,
              settings,
              this.host.store.get<ExecutablePolicy>(key),
            )
          ) {
            const launcher = automaticLauncher("codex");
            await this.mutate({
              operation: "upsert",
              instanceId: provider.instanceId,
              instance: { ...instance, config: { ...settings, binaryPath: launcher } },
            });
            this.host.store.set(key, { mode: "automatic", launcher });
            config = await this.host.rpc.config();
            this.readAt = 0;
          }
        }
      }
      if (this.now() - this.readAt >= MANUAL_CHECK_MS) {
        this.readAt = this.now();
        this.snapshotError = undefined;
        this.refreshingSnapshot ??= this.host.rpc
          .request("server.refreshProviders", { fresh: false })
          .then(() => {
            this.host.notify(["providers"]);
          })
          .catch(() => {
            this.snapshotError =
              "Provider status could not be refreshed. Saved status is shown. Retry from Providers.";
          })
          .finally(() => {
            this.refreshingSnapshot = null;
          });
      }
      return config;
    })().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }
  constructor(host: ProviderMaintenanceHost) {
    this.host = host;
  }
  now() {
    return this.host.now?.() ?? Date.now();
  }
  row(provider: Native, config: Config): ProviderRow {
    const instances = record(config.settings?.providerInstances);
    const configured = instances[provider.instanceId] as Instance | undefined;
    const settings = record(configured?.config);
    const manual = this.manualChecks.get(provider.instanceId);
    const advisory =
      config.settings?.enableProviderUpdateChecks === false
        ? manual?.driver === provider.driver && manual.version === provider.version
          ? manual.versionAdvisory
          : provider.versionAdvisory
        : this.resolvedAdvisory(provider);
    const compatibility = provider.compatibilityAdvisory;
    const repair = ["graceful", "unsupported", "broken"].includes(compatibility?.status ?? "");
    const recommended = repair ? compatibility?.recommendedVersion : null;
    const behind = advisory?.status === "behind_latest";
    const exact = advisory?.canInstallVersion === true;
    const supportedTarget = !repair || Boolean(recommended);
    const failure = this.failures.get(provider.instanceId);
    let update = updateState(provider);
    if (
      failure &&
      !(update && ACTIVE_UPDATE.includes(update.status)) &&
      (update?.finishedAt ?? "") < failure.at
    )
      update = {
        status: "failed",
        startedAt: null,
        finishedAt: failure.at,
        message: failure.message,
        output: null,
      };
    return {
      instanceId: provider.instanceId,
      driver: provider.driver,
      name: provider.displayName ?? provider.instanceId,
      enabled: provider.enabled,
      installed: provider.installed,
      version: provider.version,
      status: provider.status,
      auth: provider.auth.status,
      authType: provider.auth.type ?? null,
      authLabel:
        provider.auth.status === "authenticated"
          ? (provider.auth.label ?? provider.auth.email ?? null)
          : null,
      message: provider.message ?? null,
      latestVersion: advisory?.latestVersion ?? null,
      targetVersion: recommended ?? null,
      behindLatest: behind,
      canUpdate:
        advisory?.canUpdate === true &&
        (recommended ? exact : advisory.updateCommand != null) &&
        supportedTarget,
      incompatible:
        !recommended &&
        (compatibility?.latestVersionStatus === "broken" ||
          compatibility?.latestVersionStatus === "unsupported"),
      versionMessage:
        !recommended && compatibility?.message
          ? compatibility.message
          : recommended && !exact
            ? "This installer cannot install a specific version. Update with the tool that installed it."
            : !supportedTarget
              ? "No exact supported version is currently recommended. Refresh provider settings."
              : (compatibility?.message ?? advisory?.message ?? null),
      installationMethod: advisory?.updateCommand?.startsWith("brew ")
        ? "Homebrew"
        : advisory?.updateCommand?.includes("npm ")
          ? "npm"
          : advisory?.updateCommand?.includes("mise ")
            ? "mise"
            : advisory?.canUpdate
              ? "Provider updater"
              : "External/manual installation",
      checkedAt: advisory?.checkedAt ?? null,
      update,
      config: configured
        ? {
            binaryPath: text(settings.binaryPath),
            homePath: text(settings.homePath),
            launchArgs: text(settings.launchArgs),
            customModels: Array.isArray(settings.customModels) ? settings.customModels.length : 0,
            environment: (configured.environment ?? []).map((variable) => variable.name),
          }
        : null,
      managedBy: null,
      inUse: this.host.inUse().includes(provider.instanceId),
    };
  }
  /** The native advisory, or the last resolved one while a fresh probe of the same install is unenriched. */
  private resolvedAdvisory(provider: Native) {
    const advisory = provider.versionAdvisory;
    if (advisory?.latestVersion) {
      this.resolvedAdvisories.set(provider.instanceId, {
        driver: provider.driver,
        version: provider.version,
        versionAdvisory: advisory,
      });
      return advisory;
    }
    const known = this.resolvedAdvisories.get(provider.instanceId);
    return known &&
      provider.enabled &&
      provider.installed &&
      known.driver === provider.driver &&
      known.version === provider.version &&
      (!advisory || advisory.status === "unknown")
      ? known.versionAdvisory
      : advisory;
  }
  async view(config?: Config): Promise<ProviderMaintenanceView> {
    try {
      config ??= await this.installedSnapshot();
    } catch (error) {
      return { available: false, reason: errorMessage(error) };
    }
    return {
      available: true,
      refreshing: Boolean(this.refreshingSnapshot),
      ...(this.snapshotError ? { refreshError: this.snapshotError } : {}),
      host: {
        name: this.host.hostName,
        environmentId: config.environment?.environmentId ?? "",
      },
      updateChecks: config.settings?.enableProviderUpdateChecks !== false,
      lastCheckedAt: this.host.store.get("provider-update-check")?.checkedAt ?? null,
      drivers: [...new Set(config.providers.map((provider) => provider.driver))].sort(),
      providers: config.providers.map((provider) => this.row(provider, config)),
    };
  }
  /** Asks the native server to re-resolve versions. Never installs anything. */
  async check(automatic: boolean) {
    const config = await this.host.rpc.config();
    if (automatic && config.settings?.enableProviderUpdateChecks === false)
      return this.view(config);
    const last = Date.parse(this.host.store.get("provider-update-check")?.checkedAt ?? "");
    const interval = automatic ? AUTOMATIC_CHECK_MS : MANUAL_CHECK_MS;
    const needsManualResult =
      !automatic &&
      config.settings?.enableProviderUpdateChecks === false &&
      config.providers.some(
        (provider) =>
          provider.enabled &&
          provider.installed &&
          (this.manualChecks.get(provider.instanceId)?.driver !== provider.driver ||
            this.manualChecks.get(provider.instanceId)?.version !== provider.version),
      );
    if (
      !this.checking &&
      (needsManualResult || !(Number.isFinite(last) && this.now() - last < interval))
    ) {
      this.checking = (async () => {
        const checked = await this.host.rpc.request("server.refreshProviders", {
          fresh: true,
          refreshModels: true,
        });
        if (!automatic && config.settings?.enableProviderUpdateChecks === false) {
          for (const provider of checked.providers)
            if (provider)
              this.manualChecks.set(provider.instanceId, {
                driver: provider.driver,
                version: provider.version,
                versionAdvisory: provider.versionAdvisory,
              });
        }
        this.readAt = this.now();
        this.host.store.set("provider-update-check", {
          checkedAt: new Date(this.now()).toISOString(),
        });
      })().finally(() => {
        this.checking = null;
      });
    }
    await this.checking;
    return this.view();
  }
  async setUpdateChecks(enabled: boolean) {
    await this.host.rpc.request("server.updateSettings", {
      patch: { enableProviderUpdateChecks: enabled },
    });
    this.manualChecks.clear();
    this.host.notify(["connection"]);
    return this.view();
  }
  /** Starts the native update for exactly one instance, only because the user clicked Update. */
  async update(instanceId: string, version: string) {
    if (this.inflight.has(instanceId)) fail(409, "An update is already running for this provider.");
    await this.host.rpc.request("server.refreshProviders", { fresh: true, refreshModels: true });
    this.host.notify(["connection"]);
    const config = await this.host.rpc.config();
    const provider = config.providers.find((candidate) => candidate.instanceId === instanceId);
    if (!provider) fail(404, "This provider is not configured on this Tot host.");
    const row = this.row(provider, config);
    if (this.inflight.has(instanceId) || ACTIVE_UPDATE.includes(row.update?.status ?? "idle"))
      fail(409, "An update is already running for this provider.");
    if (!row.enabled || !row.installed)
      fail(409, "Enable and install this provider on the Tot host before updating it.");
    const offered = row.targetVersion ?? row.latestVersion;
    if (
      (!row.behindLatest && (!row.targetVersion || row.targetVersion === row.version)) ||
      !offered
    )
      fail(409, "This provider is already up to date.");
    if (offered !== version)
      fail(409, "A different version is now available. Review it and try again.");
    if (row.incompatible)
      fail(
        409,
        row.versionMessage ?? "The newest version is not compatible with this Tot Chat build.",
      );
    if (!row.canUpdate)
      fail(
        409,
        row.versionMessage ?? "Update this provider with the app or tool that installed it.",
      );
    if (row.inUse && this.host.busy())
      fail(
        409,
        "Tot Chat is working with this provider. Update it when the current turn finishes.",
      );
    this.failures.delete(instanceId);
    const run = this.host.rpc
      .request(
        "server.updateProvider",
        {
          provider: provider.driver,
          instanceId,
          ...(row.targetVersion ? { targetVersion: row.targetVersion } : {}),
        },
        { mutation: true, timeoutMs: UPDATE_REQUEST_MS },
      )
      .then(
        () => {},
        (error) => {
          // A dropped stream leaves the native update running; its own state keeps reporting.
          if (/acceptance is uncertain|disconnected/.test(errorMessage(error))) return;
          this.failures.set(instanceId, {
            message: errorMessage(error),
            at: new Date(this.now()).toISOString(),
          });
        },
      )
      .finally(() => {
        this.inflight.delete(instanceId);
        this.host.notify(["connection"]);
      });
    this.inflight.set(instanceId, run);
    // The native update reports its first state asynchronously; show it as queued meanwhile.
    return {
      ...(await this.view()),
      accepted: instanceId,
    };
  }
  /** Edits Tot Chat's own native settings for this instance; T3 Code's settings are never involved. */
  async configure(input: ConfigureInput, local: boolean) {
    await this.reading;
    this.settingsChanging++;
    try {
      return await this.configureInstance(input, local);
    } finally {
      this.settingsChanging--;
    }
  }
  async configureInstance(input: ConfigureInput, local: boolean) {
    const config = await this.host.rpc.config();
    const provider = config.providers.find(
      (candidate) => candidate.instanceId === input.instanceId,
    );
    if (!provider) fail(404, "This provider is not configured on this Tot host.");
    const row = this.row(provider, config);
    if (!local && PATH_FIELDS.some((field) => input[field] !== undefined))
      fail(403, "Change executable and home paths from Tot on its host computer.");
    if (
      row.inUse &&
      (input.enabled === false || PATH_FIELDS.some((field) => input[field] !== undefined)) &&
      this.host.busy()
    )
      fail(
        409,
        "Tot Chat is working with this provider. Change it when the current turn finishes.",
      );
    if (row.inUse && input.enabled === false)
      fail(409, "The Tot Chat conversation uses this provider. Choose another model first.");
    const existing = record(config.settings?.providerInstances)[input.instanceId] as
      | Instance
      | undefined;
    const next: Instance = { ...(existing ?? { driver: provider.driver }) };
    if (input.enabled !== undefined) next.enabled = input.enabled;
    if (input.displayName !== undefined) {
      const name = fieldText(input.displayName, "name", 80);
      if (name) next.displayName = name;
      else delete next.displayName;
    }
    if (PATH_FIELDS.some((field) => input[field] !== undefined)) {
      const settings = { ...record(next.config) };
      for (const field of PATH_FIELDS) {
        if (input[field] === undefined) continue;
        const value = fieldText(input[field], field, field === "launchArgs" ? 2000 : 1000);
        if (value) settings[field] = value;
        else delete settings[field];
      }
      next.config = settings;
    }
    await this.mutate({ operation: "upsert", instanceId: input.instanceId, instance: next });
    this.manualChecks.delete(input.instanceId);
    if (input.binaryPath !== undefined)
      this.host.store.set(`provider-executable-policy:${input.instanceId}`, {
        mode: input.binaryPath.trim() ? "pinned" : "automatic",
        launcher: input.binaryPath.trim() || provider.driver,
      });
    this.readAt = 0;
    return this.view();
  }
  async create(
    input: { instanceId: string; driver: string; displayName?: string },
    local: boolean,
  ) {
    if (!local) fail(403, "Add providers from Tot on its host computer.");
    if (!SLUG.test(input.instanceId) || input.instanceId.length > 64)
      fail(400, "Use letters, numbers, dashes or underscores, starting with a letter.");
    const config = await this.host.rpc.config();
    if (!config.providers.some((provider) => provider.driver === input.driver))
      fail(400, "This Tot Chat build does not support that provider.");
    const taken = new Set([
      ...config.providers.map((provider) => provider.instanceId),
      ...Object.keys(record(config.settings?.providerInstances)),
    ]);
    if (taken.has(input.instanceId)) fail(409, "A provider with this ID already exists.");
    const instance: Instance = { driver: input.driver, enabled: true };
    if (input.displayName !== undefined) {
      const name = fieldText(input.displayName, "name", 80);
      if (name) instance.displayName = name;
    }
    await this.mutate({ operation: "create", instanceId: input.instanceId, instance });
    return this.view();
  }
  async remove(instanceId: string, local: boolean) {
    if (!local) fail(403, "Remove providers from Tot on its host computer.");
    const config = await this.host.rpc.config();
    const configured = record(config.settings?.providerInstances)[instanceId] as
      | Instance
      | undefined;
    const provider = config.providers.find((candidate) => candidate.instanceId === instanceId);
    if (!configured || !provider) fail(404, "This provider is not a removable Tot Chat instance.");
    const row = this.row(provider, config);
    if (row.inUse)
      fail(409, "The Tot Chat conversation uses this provider. Choose another model first.");
    if (instanceId === provider.driver)
      fail(409, "Built-in providers can be disabled, not removed.");
    if (this.inflight.has(instanceId) || ACTIVE_UPDATE.includes(row.update?.status ?? "idle"))
      fail(409, "Wait for this provider’s update to finish.");
    await this.mutate({ operation: "remove", instanceId });
    return this.view();
  }
  async mutate(providerInstanceMutation: Mutation) {
    await this.host.rpc.request(
      "server.updateSettings",
      { patch: {}, providerInstanceMutation },
      { mutation: true },
    );
    this.host.notify(["connection"]);
  }
}
