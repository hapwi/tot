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
  const fields = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const stderr = "stderr" in fields ? String(fields.stderr) : "";
  const thrown = [...stderr.matchAll(/^\w*Error: (.+)$/gm)].at(-1)?.[1];
  // Without a thrown error, name what stopped it, then its last output line, with paths removed.
  const stopped =
    fields.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
      ? "The backend installer produced more output than expected and was stopped."
      : fields.killed === true || typeof fields.signal === "string"
        ? "The backend installer did not finish within 10 minutes and was stopped."
        : undefined;
  const lastLine = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^at\s/.test(line) && !/^\^+$/.test(line))
    .at(-1)
    ?.replace(/(?:file:\/\/)?(?:\/[^\s:/]+)+\/?(?::\d+)*/g, "…")
    .trim();
  const reason =
    thrown ??
    stopped ??
    (lastLine && /[a-z]{3}/i.test(lastLine) ? `The backend installer failed: ${lastLine}` : undefined);
  return new Error(
    reason?.slice(0, 300) ?? "The backend installer failed. Check the hosting app before retrying.",
    { cause: error },
  );
}
