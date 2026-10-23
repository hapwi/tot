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
};
