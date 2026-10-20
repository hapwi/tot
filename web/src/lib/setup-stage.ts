import { isConnected, type TotState } from "@/lib/api";

export type SetupStage = "connect" | "discover" | "model" | "ready";

export function setupStage(
  state: Pick<TotState, "connection" | "discovery" | "selection"> &
    Partial<Pick<TotState, "coordinator">>,
): SetupStage {
  if (state.coordinator?.backend === "paused") return "model";
  if (state.coordinator?.backend === "tot-t3")
    return state.coordinator.selection && state.coordinator.session?.threadId ? "ready" : "model";
  if (state.coordinator?.backend === "tot-provider") {
    return state.coordinator.selection && state.coordinator.session?.nativeThreadId
      ? "ready"
      : "model";
  }
  if (!isConnected(state)) return "connect";
  if (!state.discovery) return "discover";
  if (!state.selection) return "model";
  return "ready";
}
