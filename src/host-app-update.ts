import { changedUpdateOffer } from "./desktop-support/update-offer.ts";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { Store } from "./store.ts";
import { newerVersion } from "./desktop-releases.ts";
import { releaseVersion } from "./desktop-support/release-version.ts";

export type HostAppUpdateState = {
  controller?: {
    id: string;
    version: string;
    seenAt: number;
    channel?: "latest";
    installedChannel?: "latest" | "stable";
    sourceCommit?: string;
    staging?: true;
  };
  request?: {
    id: string;
    version: string;
    sourceCommit?: string;
    returnToStable?: true;
    phase: "queued" | "downloading" | "preparing" | "staging" | "prepared" | "committing" | "installing" | "completed" | "error";
    error?: string;
    detail?: string;
    /** Download percent reported by the hosting app, so every device can show a real bar. */
    progress?: number;
  };
};
const active = (state: HostAppUpdateState) =>
  state.request && !["completed", "error"].includes(state.request.phase);
const preparing = (phase: NonNullable<HostAppUpdateState["request"]>["phase"]) =>
  phase === "preparing" || phase === "staging" || phase === "prepared";
function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

/** The hosting desktop owns replacement; the service persists authenticated requests across its restart. */
export class HostAppUpdates {
  private store: Pick<Store, "get" | "set">;
  private version: string;
  private latest: (refresh: boolean) => Promise<{ version: string | null }>;
  private now: () => number;
  private completionReady: () => boolean;
  private sourceCommit: () => string | null;
  private stablePreflight: () => string | null;
  // The desktop pings every few seconds. Its liveness stays in memory; the store changes only when
  // the owner or the request does, so a ping never counts as new data.
  private seen: { id: string; at: number } | null = null;
  constructor(
    store: Pick<Store, "get" | "set">,
    version: string,
    latest: (refresh: boolean) => Promise<{ version: string | null }>,
    now = Date.now,
    completionReady = () => true,
    sourceCommit: () => string | null = () => null,
    stablePreflight: () => string | null = () => "This host cannot verify its database for Stable. Keep using Latest.",
  ) {
    this.store = store;
    this.version = version;
    this.latest = latest;
    this.now = now;
    this.completionReady = completionReady;
    this.sourceCommit = sourceCommit;
    this.stablePreflight = stablePreflight;
  }
  state(): HostAppUpdateState {
    const state: HostAppUpdateState = this.store.get("host-app-update") ?? {};
    return state.controller && this.seen?.id === state.controller.id
      ? {
          ...state,
          controller: {
            ...state.controller,
            seenAt: Math.max(state.controller.seenAt, this.seen.at),
          },
        }
      : state;
  }
  private superseded(state: HostAppUpdateState) {
    const request = state.request;
    if (!request || request.phase === "completed" || !this.completionReady()) return false;
    if (request.returnToStable && state.controller?.installedChannel !== "stable") return false;
    if (request.phase === "error") {
      return (
        state.controller?.version === this.version &&
        (request.version === this.version || newerVersion(this.version, request.version)) &&
        (!request.sourceCommit ||
          (request.sourceCommit === state.controller.sourceCommit &&
            request.sourceCommit === this.sourceCommit()))
      );
    }
    if (newerVersion(this.version, request.version)) return true;
    return (
      request.phase !== "installing" &&
      state.controller?.version === this.version &&
      request.version === this.version &&
      (!request.sourceCommit ||
        (request.sourceCommit === state.controller.sourceCommit &&
          request.sourceCommit === this.sourceCommit()))
    );
  }
  private activeRequest(state: HostAppUpdateState) {
    return active(state) && !this.superseded(state);
  }
  view() {
    const state = this.state();
    // A separate successful installation can supersede a failed or older remote attempt. Keep
    // its history, but do not present it as an active update or failure of the installed version.
    const hidden = this.superseded(state);
    return {
      instanceId: this.store.get("pairing:instanceId") ?? "",
      hostName: hostname(),
      backendVersion: this.version,
      appVersion: state.controller?.version ?? null,
      available: Boolean(state.controller && state.controller.channel !== "latest" &&
        this.now() - state.controller.seenAt < 45000),
      staging: state.controller?.staging === true,
      request: hidden ? null : (state.request ?? null),
    };
  }
  async stage(action: unknown, version: unknown, id: unknown) {
    if (typeof version !== "string" || !releaseVersion(version))
      reject(400, "Choose an exact Tot release.");
    const state = this.state();
    const request = state.request;
    if (action === "cancel") {
      if (!request || request.id !== id || request.version !== version || !preparing(request.phase))
        reject(409, "This preparation changed. Check the computer again.");
      this.store.set("host-app-update", { controller: state.controller });
      return this.view();
    }
    if (!this.view().available || !state.controller?.staging)
      reject(409, "This host cannot prepare updates remotely. Open a compatible Stable desktop on that computer.");
    if (action === "commit") {
      if (!request || request.id !== id || request.version !== version)
        reject(409, "This prepared update changed. Check the computer again.");
      if (request.phase === "prepared") {
        this.store.set("host-app-update", {
          ...state, request: { id: request.id, version, phase: "committing" },
        });
      } else if (!["committing", "installing", "completed"].includes(request.phase)) {
        reject(409, "Wait for this update to finish preparing before installing.");
      }
      return this.view();
    }
    if (action !== "prepare") reject(400, "Unknown update staging action.");
    if (this.activeRequest(state)) {
      if (request?.version === version && preparing(request.phase)) return this.view();
      reject(409, "Another Tot update is already in progress.");
    }
    const offered = await this.latest(false);
    const current = this.state();
    if (current.controller?.id !== state.controller.id || !this.view().available || !current.controller?.staging)
      reject(409, "The hosting desktop changed. Check the computer again.");
    if (this.activeRequest(current)) {
      if (current.request?.version === version && preparing(current.request.phase)) return this.view();
      reject(409, "Another Tot update is already in progress.");
    }
    if (offered.version !== version || !newerVersion(version, current.controller.version) ||
      newerVersion(this.version, version))
      reject(409, changedUpdateOffer);
    this.store.set("host-app-update", {
      ...current, request: { id: randomUUID(), version, phase: "preparing" },
    });
    return this.view();
  }
  async request(requested: unknown, latest = false): Promise<ReturnType<HostAppUpdates["view"]>> {
    if (typeof requested !== "string" || !releaseVersion(requested))
      reject(400, "Choose an exact Tot release.");
    const state = this.state();
    if (this.activeRequest(state)) {
      if (preparing(state.request!.phase))
        reject(409, "An update is being prepared. Use Tot’s prepared update controls.");
      if (state.request!.sourceCommit || (
        state.request!.version !== requested &&
        !(latest && newerVersion(state.request!.version, requested))
      ))
        reject(409, "Another Tot update is already in progress.");
      return this.view();
    }
    if (!latest && !state.request?.sourceCommit && state.request?.phase === "completed" && state.request.version === requested &&
        state.controller?.version === requested && this.version === requested && this.completionReady())
      return this.view();
    if (state.controller?.channel === "latest")
      reject(409, "This host tracks Latest. Choose an update on its desktop.");
    if (!this.view().available)
      reject(409, "Open Tot on the hosting computer to enable its coordinated updater.");
    const offered = await this.latest(true);
    const version =
      latest && offered.version && newerVersion(offered.version, requested)
        ? offered.version
        : requested;
    if (
      offered.version !== version ||
      newerVersion(this.version, version) ||
      newerVersion(state.controller!.version, version)
    )
      reject(409, changedUpdateOffer);
    // Another request may have arrived while the release catalog was refreshing.
    const current = this.state();
    if (this.activeRequest(current)) return this.request(requested, latest);
    if (current.controller?.channel === "latest")
      reject(409, "This host tracks Latest. Choose an update on its desktop.");
    if (current.controller?.id !== state.controller!.id || !this.view().available ||
      newerVersion(current.controller.version, version))
      reject(409, "The hosting desktop changed. Check the computer again.");
    this.store.set("host-app-update", {
      ...current,
      request: { id: randomUUID(), version, phase: "queued" },
    });
    return this.view();
  }
  controller(input: Record<string, unknown>) {
    if (
      typeof input.id !== "string" ||
      !input.id ||
      typeof input.version !== "string" ||
      !releaseVersion(input.version)
    )
      reject(400, "Invalid host desktop identity.");
    const installedChannel = input.installedChannel === "latest" || input.installedChannel === "stable"
      ? input.installedChannel : undefined;
    const channel = input.channel === "latest" || installedChannel === "latest" ? "latest" : undefined;
    const appCommit = typeof input.sourceCommit === "string" &&
      /^[a-f0-9]{40}$/.test(input.sourceCommit) ? input.sourceCommit : null;
    if (input.instanceId !== undefined && input.instanceId !== this.store.get("pairing:instanceId"))
      reject(409, "The selected Tot host changed.");
    const state = this.state();
    if (
      state.controller &&
      state.controller.id !== input.id &&
      this.now() - state.controller.seenAt < 45000 &&
      !(state.request?.phase === "installing" && state.request.version === input.version &&
        (!state.request.sourceCommit || state.request.sourceCommit === appCommit) &&
        (!state.request.returnToStable || installedChannel === "stable"))
    )
      reject(409, "Another hosting desktop owns the updater.");
    let request = state.request ? { ...state.request } : undefined;
    if (
      request &&
      request.phase !== "completed" &&
      this.superseded({
        controller: {
          id: input.id,
          version: input.version,
          seenAt: this.now(),
          ...(channel ? { channel } : {}),
          ...(installedChannel ? { installedChannel } : {}),
          ...(appCommit ? { sourceCommit: appCommit } : {}),
          ...(input.staging === true ? { staging: true as const } : {}),
        },
        request,
      })
    ) {
      if (request.phase !== "error") request = undefined;
    }
    if (
      request &&
      state.controller &&
      state.controller.id !== input.id &&
      this.now() - state.controller.seenAt >= 45000
    ) {
      if (preparing(request.phase) || request.phase === "committing") {
        request.phase = "error";
        request.error = "The hosting desktop closed before the prepared update could be used. Prepare it again.";
        delete request.detail;
        delete request.progress;
      } else if (request.phase === "downloading") request.phase = "queued";
      else if (request.phase === "installing" && (request.version !== input.version ||
        (request.sourceCommit && request.sourceCommit !== appCommit) ||
        (request.returnToStable && installedChannel !== "stable"))) {
        request.phase = "error";
        request.error =
          "The hosting app did not reopen at the requested version. Its saved update can be retried.";
      }
    }
    const checkStableReturn = () => {
      if (installedChannel !== "latest" || !appCommit || appCommit !== this.sourceCommit()
        || input.version !== this.version)
        reject(409, "The running desktop and local host do not match. Keep using Latest and check the host before switching.");
      const reason = this.stablePreflight();
      if (reason) reject(409, reason);
    };
    if (input.localTarget !== undefined) {
      const returning = input.localReturnToStable === true;
      const commit = input.localTargetCommit;
      const snapshot = typeof commit === "string" && /^[a-f0-9]{40}$/.test(commit);
      if (
        typeof input.localTarget !== "string" ||
        !releaseVersion(input.localTarget) ||
        (commit !== undefined && !snapshot) ||
        (returning
          ? !snapshot || !(commit === appCommit && input.localTarget === input.version) &&
            !newerVersion(input.localTarget, input.version)
          : snapshot
          ? channel !== "latest" || !appCommit || commit === appCommit || newerVersion(input.version, input.localTarget)
          : !newerVersion(input.localTarget, input.version)) ||
        newerVersion(this.version, input.localTarget)
      )
        reject(400, snapshot
          ? "A local update must identify a newer exact Tot build."
          : "A local update must identify a newer exact release.");
      if (returning) checkStableReturn();
      if (!request || request.phase === "completed" || request.phase === "error")
        request = {
          id: randomUUID(), version: input.localTarget, phase: "installing",
          ...(snapshot ? { sourceCommit: commit } : {}),
          ...(returning ? { returnToStable: true as const } : {}),
        };
      else if (request.version !== input.localTarget || request.sourceCommit !== commit ||
        Boolean(request.returnToStable) !== returning)
        reject(409, "Another Tot update is already in progress.");
      else if (preparing(request.phase) || request.phase === "committing")
        reject(409, "Another Tot update is already in progress.");
      else if (request.phase !== "installing")
        request = { ...request, phase: "installing" };
    }
    if (
      request &&
      input.requestId === request.id &&
      !["completed", "error"].includes(request.phase)
    ) {
      if (input.phase !== "error" && (preparing(request.phase) || request.phase === "committing") &&
        (channel === "latest" || input.staging !== true)) {
        request.phase = "error";
        request.error = "The hosting desktop changed its update channel. Check this computer again.";
        delete request.detail;
        delete request.progress;
      }
      if (request.returnToStable && input.phase === "installing") checkStableReturn();
      if (typeof input.detail === "string") request.detail = input.detail.slice(0, 300);
      if (typeof input.progress === "number" && Number.isFinite(input.progress))
        request.progress = Math.round(Math.max(0, Math.min(100, input.progress)));
      if (input.phase === "error") {
        request.phase = "error";
        request.error =
          typeof input.error === "string"
            ? input.error.slice(0, 300)
            : "The host desktop update failed.";
      } else if (input.phase === "downloading" && request.phase === "queued")
        request.phase = "downloading";
      else if (input.staging === true && input.phase === "staging" && request.phase === "preparing")
        request.phase = "staging";
      else if (input.staging === true && input.phase === "prepared" && request.phase === "staging") {
        request.phase = "prepared";
        delete request.detail;
        delete request.progress;
      } else if (input.phase === "installing" && (request.phase === "downloading" || request.phase === "committing")) {
        request.phase = "installing";
        delete request.detail;
        delete request.progress;
      }
    }
    if (
      request?.phase === "installing" &&
      this.completionReady() &&
      request.version === this.version &&
      request.version === input.version &&
      (!request.returnToStable || installedChannel === "stable") &&
      (!request.sourceCommit ||
        (request.sourceCommit === appCommit && request.sourceCommit === this.sourceCommit()))
    ) {
      request.phase = "completed";
      delete request.error;
      delete request.detail;
      delete request.progress;
    }
    const saved: HostAppUpdateState = this.store.get("host-app-update") ?? {};
    this.seen = { id: input.id, at: this.now() };
    if (
      saved.controller?.id !== input.id ||
      saved.controller.version !== input.version ||
      saved.controller.channel !== channel ||
      saved.controller.installedChannel !== installedChannel ||
      saved.controller.sourceCommit !== (appCommit ?? undefined) ||
      saved.controller.staging !== (input.staging === true ? true : undefined) ||
      JSON.stringify(saved.request) !== JSON.stringify(request)
    )
      this.store.set("host-app-update", {
        controller: {
          id: input.id,
          version: input.version,
          seenAt: this.now(),
          ...(channel ? { channel } : {}),
          ...(installedChannel ? { installedChannel } : {}),
          ...(appCommit ? { sourceCommit: appCommit } : {}),
          ...(input.staging === true ? { staging: true as const } : {}),
        },
        ...(request ? { request } : {}),
      });
    return this.view();
  }
}
