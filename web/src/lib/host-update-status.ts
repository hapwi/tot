import type { HostUpdateView } from "../../../desktop/host-update-client.ts";

export function completedHostUpdate(view: HostUpdateView, id: string, instanceId: string) {
  const request = view.request;
  return (
    view.instanceId === instanceId &&
    request?.id === id &&
    request.phase === "completed" &&
    view.backendVersion === request.version &&
    view.appVersion === request.version
  );
}
export function hostUpdateMessage(view: HostUpdateView, connectionError: string | null) {
  if (connectionError) return connectionError;
  const request = view.request;
  if (request?.phase === "error")
    return request.error ?? "The host update failed. Check for updates to retry.";
  if (request && request.phase !== "completed") {
    if (!view.available)
      return "The hosting app is not reporting progress. Keep Tot open on the hosting computer. Your update request is saved; reconnecting…";
    if (request.detail) return request.detail;
    if (request.phase === "queued")
      return "Update requested. Waiting for the hosting computer to start.";
    if (request.phase === "downloading")
      return "The hosting computer is downloading and verifying the update.";
    return "Restarting the hosting app and syncing its backend. Reconnecting…";
  }
  if (request && completedHostUpdate(view, request.id, view.instanceId))
    return `Updated to ${request.version}. The hosting app and backend match.`;
  return !view.available
    ? "Open Tot on the hosting computer to enable coordinated updates."
    : "Update the hosting app and backend together. Active work is allowed to finish first.";
}
