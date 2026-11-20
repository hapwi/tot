import { newerVersion } from "../../../desktop/release-version.ts";
import { completedHostUpdate } from "./host-update-status.ts";
import type { HostUpdateView } from "../../../desktop/host-update-client.ts";
import type { UpdateState } from "../../../desktop/updates.ts";
import { updateStep } from "@/hooks/use-desktop-updates";

/**
 * "Update everything" from a client computer: the hosting computer updates first, then this app.
 * This app may download while that host update is still running. It must not install or relaunch
 * until the host receipt matches, and a failed host update does not install this app. The plan
 * survives the reload a completed host update triggers.
 */
export type UpdatePlan = {
  version: string;
  instanceId: string;
  requestId: string;
  startedAt: number;
  /** This app's own update check already ran once for the plan. */
  checked?: boolean;
};

export type PlanStep =
  | { kind: "wait-host" }
  | { kind: "host-failed"; error: string }
  | { kind: "app"; action: "check" | "download" | "install" | "release" }
  /** The host update is still running. Download this app; do not install or relaunch. */
  | { kind: "download-app" }
  | { kind: "wait-app" }
  | { kind: "done" };

/** The next thing the plan needs, from the host's update view and this app's update state. */
export function planStep(
  plan: UpdatePlan,
  host: HostUpdateView | null,
  app: UpdateState | null,
): PlanStep {
  if (!host) return { kind: "wait-host" };
  if (host.instanceId !== plan.instanceId)
    return { kind: "host-failed", error: "This app is now connected to a different host." };
  if (host.request?.id === plan.requestId && host.request.phase === "error")
    return { kind: "host-failed", error: host.request.error ?? "The host update failed." };
  const step = app ? updateStep(app) : null;
  if (step && ["download", "install", "release"].includes(step) && app?.version !== plan.version) {
    if (!plan.checked && app?.version && newerVersion(plan.version, app.version))
      return { kind: "app", action: "check" };
    return {
      kind: "host-failed",
      error: "The desktop update offer changed. Check for updates before continuing.",
    };
  }
  const request = host.request;
  const hostReady =
    completedHostUpdate(host, plan.requestId, plan.instanceId) && request?.version === plan.version;
  if (!hostReady) {
    // Same update, still running: download may overlap. Install waits for the receipt.
    const updating =
      request?.id === plan.requestId &&
      request.version === plan.version &&
      (request.phase === "queued" ||
        request.phase === "downloading" ||
        request.phase === "installing");
    if (updating && (step === "download" || step === "downloading"))
      return { kind: "download-app" };
    return { kind: "wait-host" };
  }
  if (!app) return { kind: "wait-app" };
  if (app.currentVersion === plan.version) return { kind: "done" };
  if (step === "download" || step === "install" || step === "release")
    return { kind: "app", action: step };
  if (step === "downloading" || step === "installing" || app.phase === "checking")
    return { kind: "wait-app" };
  // After the host's reload this app may not have looked for its own update yet.
  return plan.checked ? { kind: "wait-app" } : { kind: "app", action: "check" };
}

const KEY = "tot:update-everything";
export const UPDATE_EVERYTHING_EVENT = "tot-update-everything";

export function readPlan(): UpdatePlan | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    // A plan older than a day is abandoned rather than resumed unexpectedly.
    return value && Date.now() - value.startedAt < 864e5 ? (value as UpdatePlan) : null;
  } catch {
    return null;
  }
}

export function savePlan(plan: UpdatePlan | null) {
  try {
    if (plan) sessionStorage.setItem(KEY, JSON.stringify(plan));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* Storage may be unavailable; the plan then lasts only for this page. */
  }
  window.dispatchEvent(new CustomEvent(UPDATE_EVERYTHING_EVENT));
}

/** The hosting desktop loads Tot from loopback; its own app update already updates its backend. */
export const hostedHere = () => ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
