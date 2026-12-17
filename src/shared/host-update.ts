/** An owned host can retry at an idle boundary without interrupting its current turn. */
export class HostUpdateBusyError extends Error {
  readonly decision?: HostUpdateDecisionRef;

  constructor(message: string, decision?: HostUpdateDecisionRef) {
    super(message);
    this.decision = decision;
  }
}

export type HostUpdateDecisionRef = {
  environmentId: string;
  projectId: string;
  threadId: string;
  requestId: string;
};

export type HostInstallResult = {
  origin: string;
  version: string;
  deferred?: { version: string; reason: string; retry?: "provider-session" };
};

export type HostUpdateStatus = {
  phase: "available" | "waiting" | "error";
  version: string;
  reason: string;
  /** Download percent from the host, when it is downloading. */
  progress?: number;
};

export const waitingForProviderSession = "Waiting for active work to save a resumable provider session.";

export const hostInstallStages = {
  preparing: "Verifying and staging the bundled Tot backend before stopping the host.",
  stopping: "Saving conversation state and checking active work before updating the host.",
  backend: "Installing and waiting for the matching Tot backend to become ready.",
  host: "Starting the Tot host and verifying its version and conversation identity.",
  ready: "Tot host verified. Reconnecting the interface…",
  restoring: "The update did not finish. Restoring the previous host.",
} as const;
export type HostInstallStage = keyof typeof hostInstallStages;

/** Small, read-only receipt on the authenticated state stream. No installer details or controls. */
export type HostUpdateNotice = {
  instanceId: string;
  request: {
    id: string;
    version: string;
    phase: "queued" | "downloading" | "installing" | "completed" | "error";
  } | null;
};

export function hostUpdateNotice(
  view: {
    instanceId: string;
    backendVersion: string;
    appVersion: string | null;
    request: { id: string; version: string; phase: string; detail?: string; sourceCommit?: string } | null;
  },
): HostUpdateNotice {
  const { instanceId, backendVersion, appVersion, request } = view;
  if (
    !request ||
    (request.phase === "completed" &&
      (backendVersion !== request.version || appVersion !== request.version)) ||
    (request.phase !== "completed" &&
      request.phase !== "error" &&
      request.phase !== "installing" &&
      !request.sourceCommit &&
      backendVersion === request.version &&
      appVersion === request.version)
  )
    return { instanceId, request: null };
  const waiting = request.phase === "installing" && request.detail === waitingForProviderSession;
  const phase = request.phase === "committing" || waiting ? "queued" : request.phase;
  if (!isHostUpdatePhase(phase)) return { instanceId, request: null };
  return {
    instanceId,
    request: { id: request.id, version: request.version, phase },
  };
}

export function readHostUpdateNotice(value: unknown): HostUpdateNotice | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    !("instanceId" in value) ||
    typeof value.instanceId !== "string" ||
    !("request" in value)
  )
    return;
  const { instanceId, request } = value;
  if (request === null) return { instanceId, request };
  if (
    !request ||
    typeof request !== "object" ||
    !("id" in request) ||
    typeof request.id !== "string" ||
    !("version" in request) ||
    typeof request.version !== "string" ||
    !("phase" in request) ||
    !isHostUpdatePhase(request.phase)
  )
    return;
  return {
    instanceId,
    request: { id: request.id, version: request.version, phase: request.phase },
  };
}

function isHostUpdatePhase(
  value: unknown,
): value is NonNullable<HostUpdateNotice["request"]>["phase"] {
  return (
    value === "queued" ||
    value === "downloading" ||
    value === "installing" ||
    value === "completed" ||
    value === "error"
  );
}

export const activeHostUpdate = (notice: HostUpdateNotice | null) =>
  Boolean(
    notice?.request && notice.request.phase !== "completed" && notice.request.phase !== "error",
  );

export function sameHostUpdate(a: HostUpdateNotice | null, b: HostUpdateNotice) {
  return Boolean(
    a?.request &&
    b.request &&
    a.instanceId === b.instanceId &&
    a.request.id === b.request.id &&
    a.request.version === b.request.version,
  );
}
