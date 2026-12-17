import type { DownloadStage } from "../../../src/desktop-support/mac-update.ts";
import type { HostUpdateStatus } from "../../../src/shared/host-update.ts";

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
