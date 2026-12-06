export const harnessPerformanceEnabled = () => process.env.TOT_HARNESS_PERFORMANCE === "1";
type Phase =
  | "intake_to_dispatch"
  | "dispatch_acceptance"
  | "source_projection"
  | "request_reconciliation"
  | "catalog_fetch"
  | "first_provider_event"
  | "first_tool"
  | "first_reply"
  | "final_reply"
  | "request_closeout";

/** Opt-in stages only: never log prompts, results, identities, arguments or credentials. */
export function harnessLatency(phase: Phase, durationMs: number, outcome = "success") {
  if (!harnessPerformanceEnabled() || !Number.isFinite(durationMs) || durationMs < 0) return;
  console.info(
    JSON.stringify({
      metric: "tot.harness",
      phase,
      outcome,
      durationMs: Math.round(durationMs * 100) / 100,
    }),
  );
}

export async function harnessTiming<T>(phase: Phase, run: () => Promise<T>): Promise<T> {
  if (!harnessPerformanceEnabled()) return run();
  const start = performance.now();
  let outcome = "error";
  try {
    const result = await run();
    outcome =
      result && typeof result === "object" && "isError" in result && result.isError
        ? "error"
        : "success";
    return result;
  } finally {
    harnessLatency(phase, performance.now() - start, outcome);
  }
}
