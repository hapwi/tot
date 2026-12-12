import { alphaVersion, stableTransition, newerVersion, releaseVersion } from "./release-version.ts";
import { ChangedUpdateOffer } from "./update-offer.ts";
import { ReleaseDownloads } from "./release-download.ts";
import type { HostUpdateStatus } from "../src/shared/host-update.ts";

export type DownloadStage =
  | "authorizing"
  | "downloading"
  | "downloading-changes"
  | "verifying"
  | "unpacking"
  | "preparing";
export type UpdateState = {
  hostUpdate?: HostUpdateStatus;
  currentVersion: string;
  phase: "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "error";
  mode: "automatic" | "download";
  /** Stable releases are the default; retain legacy alpha update support. */
  track: "alpha" | "stable";
  version?: string;
  releaseUrl?: string;
  progress?: number;
  downloadStage?: DownloadStage;
  /**
   * Set from the moment Install is pressed until Tot quits, so the update control shows what is
   * happening instead of waiting silently: saving work, finishing the unpack, then restarting.
   */
  installStage?: "saving" | "preparing" | "restarting";
  /** Why this install cannot update itself and opens the release page instead. */
  manualReason?: string;
  /** Bullets from the matching GitHub release, already reduced to bounded plain text. */
  notes?: { items: string[]; more: number };
  releases?: { version: string; notes?: { items: string[]; more: number } }[];
  /** When the host last answered a check, in epoch milliseconds. */
  checkedAt?: number;
  /** When a check the user asked for found this app current, so the header can say so briefly. */
  confirmedCurrentAt?: number;
  error?: string;
  errorContext?: "check" | "download" | "install";
};
const NOTE_LIMIT = 40;
const NOTE_LENGTH = 1200;
const NOTE_TOTAL = 12000;
/** A full changelog keeps only the offered version's section; other versions' bullets never appear. */
function offeredSection(body: string, version: string): string | undefined {
  const sections = body.split(/^## /m);
  if (sections.length < 2) return body;
  let pending: string | undefined;
  for (const section of sections.slice(1)) {
    const newline = section.indexOf("\n");
    const heading = (newline < 0 ? section : section.slice(0, newline)).trim();
    const rest = newline < 0 ? "" : section.slice(newline + 1);
    if (heading.split(/\s+/)[0] === version) return rest;
    if (heading === "Unreleased" && /^Candidate: *(\S+) *$/m.exec(rest)?.[1] === version)
      pending = rest;
  }
  return pending;
}
/** Only the release's own bullet lines survive; links, markup and control characters never reach the UI. */
export function releaseNotes(value: unknown, version?: string): UpdateState["notes"] {
  if (typeof value !== "string") return undefined;
  const body = value.slice(0, 20000).replace(/\r\n?/g, "\n");
  const scoped = version ? offeredSection(body, version) : body;
  if (!scoped) return undefined;
  const items: string[] = [];
  let total = 0;
  let more = 0;
  const plain = scoped.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  for (const line of plain.split("\n")) {
    const bullet = /^ {0,3}[-*] +(.+)$/.exec(line);
    if (!bullet) continue;
    let text = bullet[1]
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]*>/g, "")
      .replace(/[`*_]/g, "")
      // eslint-disable-next-line no-control-regex -- strips control and bidirectional override characters from release notes
      .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    if (text.length > NOTE_LENGTH) {
      const cut = text.slice(0, NOTE_LENGTH - 1);
      const space = cut.lastIndexOf(" ");
      text = `${(space > NOTE_LENGTH / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
    }
    if (more || items.length >= NOTE_LIMIT || total + text.length > NOTE_TOTAL) more++;
    else {
      items.push(text);
      total += text.length;
    }
  }
  return items.length ? { items, more } : undefined;
}
export function updateReleaseNotes(
  value: unknown,
  current: string,
  target: string,
  notes: unknown,
): NonNullable<UpdateState["releases"]> {
  const groups = new Map<string, { version: string; notes: UpdateState["notes"] }>();
  groups.set(target, { version: target, notes: releaseNotes(notes, target) });
  if (Array.isArray(value))
    for (const item of value) {
      if (
        !item ||
        typeof item !== "object" ||
        !releaseVersion(item.version) ||
        !newerVersion(item.version, current) ||
        newerVersion(item.version, target)
      )
        continue;
      groups.set(item.version, {
        version: item.version,
        notes: releaseNotes(item.notes, item.version) ?? groups.get(item.version)?.notes,
      });
    }
  return [...groups.values()].sort((a, b) => (newerVersion(a.version, b.version) ? -1 : 1));
}
/** Background checks reuse a recent answer so focus and polling never hammer the host or GitHub. */
export const BACKGROUND_CHECK_MIN_AGE_MS = 10 * 60 * 1000;
type Updater = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  disableDifferentialDownload: boolean;
  channel: string | null;
  on(event: "download-progress", listener: (info: { percent: number }) => void): unknown;
  on(event: "update-downloaded", listener: (info?: { downloadedFile?: string }) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  checkForUpdates(): Promise<{ updateInfo: { version: string } } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(silent: boolean, runAfter: boolean): void;
};
/** The Mac path: verified download beside the app, then a helper swaps it in after Tot quits. */
export type MacInstaller = {
  download(onProgress: (percent: number, stage?: DownloadStage) => void): Promise<void>;
  install(): Promise<void>;
};
export class DesktopUpdates {
  state: UpdateState;
  private updater: Updater | null = null;
  private installer: MacInstaller | null = null;
  private options: {
    version: string;
    origin: string;
    automatic: boolean;
    /** Off where the block map is a separate file a signed download URL cannot reach. */
    differential?: boolean;
    emit: (state: UpdateState) => void;
    createUpdater: (version: string) => Promise<Updater>;
    mac?: {
      unavailable: string | null;
      create: (version: string, fetchAsset: (name: string) => Promise<Response>) => MacInstaller;
    };
    fetch?: typeof fetch;
    now?: () => number;
    beforeInstall?: (version: string) => Promise<void>;
    beforeRestart?: (version: string) => Promise<void>;
    /** Runs on a finished download, before the restart; the restart waits for it. */
    prepareInstall?: (file: string) => Promise<unknown>;
    /** Restore an owned backend if preparation or app replacement fails. */
    afterInstallFailure?: (version: string) => Promise<void>;
  };
  private downloaded = false;
  private prepared: Promise<unknown> | null = null;
  constructor(options: DesktopUpdates["options"]) {
    this.options = options;
    this.state = {
      currentVersion: options.version,
      phase: "idle",
      mode:
        options.automatic || (options.mac && !options.mac.unavailable) ? "automatic" : "download",
      track: alphaVersion(options.version) ? "alpha" : "stable",
      manualReason: options.automatic ? undefined : (options.mac?.unavailable ?? undefined),
    };
  }
  private set(patch: Partial<UpdateState>) {
    this.state = { ...this.state, ...patch };
    this.options.emit(this.state);
    return this.state;
  }
  private downloadProgress(percent: number, downloadStage: DownloadStage) {
    if (this.state.phase !== "downloading" || !Number.isFinite(percent)) return;
    const progress = Math.max(0, Math.min(100, Math.round(percent)));
    if (progress !== this.state.progress || downloadStage !== this.state.downloadStage)
      this.set({ progress, downloadStage });
  }
  /** Shows a message in the update control instead of a dialog; checking again clears it. */
  report(error: string) {
    if (["checking", "downloading", "ready"].includes(this.state.phase)) return this.state;
    return this.set({ phase: "error", errorContext: "check", error });
  }
  setHostUpdate(hostUpdate: HostUpdateStatus | undefined) {
    return this.set({ hostUpdate });
  }
  private fail(error: unknown, errorContext: NonNullable<UpdateState["errorContext"]>) {
    return this.set({
      phase: "error",
      installStage: undefined,
      errorContext,
      error:
        error instanceof Error
          ? error.message.replace(
              /https:\/\/(?:release-assets|objects)\.githubusercontent\.com\/[^\s]+/g,
              "[GitHub release asset]",
            )
          : "The Tot update failed. Try again.",
    });
  }
  /** A verified download stays installable after a failed restart, so a retry does not download again. */
  get installable() {
    return (
      this.downloaded &&
      (this.state.phase === "ready" ||
        (this.state.phase === "error" && this.state.errorContext === "install"))
    );
  }
  private checking: Promise<UpdateState> | null = null;
  private backgroundCheck = false;
  check(options: { background?: boolean } = {}): Promise<UpdateState> {
    if (this.checking) {
      if (!options.background && this.backgroundCheck)
        return this.checking.then(() => this.check(options));
      return this.checking;
    }
    this.backgroundCheck = Boolean(options.background);
    this.checking = this.readOffer(options).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }
  private async readOffer(options: { background?: boolean }) {
    if (
      this.state.phase === "downloading" ||
      this.installing ||
      this.recovering ||
      this.installCommitted ||
      this.state.installStage
    )
      return this.state;
    if (options.background) {
      const now = (this.options.now ?? Date.now)();
      if (
        this.state.phase !== "error" &&
        this.state.checkedAt !== undefined &&
        now - this.state.checkedAt < BACKGROUND_CHECK_MIN_AGE_MS
      )
        return this.state;
    }
    const retained = this.installable;
    if (!retained && this.state.phase !== "available")
      this.set({ phase: "checking", error: undefined, errorContext: undefined });
    try {
      const response = await (this.options.fetch ?? fetch)(
        `${this.options.origin}/api/desktop-updates?current=${encodeURIComponent(this.options.version)}${options.background ? "" : "&refresh=1"}`,
        { redirect: "error", signal: AbortSignal.timeout(25000), cache: "no-store" },
      );
      if (!response.ok)
        throw new Error(
          "Update checks are unavailable. Update the Tot host or check its GitHub access.",
        );
      const release = await response.json();
      const checkedAt = (this.options.now ?? Date.now)();
      if (!release.available) {
        this.clearOffer();
        return this.set({
          phase: "current",
          version: undefined,
          progress: undefined,
          releaseUrl: undefined,
          notes: undefined,
          releases: undefined,
          error: undefined,
          errorContext: undefined,
          checkedAt,
          confirmedCurrentAt: options.background ? undefined : checkedAt,
        });
      }
      if (
        typeof release.version !== "string" ||
        !releaseVersion(release.version) ||
        !newerVersion(release.version, this.options.version) ||
        (release.releaseUrl !== `https://github.com/hapwi/tot/releases/tag/v${release.version}` &&
          release.releaseUrl !== `https://github.com/hapwi/tot-releases/releases/tag/v${release.version}`)
      )
        throw new Error("The Tot host returned an invalid release identity.");
      if (release.version === this.state.version && (retained || this.state.phase === "available"))
        return this.set({ checkedAt });
      this.clearOffer();
      if (this.state.phase !== "checking")
        this.set({
          phase: "checking",
          version: undefined,
          progress: undefined,
          error: undefined,
          errorContext: undefined,
          installStage: undefined,
          downloadStage: undefined,
        });
      if (this.options.automatic) {
        const updater = await this.options.createUpdater(release.version);
        updater.autoDownload = false;
        updater.autoInstallOnAppQuit = false;
        updater.allowPrerelease = true;
        updater.allowDowngrade = stableTransition(release.version, this.options.version);
        updater.channel = alphaVersion(release.version) ? "alpha" : "latest";
        updater.disableDifferentialDownload = this.options.differential === false;
        updater.on("download-progress", (info) => {
          if (this.updater === updater)
            this.downloadProgress(info.percent, info.percent >= 100 ? "verifying" : "downloading");
        });
        updater.on("update-downloaded", (info) => {
          if (this.updater !== updater) return;
          this.downloaded = true;
          if (info?.downloadedFile && this.options.prepareInstall)
            this.prepared = this.options.prepareInstall(info.downloadedFile).catch(() => {});
          this.set({ phase: "ready", progress: 100, error: undefined, errorContext: undefined });
        });
        updater.on("error", (error) => {
          if (this.updater !== updater) return;
          this.fail(
            error,
            this.state.phase === "downloading" ? "download" : this.downloaded ? "install" : "check",
          );
          // Some updater implementations emit an installation error after
          // quitAndInstall returns instead of rejecting that call.
          if (this.installCommitted) void this.recoverInstall(this.state.version!);
        });
        this.updater = updater;
        const result = await updater.checkForUpdates();
        if (!result || result.updateInfo.version !== release.version)
          throw new Error("The update feed does not match the selected Tot release.");
      } else if (this.options.mac && !this.options.mac.unavailable) {
        const downloads = new ReleaseDownloads(
          release.version,
          this.options.origin,
          this.options.fetch ?? fetch,
        );
        this.installer = this.options.mac.create(release.version, (name) => downloads.asset(name));
      }
      return this.set({
        phase: "available",
        checkedAt,
        version: release.version,
        releaseUrl: release.releaseUrl,
        notes: releaseNotes(release.notes, release.version),
        releases: updateReleaseNotes(
          release.releases,
          this.options.version,
          release.version,
          release.notes,
        ),
      });
    } catch (error) {
      if (retained && this.installable) {
        if (options.background) return this.state;
        throw error;
      }
      this.clearOffer();
      return this.fail(error, "check");
    }
  }
  private clearOffer() {
    this.updater = null;
    this.installer = null;
    this.downloaded = false;
    this.prepared = null;
  }
  private downloading: Promise<UpdateState> | null = null;
  download(): Promise<UpdateState> {
    this.downloading ??= this.fetchDownload().finally(() => {
      this.downloading = null;
    });
    return this.downloading;
  }
  private async fetchDownload() {
    if (this.checking) await this.checking;
    const retry = this.state.phase === "error" && this.state.errorContext === "download";
    if (
      (this.state.phase !== "available" && !retry) ||
      !(this.updater || this.installer) ||
      this.downloaded
    )
      throw new Error("Check for an automatic Tot update first.");
    this.set({
      phase: "downloading",
      progress: 0,
      downloadStage: "authorizing",
      error: undefined,
      errorContext: undefined,
    });
    try {
      if (this.installer) {
        const installer = this.installer;
        await installer.download((progress, downloadStage = "downloading") => {
          if (this.installer === installer) this.downloadProgress(progress, downloadStage);
        });
        if (this.installer !== installer) return this.state;
        this.downloaded = true;
        return this.set({ phase: "ready", progress: 100 });
      }
      // Refresh short-lived direct URLs when Download is clicked, even hours after the check.
      const checked = await this.updater!.checkForUpdates();
      if (checked?.updateInfo.version !== this.state.version)
        throw new Error("The update feed changed before the download. Check for updates again.");
      this.set({ downloadStage: "downloading" });
      await this.updater!.downloadUpdate();
    } catch (error) {
      return this.fail(error, "download");
    }
    return this.state;
  }
  /** A click on a general update offer follows the latest release. An accepted host plan stays exact. */
  async applyOffer(action: "download" | "install", expectedVersion?: string) {
    if (this.downloading) await this.downloading;
    if (this.installCommitted || this.installing) return this.installing ?? this.state;
    const state =
      expectedVersion && expectedVersion === this.state.version ? this.state : await this.check();
    if (expectedVersion && expectedVersion !== state.version) throw new ChangedUpdateOffer();
    if (
      state.phase === "available" ||
      (state.phase === "error" && state.errorContext === "download")
    )
      await this.download();
    if (this.downloading) await this.downloading;
    if (action === "install" && this.installable) return this.install();
    return this.state;
  }
  install(): UpdateState | Promise<UpdateState> {
    if (!this.downloaded || !(this.updater || this.installer))
      throw new Error("Download the Tot update before restarting.");
    if (this.recovering) return this.recovering;
    if (this.installCommitted) return this.state;
    if (this.installing) return this.installing;
    this.set({
      phase: "ready",
      error: undefined,
      errorContext: undefined,
      installStage: this.prepared || !this.options.beforeInstall ? "preparing" : "saving",
    });
    if (
      this.options.beforeInstall ||
      this.options.beforeRestart ||
      this.options.afterInstallFailure
    ) {
      const version = this.state.version!;
      this.installing = (async () => {
        try {
          // Finish the background extraction before taking the running host out of service.
          if (this.prepared) await this.prepared;
          if (this.options.beforeInstall) {
            this.set({ installStage: "saving" });
            await this.options.beforeInstall(version);
          }
          await this.options.beforeRestart?.(version);
          const state = await this.applyInstall();
          if (state.phase !== "error") {
            this.installCommitted = true;
            return state;
          }
        } catch (error) {
          if (error instanceof ChangedUpdateOffer) {
            this.downloaded = false;
            this.updater = null;
            this.installer = null;
            this.fail(error, "check");
          } else this.fail(error, "install");
        }
        return this.recoverInstall(version);
      })().finally(() => {
        this.installing = null;
      });
      return this.installing;
    }
    return this.applyInstall();
  }
  private installing: Promise<UpdateState> | null = null;
  private installCommitted = false;
  private recovering: Promise<UpdateState> | null = null;
  private recoverInstall(version: string) {
    if (this.recovering) return this.recovering;
    this.installCommitted = false;
    this.recovering = (async () => {
      try {
        await this.options.afterInstallFailure?.(version);
      } catch (error) {
        this.fail(
          new Error(
            `${this.state.error} Tot could not restore its previous host: ${error instanceof Error ? error.message : String(error)}`,
          ),
          "install",
        );
      }
      return this.state;
    })().finally(() => {
      this.recovering = null;
    });
    return this.recovering;
  }
  private applyInstall(): UpdateState | Promise<UpdateState> {
    if (this.installer) {
      this.set({ installStage: "restarting" });
      return this.installer.install().then(
        () => this.state,
        (error) => this.fail(error, "install"),
      );
    }
    const restart = () => {
      this.set({ installStage: "restarting" });
      try {
        this.updater!.quitAndInstall(false, true);
      } catch (error) {
        return this.fail(error, "install");
      }
      return this.state;
    };
    // An update being unpacked ahead of the restart finishes first, so the restart is instant.
    if (!this.prepared) return restart();
    this.set({ installStage: "preparing" });
    return this.prepared.then(restart);
  }
}
