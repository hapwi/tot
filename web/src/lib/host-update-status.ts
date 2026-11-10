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
/** Show one release only when the complete host confirms it. */
export function hostUpdateVersion(view: HostUpdateView) {
  const request = view.request;
  if (request && !["completed", "error"].includes(request.phase))
    return `Updating to ${request.version}`;
  if (!view.appVersion) return "Tot version unavailable";
  if (view.appVersion !== view.backendVersion) return "Update incomplete";
  return `Version ${view.backendVersion}`;
}

export function hostUpdateOffer(
  view: Pick<HostUpdateView, "backendVersion" | "appVersion">,
  release: { available: boolean; version: string | null },
) {
  return release.version &&
    (release.available ||
      (release.version === view.backendVersion && view.appVersion !== release.version))
    ? release.version
    : null;
}

export function hostUpdateMessage(
  view: HostUpdateView,
  connectionError: string | null,
  offered: string | null = null,
) {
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
    return "Restarting Tot on the hosting computer. Reconnecting…";
  }
  if (view.appVersion && view.appVersion !== view.backendVersion)
    return "The Tot update did not finish. Check for updates to retry.";
  if (offered) return `Outdated · Version ${offered} is available.`;
  if (request && completedHostUpdate(view, request.id, view.instanceId))
    return `Tot was updated to ${request.version}.`;
  return !view.available
    ? "Open Tot on the hosting computer to enable updates."
    : "Update Tot on the hosting computer from this device. Keep the hosting app open; eligible working threads resume according to the recovery setting below.";
}
