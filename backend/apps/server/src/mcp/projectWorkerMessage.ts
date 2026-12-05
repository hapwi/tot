import type { OrchestratorMcpThreadSendInput } from "@t3tools/contracts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";

export function projectWorkerMessage(input: Pick<OrchestratorMcpThreadSendInput, "message" | "projectUpdate" | "projectDiagnostic">) {
  const diagnostic = input.projectDiagnostic;
  if (!diagnostic) return { update: input.projectUpdate ?? "report", text: input.message };
  const redact = (message: string) => makeProviderFailure({ message }).message;
  const fields = [
    ["Request", diagnostic.request],
    ["Attempted action", diagnostic.action],
    ["Observed result", diagnostic.observation],
    ["Evidence", diagnostic.evidence],
    ["Recovery tried", diagnostic.recovery],
    ["Next step", diagnostic.nextStep],
  ] as const;
  return {
    update: diagnostic.state === "recovered" ? input.projectUpdate ?? "note" : "report",
    text: [redact(input.message), `Worker diagnostic (${diagnostic.state})`, ...fields.map(([label, value]) =>
      `${label}: ${redact(value)}`)].join("\n"),
  } as const;
}
