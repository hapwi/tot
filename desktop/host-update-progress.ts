import type { HostUpdateView } from "./host-update-client.ts";
import type { UpdateState } from "./updates.ts";

/** Report post-relaunch backend failures too, not just failures in the original download call. */
export function hostUpdateFeedback(request: HostUpdateView["request"], state: UpdateState) {
  if (!request || ["completed", "error"].includes(request.phase)) return {};
  const local = state.hostUpdate;
  if (
    request.phase === "installing" &&
    request.version === state.currentVersion &&
    local?.version === request.version
  ) {
    if (local.phase === "error")
      return { requestId: request.id, phase: "error", error: local.reason };
    if (local.phase === "waiting") return { requestId: request.id, detail: local.reason };
  }
  if (request.phase === "downloading" && state.version === request.version) {
    if (state.phase === "error")
      return {
        requestId: request.id,
        phase: "error",
        error: state.error ?? "The host download failed.",
      };
    if (state.phase === "downloading")
      return {
        requestId: request.id,
        detail:
          typeof state.progress === "number"
            ? `Downloading Tot: ${Math.round(Math.max(0, Math.min(100, state.progress)))}%.`
            : "Downloading and verifying the Tot app.",
      };
  }
  return {};
}

/** execFile's first line is the command, not the installer failure users need. */
export function hostInstallerError(error: unknown): Error {
  const stderr =
    error && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
  const reason = [...stderr.matchAll(/^\w*Error: (.+)$/gm)].at(-1)?.[1];
  return new Error(
    reason?.slice(0, 300) ?? "The backend installer failed. Check the hosting app before retrying.",
    { cause: error },
  );
}
