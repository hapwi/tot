export type UpdateState = {
  currentVersion: string;
  phase: "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "error";
  mode: "automatic" | "download";
  version?: string;
  releaseUrl?: string;
  progress?: number;
  error?: string;
};
type Updater = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  disableDifferentialDownload: boolean;
  channel: string;
  on(event: "download-progress", listener: (info: { percent: number }) => void): unknown;
  on(event: "update-downloaded", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  checkForUpdates(): Promise<{ updateInfo: { version: string } } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(silent: boolean, runAfter: boolean): void;
};
export class DesktopUpdates {
  state: UpdateState;
  private updater: Updater | null = null;
  private options: {
    version: string;
    origin: string;
    automatic: boolean;
    emit: (state: UpdateState) => void;
    createUpdater: (url: string) => Promise<Updater>;
    fetch?: typeof fetch;
  };
  constructor(options: DesktopUpdates["options"]) {
    this.options = options;
    this.state = {
      currentVersion: options.version,
      phase: "idle",
      mode: options.automatic ? "automatic" : "download",
    };
  }
  private set(patch: Partial<UpdateState>) {
    this.state = { ...this.state, ...patch };
    this.options.emit(this.state);
    return this.state;
  }
  private fail(error: unknown) {
    return this.set({
      phase: "error",
      error: error instanceof Error ? error.message : "The Tot update failed. Try again.",
    });
  }
  async check() {
    if (["checking", "downloading", "ready"].includes(this.state.phase)) return this.state;
    this.updater = null;
    this.set({ phase: "checking", error: undefined, version: undefined, releaseUrl: undefined });
    try {
      const response = await (this.options.fetch ?? fetch)(
        `${this.options.origin}/api/desktop-updates?current=${encodeURIComponent(this.options.version)}`,
        { redirect: "error", signal: AbortSignal.timeout(25000), cache: "no-store" },
      );
      if (!response.ok)
        throw new Error(
          "Update checks are unavailable. Update the Tot host or check its GitHub access.",
        );
      const release = await response.json();
      if (!release.available) return this.set({ phase: "current" });
      if (
        typeof release.version !== "string" ||
        !/^\d+\.\d+\.\d+-alpha\.[1-9]\d*$/.test(release.version) ||
        release.releaseUrl !== `https://github.com/hapwi/tot/releases/tag/v${release.version}`
      )
        throw new Error("The Tot host returned an invalid release identity.");
      if (this.options.automatic) {
        const updater = await this.options.createUpdater(
          `${this.options.origin}/api/desktop-updates/v${release.version}/`,
        );
        updater.autoDownload = false;
        updater.autoInstallOnAppQuit = false;
        updater.allowPrerelease = true;
        updater.allowDowngrade = false;
        updater.channel = "alpha";
        updater.disableDifferentialDownload = true;
        updater.on("download-progress", (info) => {
          if (this.updater === updater)
            this.set({ progress: Math.max(0, Math.min(100, Math.round(info.percent))) });
        });
        updater.on("update-downloaded", () => {
          if (this.updater === updater) this.set({ phase: "ready", progress: 100 });
        });
        updater.on("error", (error) => {
          if (this.updater === updater) this.fail(error);
        });
        this.updater = updater;
        const result = await updater.checkForUpdates();
        if (!result || result.updateInfo.version !== release.version)
          throw new Error("The update feed does not match the selected Tot release.");
      }
      return this.set({
        phase: "available",
        version: release.version,
        releaseUrl: release.releaseUrl,
      });
    } catch (error) {
      this.updater = null;
      return this.fail(error);
    }
  }
  async download() {
    if (this.state.phase !== "available" || !this.updater)
      throw new Error("Check for an automatic Tot update first.");
    this.set({ phase: "downloading", progress: 0, error: undefined });
    try {
      await this.updater.downloadUpdate();
    } catch (error) {
      return this.fail(error);
    }
    return this.state;
  }
  install() {
    if (this.state.phase !== "ready" || !this.updater)
      throw new Error("Download the Tot update before restarting.");
    this.updater.quitAndInstall(false, true);
    return this.state;
  }
}
