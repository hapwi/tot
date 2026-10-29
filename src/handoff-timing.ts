import type { Store } from "./store.ts";

export interface HandoffTiming {
  phase: string;
  at: string;
  threadId?: string;
  runId?: string;
  sourceCompletedAt?: string;
  durationMs?: number;
  status?: "ok" | "error";
}

/** Opt-in, bounded diagnostics. Never retain RPC payloads, reports or credentials. */
export function traceHandoff(store: Pick<Store, "get" | "set">, timing: HandoffTiming) {
  if (process.env.TOT_HANDOFF_TRACE !== "1") return;
  const saved = store.get<HandoffTiming[]>("handoff-timing", []);
  store.set("handoff-timing", [...saved.slice(-127), timing]);
}

export async function timeHandoffRpc<T>(
  store: Pick<Store, "get" | "set">,
  phase: string,
  identity: { threadId?: string; runId?: string },
  call: () => Promise<T>,
): Promise<T> {
  if (process.env.TOT_HANDOFF_TRACE !== "1") return call();
  const at = new Date().toISOString(),
    started = performance.now();
  let status: "ok" | "error" = "error";
  try {
    const value = await call();
    status = "ok";
    return value;
  } finally {
    traceHandoff(store, {
      phase,
      at,
      ...identity,
      durationMs: performance.now() - started,
      status,
    });
  }
}
