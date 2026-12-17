import { hostInstallStages, type HostInstallStage } from "../../../src/shared/host-update.ts";
import type { HostUpdateView } from "./host-update-client.ts";
import type { UpdateState } from "./updates.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/** Child-process stderr is otherwise lost when the app closes or retries. */
export async function saveInstallerDiagnostic(directory: string, error: unknown) {
  const fields = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const folder = join(directory, "installer-diagnostics");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, `${Date.now()}-${randomUUID()}.json`);
  await writeFile(
    file,
    JSON.stringify(
      {
        observedAt: new Date().toISOString(),
        nodeVersion: process.version,
        ...Object.fromEntries(
          ["message", "code", "signal", "killed", "stdout", "stderr"].map((key) => [
            key,
            fields[key],
          ]),
        ),
      },
      null,
      2,
    ) + "\n",
    { mode: 0o600, flag: "wx" },
  );
  return file;
}

const hidePaths = (value: string) =>
  value.replace(/(?:file:\/\/)?(?:\/[^\s:/]+)+\/?(?::\d+)*/g, "…");

/** Report post-relaunch backend failures too, not just failures in the original download call. */
export function hostUpdateFeedback(request: HostUpdateView["request"], state: UpdateState) {
  if (!request || ["completed", "error"].includes(request.phase)) return {};
  if (request.version === state.version && state.phase === "error")
    return {
      requestId: request.id,
      phase: "error",
      error: state.error ?? "The Tot app update failed.",
    };
  const local = state.hostUpdate;
  if (request.phase === "installing" && local?.version === request.version) {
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
        ...(typeof state.progress === "number" ? { progress: state.progress } : {}),
      };
  }
  return {};
}

/** execFile's first line is the command, not the installer failure users need. */
export function hostInstallerError(error: unknown): Error {
  const fields = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const stderr = "stderr" in fields ? String(fields.stderr) : "";
  const thrown = [...stderr.matchAll(/^(?:\w*Error|DOMException)(?: \[[^\]\r\n]+\])?: (.+)$/gm)].at(
    -1,
  )?.[1];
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
    .filter(
      (line) => line && !/^at\s/.test(line) && !/^\^+$/.test(line) && !/^Node\.js v\d/.test(line),
    )
    .at(-1)
    ?.trim();
  const reason =
    thrown ??
    stopped ??
    (lastLine && /[a-z]{3}/i.test(lastLine)
      ? `The backend installer failed: ${lastLine}`
      : undefined);
  return new Error(
    reason
      ? hidePaths(reason).slice(0, 300)
      : "The backend installer failed. Check the hosting app before retrying.",
    { cause: error },
  );
}

/** Only known installer stage records become user-facing progress. */
export function installerProgress(emit: (reason: string) => void) {
  let pending = "";
  return (chunk: string) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop()!.slice(-256);
    for (const line of lines) {
      if (!line.startsWith("tot-host-stage:")) continue;
      const stage = line.slice("tot-host-stage:".length);
      if (Object.hasOwn(hostInstallStages, stage))
        emit(hostInstallStages[stage as HostInstallStage]);
    }
  };
}
