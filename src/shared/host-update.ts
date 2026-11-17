/** An owned host can retry at an idle boundary without interrupting its current turn. */
export class HostUpdateBusyError extends Error {}

export type HostInstallResult = {
  origin: string;
  version: string;
  deferred?: { version: string; reason: string };
};

export type HostUpdateStatus = {
  phase: "available" | "waiting" | "error";
  version: string;
  reason: string;
  /** Download percent from the host, when it is downloading. */
  progress?: number;
};

export const hostInstallStages = {
  preparing: "Verifying and staging the bundled Tot backend before stopping the host.",
  stopping: "Saving conversation state and checking active work before updating the host.",
  backend: "Installing and waiting for the matching Tot backend to become ready.",
  host: "Starting the Tot host and verifying its version and conversation identity.",
  ready: "Tot host verified. Reconnecting the interface…",
  restoring: "The update did not finish. Restoring the previous host.",
} as const;
export type HostInstallStage = keyof typeof hostInstallStages;
