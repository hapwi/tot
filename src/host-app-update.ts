import { changedUpdateOffer } from "./desktop-support/update-offer.ts";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { Store } from "./store.ts";
import { newerVersion } from "./desktop-releases.ts";
import { releaseVersion } from "./desktop-support/release-version.ts";

export type HostSnapshotTarget = { version: string; sourceCommit: string; sequence: number };

const isCommit = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{40}$/.test(value);

const isSequence = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function snapshotTarget(value: unknown): HostSnapshotTarget | undefined {
  if (typeof value !== "object" || !value || Array.isArray(value)) return;
  const { version, sourceCommit, sequence } = value as Record<string, unknown>;
  if (typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) &&
      releaseVersion(version) && isCommit(sourceCommit) && isSequence(sequence))
    return { version, sourceCommit, sequence };
}

const sameSnapshot = (a: HostSnapshotTarget | undefined, b: HostSnapshotTarget | undefined) =>
  a !== undefined && b !== undefined &&
  a.version === b.version && a.sequence === b.sequence && a.sourceCommit === b.sourceCommit;

export type HostAppUpdateState = {
  controller?: {
    id: string;
    version: string;
    seenAt: number;
    channel?: "latest" | "stable";
    installedChannel?: "latest" | "stable";
    sourceCommit?: string;
    staging?: true;
    latestStaging?: true;
    sequence?: number;
  };
  request?: {
    id: string;
    version: string;
    sourceCommit?: string;
    returnToStable?: true;
    snapshotSequence?: number;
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
  private latestCheck?: { id: string; expiresAt: number; offer?: HostSnapshotTarget; error?: string };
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
    if (request.snapshotSequence !== undefined &&
        (state.controller?.installedChannel !== "latest" ||
          state.controller.sequence !== request.snapshotSequence)) return false;
    if (request.phase === "error") {
      return (
        state.controller?.version === this.version &&
        (request.version === this.version || newerVersion(this.version, request.version)) &&
        (!request.sourceCommit ||
          (request.sourceCommit === state.controller.sourceCommit &&
            request.sourceCommit === this.sourceCommit()))
      );
    }
    if (newerVersion(this.version, request.version) && !request.sourceCommit) return true;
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
  private verifiedOffer(state: HostAppUpdateState) {
    const check = this.latestCheck;
    const owner = state.controller;
    return owner?.channel === "latest" && owner.latestStaging &&
      check && check.id === owner.id && check.expiresAt > this.now()
      ? check : undefined;
  }
  private requestMatches(request: HostAppUpdateState["request"], version: string, snapshot?: HostSnapshotTarget) {
    return request?.version === version && request.snapshotSequence === snapshot?.sequence &&
      (snapshot ? request.sourceCommit === snapshot.sourceCommit : !request.sourceCommit);
  }
  private requireLatestOffer(state: HostAppUpdateState, version: string, snapshot?: HostSnapshotTarget) {
    if (state.controller?.channel !== "latest" || !this.view().available)
      reject(409, "This computer changed its update channel. Check it again.");
    if (snapshot?.version !== version || !sameSnapshot(this.verifiedOffer(state)?.offer, snapshot))
      reject(409, "The verified Latest offer changed or expired. Check this computer again.");
    return snapshot;
  }
  view() {
    const state = this.state();
    // A separate successful installation can supersede a failed or older remote attempt. Keep
    // its history, but do not present it as an active update or failure of the installed version.
    const hidden = this.superseded(state);
    const controller = state.controller;
    const check = this.verifiedOffer(state);
    const available = Boolean(controller && this.now() - controller.seenAt < 45000 &&
      (controller.channel === "latest" ? controller.latestStaging : controller.installedChannel !== "latest"));
    return {
      instanceId: this.store.get("pairing:instanceId") ?? "",
      hostName: hostname(),
      backendVersion: this.version,
      appVersion: state.controller?.version ?? null,
      available,
      staging: controller?.staging === true,
      channel: controller?.channel,
      installedChannel: controller?.installedChannel,
      sourceCommit: controller?.sourceCommit,
      backendSourceCommit: this.sourceCommit(),
      sequence: controller?.sequence,
      latestOffer: available ? check?.offer : undefined,
      latestError: available ? check?.error : undefined,
      latestChecked: available && Boolean(check),
      request: hidden ? null : (state.request ?? null),
    };
  }
  async stage(action: unknown, version: unknown, id: unknown, rawSnapshot?: unknown) {
    if (typeof version !== "string" || !releaseVersion(version))
      reject(400, "Choose an exact Tot release.");
    const snapshot = snapshotTarget(rawSnapshot);
    if (rawSnapshot !== undefined && !snapshot)
      reject(400, "Choose an exact Latest build.");
    const state = this.state();
    const request = state.request;
    if (action === "cancel") {
      if (!request || request.id !== id || !this.requestMatches(request, version, snapshot) || !preparing(request.phase))
        reject(409, "This preparation changed. Check the computer again.");
      this.store.set("host-app-update", { controller: state.controller });
      return this.view();
    }
    if (!this.view().available || !state.controller?.staging)
      reject(409, "This host cannot prepare updates remotely. Open a compatible Stable desktop on that computer.");
    if (action === "commit") {
      if (!request || request.id !== id || !this.requestMatches(request, version, snapshot))
        reject(409, "This prepared update changed. Check the computer again.");
      if (request.phase === "prepared") {
        if (snapshot || state.controller?.channel === "latest")
          this.requireLatestOffer(state, version, snapshot);
        this.store.set("host-app-update", {
          ...state, request: { ...request, phase: "committing" },
        });
      } else if (!["committing", "installing", "completed"].includes(request.phase)) {
        reject(409, "Wait for this update to finish preparing before installing.");
      }
      return this.view();
    }
    if (action !== "prepare") reject(400, "Unknown update staging action.");
    if (this.activeRequest(state)) {
      if (request && this.requestMatches(request, version, snapshot) && preparing(request.phase)) return this.view();
      reject(409, "Another Tot update is already in progress.");
    }
    if (snapshot || state.controller.channel === "latest") {
      const exact = this.requireLatestOffer(state, version, snapshot);
      this.store.set("host-app-update", { ...state, request: {
        id: randomUUID(), version, phase: "preparing", sourceCommit: exact.sourceCommit,
        snapshotSequence: exact.sequence,
      } });
      return this.view();
    }
    const offered = await this.latest(false);
    const current = this.state();
    if (current.controller?.id !== state.controller.id || !this.view().available ||
        current.controller?.channel === "latest" || !current.controller?.staging)
      reject(409, "The hosting desktop changed. Check the computer again.");
    if (this.activeRequest(current)) {
      if (current.request && this.requestMatches(current.request, version) && preparing(current.request.phase)) return this.view();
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
  async request(requested: unknown, latest = false, rawSnapshot?: unknown): Promise<ReturnType<HostAppUpdates["view"]>> {
    if (typeof requested !== "string" || !releaseVersion(requested))
      reject(400, "Choose an exact Tot release.");
    const snapshot = snapshotTarget(rawSnapshot);
    if (rawSnapshot !== undefined && !snapshot)
      reject(400, "Choose an exact Latest build.");
    const state = this.state();
    if (snapshot) {
      if (this.activeRequest(state)) {
        if (this.requestMatches(state.request, requested, snapshot) && !preparing(state.request!.phase))
          return this.view();
        reject(409, "Another Tot update is already in progress.");
      }
      const exact = this.requireLatestOffer(state, requested, snapshot);
      this.store.set("host-app-update", { ...state, request: {
        id: randomUUID(), version: requested, phase: "queued", sourceCommit: exact.sourceCommit,
        snapshotSequence: exact.sequence,
      } });
      return this.view();
    }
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
    const installedChannel: "latest" | "stable" | undefined = input.installedChannel === "latest" || input.installedChannel === "stable"
      ? input.installedChannel : undefined;
    const channel: "latest" | "stable" | undefined = input.channel === "latest" || input.channel === "stable"
      ? input.channel : installedChannel === "latest" ? "latest" : undefined;
    const appCommit = isCommit(input.sourceCommit) ? input.sourceCommit : null;
    const sequence = installedChannel === "latest" && isSequence(input.sequence) ? input.sequence : undefined;
    const latestStaging = input.latestStaging === true ? true as const : undefined;
    if (input.instanceId !== undefined && input.instanceId !== this.store.get("pairing:instanceId"))
      reject(409, "The selected Tot host changed.");
    const state = this.state();
    if (
      state.controller &&
      state.controller.id !== input.id &&
      this.now() - state.controller.seenAt < 45000 &&
      !(state.request?.phase === "installing" && state.request.version === input.version &&
        (!state.request.sourceCommit || state.request.sourceCommit === appCommit) &&
        (state.request.snapshotSequence === undefined ||
          (installedChannel === "latest" && state.request.snapshotSequence === sequence)) &&
        (!state.request.returnToStable || installedChannel === "stable"))
    )
      reject(409, "Another hosting desktop owns the updater.");
    const latestCheck = input.latestCheck;
    if (channel !== "latest" || !latestStaging || this.latestCheck?.id !== input.id)
      this.latestCheck = undefined;
    if (channel === "latest" && latestStaging && typeof latestCheck === "object" &&
        latestCheck && !Array.isArray(latestCheck)) {
      const { expiresAt, error, offer: rawOffer } = latestCheck as Record<string, unknown>;
      const offer = snapshotTarget(rawOffer);
      const installedVersion = input.version;
      const backendCommit = this.sourceCommit();
      const exactOwner = appCommit && appCommit === backendCommit && installedVersion === this.version;
      const next = offer && exactOwner && offer.sourceCommit !== appCommit &&
        (installedChannel !== "latest" || (sequence !== undefined && offer.sequence > sequence)) &&
        !newerVersion(installedVersion, offer.version);
      if (typeof expiresAt === "number" && Number.isSafeInteger(expiresAt) &&
          expiresAt > this.now() && expiresAt <= this.now() + 120_000) {
        if (!this.latestCheck || this.latestCheck.expiresAt <= expiresAt) this.latestCheck = {
          id: input.id, expiresAt,
          ...(next ? { offer } : {}),
          ...(!exactOwner ? { error: "The hosting app and its backend do not report the same build." }
            : typeof error === "string" ? { error: error.slice(0, 240) }
              : offer && !next ? { error: "The verified Latest build is not newer than this computer." } : {}),
        };
      }
    }
    const owner: NonNullable<HostAppUpdateState["controller"]> = {
      id: input.id, version: input.version, seenAt: this.now(),
      ...(channel ? { channel } : {}),
      ...(installedChannel ? { installedChannel } : {}),
      ...(appCommit ? { sourceCommit: appCommit } : {}),
      ...(sequence !== undefined ? { sequence } : {}),
      ...(latestStaging ? { latestStaging } : {}),
      ...(input.staging === true ? { staging: true as const } : {}),
    };
    let request = state.request ? { ...state.request } : undefined;
    if (
      request &&
      request.phase !== "completed" &&
      this.superseded({
        controller: owner,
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
        (request.snapshotSequence !== undefined && (installedChannel !== "latest" || request.snapshotSequence !== sequence)) ||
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
      const snapshot = isCommit(commit);
      const localSequence = input.localTargetSequence;
      if (
        typeof input.localTarget !== "string" ||
        !releaseVersion(input.localTarget) ||
        (commit !== undefined && !snapshot) ||
        (localSequence !== undefined &&
          (!snapshot || returning || !isSequence(localSequence) ||
            (sequence !== undefined && localSequence <= sequence))) ||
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
          ...(isSequence(localSequence) ? { snapshotSequence: localSequence } : {}),
          ...(returning ? { returnToStable: true as const } : {}),
        };
      else if (request.version !== input.localTarget || request.sourceCommit !== commit ||
        request.snapshotSequence !== localSequence || Boolean(request.returnToStable) !== returning)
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
      if (input.phase !== "error" && request.phase !== "installing" &&
        ((preparing(request.phase) || request.phase === "committing") && input.staging !== true ||
          (request.snapshotSequence !== undefined
            ? channel !== "latest" || !latestStaging
            : channel === "latest" || installedChannel === "latest"))) {
        request.phase = "error";
        request.error = "The hosting desktop changed its update channel. Check this computer again.";
        delete request.detail;
        delete request.progress;
      }
      if (request.returnToStable && input.phase === "installing") checkStableReturn();
      if (request.snapshotSequence !== undefined &&
          (request.phase === "queued" && input.phase === "downloading" ||
            request.phase === "preparing" && input.phase === "staging" ||
            request.phase === "staging" && input.phase === "prepared" ||
            (request.phase === "downloading" || request.phase === "committing") && input.phase === "installing") &&
          (channel !== "latest" || !latestStaging || !sameSnapshot(
            this.verifiedOffer({ controller: owner })?.offer,
            request.sourceCommit ? { version: request.version, sourceCommit: request.sourceCommit, sequence: request.snapshotSequence } : undefined,
          )))
        reject(409, "The verified Latest offer changed or expired. Check this computer again.");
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
      (request.snapshotSequence === undefined || (installedChannel === "latest" && request.snapshotSequence === sequence)) &&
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
      saved.controller.sequence !== sequence ||
      saved.controller.latestStaging !== latestStaging ||
      saved.controller.staging !== (input.staging === true ? true : undefined) ||
      JSON.stringify(saved.request) !== JSON.stringify(request)
    )
      this.store.set("host-app-update", {
        controller: owner,
        ...(request ? { request } : {}),
      });
    return this.view();
  }
}
