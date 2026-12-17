import { ChangedUpdateOffer, changedUpdateOffer } from "../../../src/desktop-support/update-offer.ts";
import { hostReconnectWaitMs } from "../../../src/update-timing.ts";
export type HostUpdateView = {
  instanceId: string;
  backendVersion: string;
  appVersion: string | null;
  available: boolean;
  request: {
    id: string;
    version: string;
    phase: "queued" | "preparing" | "prepared" | "staging" | "committing" | "downloading" | "installing" | "completed" | "error";
    error?: string;
    detail?: string;
    progress?: number;
  } | null;
};

export function hostUpdateTransport(origin: string, fetchHost: typeof fetch) {
  return async (input?: Record<string, unknown>): Promise<HostUpdateView> => {
    const response = await fetchHost(`${origin}/api/host-app-update`, {
      method: input ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: input ? { "content-type": "application/json", "x-tot-request": "1", origin } : {},
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    if (!response.ok) {
      if (response.status === 404)
        throw new Error(
          "This host needs an initial update on its hosting computer before it supports remote coordinated updates.",
        );
      const value = await response.json().catch(() => null);
      if (response.status === 409 && value?.error === changedUpdateOffer)
        throw new ChangedUpdateOffer();
      throw Object.assign(new Error(value?.error ?? "The host did not accept the Tot update."), {
        status: response.status,
      });
    }
    return response.json();
  };
}

/** Reconnect across the host restart; completion requires its exact requested app/backend pair. */
export async function updateRemoteHost({
  version,
  original,
  transport,
  progress,
  wait = () => new Promise<void>((resolve) => setTimeout(resolve, hostReconnectWaitMs)),
  attempts = Math.ceil((15 * 60_000) / hostReconnectWaitMs),
}: {
  version: string;
  original?: HostUpdateView;
  transport: ReturnType<typeof hostUpdateTransport>;
  progress: (
    reason: string,
    percent: number | undefined,
    phase: NonNullable<HostUpdateView["request"]>["phase"] | "reconnecting",
  ) => void;
  wait?: () => Promise<void>;
  attempts?: number;
}) {
  original ??= await transport();
  let view = await transport({ version, instanceId: original.instanceId });
  const id = view.request?.id;
  if (!id || view.request?.version !== version)
    throw new Error("The host accepted a different update request.");
  const deadline = Date.now() + 15 * 60_000;
  let reconnecting = false;
  for (let i = 0; i < attempts && Date.now() < deadline; i++) {
    const request = view.request;
    if (
      view.instanceId !== original.instanceId ||
      !request ||
      request.id !== id ||
      request.version !== version
    )
      throw new Error("The host update identity changed. Recheck its status before retrying.");
    if (request.phase === "error") throw new Error(request.error ?? "The host update failed.");
    if (request.phase === "completed") {
      if (view.backendVersion !== version || view.appVersion !== version)
        throw new Error("The host app and backend did not confirm the requested version.");
      return view;
    }
    if (!reconnecting)
      progress(
        request.detail ??
          (request.phase === "installing"
            ? "Restarting Tot on the hosting computer. Reconnecting…"
            : "The hosting computer is preparing the Tot update."),
        request.phase === "downloading" ? request.progress : undefined,
        request.phase,
      );
    await wait();
    try {
      view = await transport();
      reconnecting = false;
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        [401, 403].includes(Number(error.status))
      )
        throw error;
      if (!reconnecting)
        progress(
          "Restarting Tot on the hosting computer. Reconnecting…",
          undefined,
          "reconnecting",
        );
      reconnecting = true;
    }
  }
  throw new Error(
    "The host update has not confirmed completion. Its saved request is retained; reconnect to check it before retrying.",
  );
}
