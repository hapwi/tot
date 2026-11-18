import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { share } from "@/state/share";
import { getJson, post } from "@/lib/api";
import { updateStep, useDesktopUpdates } from "@/hooks/use-desktop-updates";
import {
  planStep,
  readPlan,
  savePlan,
  UPDATE_EVERYTHING_EVENT,
  type PlanStep,
  type UpdatePlan,
} from "@/lib/update-everything";
import type { HostUpdateView } from "../../../desktop/host-update-client.ts";
import { updatePlanPollMs } from "../../../src/update-timing.ts";

// The runner's latest step, shared with the Settings section without a second runner.
let currentStep: PlanStep | null = null;
const stepListeners = new Set<() => void>();
function publishStep(step: PlanStep | null) {
  if (share(currentStep, step) === currentStep) return;
  currentStep = step;
  for (const listener of stepListeners) listener();
}
export function usePlanStep() {
  return useSyncExternalStore(
    (listener) => {
      stepListeners.add(listener);
      return () => stepListeners.delete(listener);
    },
    () => currentStep,
  );
}

/** The saved plan, kept current across this window's components. */
export function useUpdatePlan() {
  const [plan, setPlan] = useState(readPlan);
  useEffect(() => {
    const sync = () => setPlan(readPlan());
    window.addEventListener(UPDATE_EVERYTHING_EVENT, sync);
    return () => window.removeEventListener(UPDATE_EVERYTHING_EVENT, sync);
  }, []);
  return plan;
}

/** Starts a plan: asks the host to update to `version`, then hands over to the runner. */
export async function startUpdateEverything(version: string, instanceId: string) {
  const next = await post<HostUpdateView>(
    "/api/host-app-update",
    { version, instanceId, latest: true },
    AbortSignal.timeout(15000),
  );
  if (!next.request) throw new Error("The host did not accept the update.");
  savePlan({ version: next.request.version, instanceId, requestId: next.request.id, startedAt: Date.now() });
}

/**
 * Carries a saved plan forward. Mount once, somewhere always present: it polls the host while the
 * host updates and may download this app during that update. Install and relaunch wait until the
 * host receipt matches. The user's single "Update everything" click authorized both.
 */
export function useUpdateEverythingRunner() {
  const plan = useUpdatePlan();
  const { supported, state, run } = useDesktopUpdates();
  const [host, setHost] = useState<HostUpdateView | null>(null);
  const acted = useRef<string | null>(null);
  useEffect(() => {
    if (!plan || !supported) return;
    let alive = true;
    const load = () =>
      getJson<HostUpdateView>("/api/host-app-update", {
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      }).then(
        (view) => alive && setHost((previous) => share(previous, view)),
        () => alive && setHost(null),
      );
    void load();
    const timer = setInterval(() => void load(), updatePlanPollMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [plan, supported]);
  useEffect(() => {
    if (!plan) {
      publishStep(null);
      return;
    }
    const next = planStep(plan, host, state);
    publishStep(next);
    if (next.kind === "done") savePlan(null);
    // download-app overlaps the host update. A download already running is not started again,
    // and install remains a kind "app" action that waits for the host receipt.
    const action =
      next.kind === "app"
        ? next.action
        : next.kind === "download-app" && updateStep(state) === "download"
          ? "download"
          : null;
    if (!action) return;
    // Each action runs once per plan and app state; a retry waits for a new state.
    const key = `${plan.requestId}:${action}:${state?.phase}:${state?.version}`;
    if (acted.current === key) return;
    acted.current = key;
    if (action === "check") savePlan({ ...plan, checked: true });
    if (action === "release") savePlan(null);
    void run(action, plan.version);
  }, [plan, host, state, run]);
}

/** Plain status for the current plan, or null when no plan is running. */
export function planStatus(plan: UpdatePlan | null, step: PlanStep | null) {
  if (!plan || !step) return null;
  if (step.kind === "wait-host") return `Updating the hosting computer to v${plan.version}…`;
  if (step.kind === "download-app")
    return `Downloading this app while the hosting computer updates to v${plan.version}…`;
  if (step.kind === "host-failed") return step.error;
  if (step.kind === "done") return `Everything is on v${plan.version}.`;
  return `The hosting computer is on v${plan.version}. Updating this app…`;
}
