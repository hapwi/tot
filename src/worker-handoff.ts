import { createHash } from "node:crypto";
import type { Store, ReadStore } from "./store.ts";

export interface WorkerHandoff {
  decisions?: string[];
  risks?: string[];
  summary: string;
  changedFiles: string[];
  checks: {
    command: string;
    result: "passed" | "failed" | "not-run";
    note?: string;
    evidenceItemId?: string;
  }[];
  unfinished: string[];
  proof: string[];
}
export interface HandoffReceipt {
  receiptId: string;
  workId: string;
  environmentId: string;
  threadId: string;
  runId: string;
  digest: string;
  handoff: WorkerHandoff;
  savedAt: string;
}
export type HandoffState = "handoff-ready" | "confirmed-by-native-terminal" | "delivered";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const line = (value: unknown, max: number, what: string) => {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\r\n]/.test(value))
    throw new Error(`${what} must be one non-empty line of at most ${max} characters.`);
  return value.trim();
};
const list = (value: unknown, max: number, each: number, what: string) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max)
    throw new Error(`${what} may list at most ${max} items.`);
  return value.map((item) => line(item, each, what));
};

/** The public handoff a worker chooses to share. Plain bounded text; it carries no authority. */
export function checkedHandoff(
  store: Store,
  workId: string,
  input: Record<string, unknown>,
): WorkerHandoff {
  const summary = input.summary;
  if (typeof summary !== "string" || !summary.trim() || summary.length > 2000)
    throw new Error("Give a summary of at most 2000 characters.");
  const checks = input.checks;
  if (checks !== undefined && (!Array.isArray(checks) || checks.length > 20))
    throw new Error("Checks may list at most 20 items.");
  const proof = list(input.proof, 8, 80, "Proof references");
  for (const id of proof) {
    const saved = store.get<{ taskId?: string }>(`proof-attachment:${id}`);
    if (!saved || saved.taskId !== workId)
      throw new Error("Proof references must be proof you already showed for this task.");
  }
  return {
    ...(input.decisions === undefined
      ? {}
      : { decisions: list(input.decisions, 8, 300, "Decisions") }),
    ...(input.risks === undefined ? {} : { risks: list(input.risks, 8, 300, "Open risks") }),
    summary: summary.trim(),
    changedFiles: list(input.changedFiles, 50, 300, "Changed files"),
    checks: (checks ?? []).map((entry) => {
      const check = entry as Record<string, unknown>;
      if (!["passed", "failed", "not-run"].includes(String(check.result)))
        throw new Error("Each check result is passed, failed or not-run.");
      return {
        command: line(check.command, 300, "Check command"),
        ...(check.evidenceItemId === undefined
          ? {}
          : { evidenceItemId: line(check.evidenceItemId, 1000, "Check evidence item") }),
        result: check.result as "passed" | "failed" | "not-run",
        ...(check.note === undefined ? {} : { note: line(check.note, 300, "Check note") }),
      };
    }),
    unfinished: list(input.unfinished, 20, 300, "Unfinished work"),
    proof,
  };
}

const runKey = (ref: { workId: string; environmentId: string; threadId: string; runId: string }) =>
  `worker-handoff-run:${hash([ref.workId, ref.environmentId, ref.threadId, ref.runId]).slice(0, 40)}` as const;

/**
 * Saves a worker's handoff once per exact content and returns the same receipt on any repeat. A
 * handoff before the run ends means "handoff ready", nothing more: native terminal status confirms
 * completion, and nothing here completes a task or grants any authority.
 */
export function saveHandoff(
  store: Store,
  ref: { workId: string; environmentId: string; threadId: string; runId: string },
  handoff: WorkerHandoff,
): HandoffReceipt & { state: HandoffState } {
  const digest = hash(handoff);
  const receiptId = hash([ref, digest]).slice(0, 32);
  const key = `worker-handoff:${receiptId}` as const;
  const saved = store.get<HandoffReceipt>(key);
  const receipt: HandoffReceipt = saved ?? {
    receiptId,
    ...ref,
    digest,
    handoff,
    savedAt: new Date().toISOString(),
  };
  store.transaction(() => {
    if (!saved) store.set(key, receipt);
    store.set(runKey(ref), receiptId);
  });
  return { ...receipt, state: handoffState(store, receipt) };
}
/** The latest handoff saved for this exact run, if any. */
export function handoffForRun(
  store: ReadStore,
  ref: { workId: string; environmentId: string; threadId: string; runId: string },
): HandoffReceipt | null {
  const id = store.get<string>(runKey(ref));
  return id ? (store.get<HandoffReceipt>(`worker-handoff:${id}`) ?? null) : null;
}
export function handoffState(store: Store, receipt: HandoffReceipt): HandoffState {
  const report = store.db
    .prepare(
      "SELECT json_extract(value,'$.fact.phase') AS fact, json_extract(value,'$.phase') AS phase FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.event.threadId')=? AND json_extract(value,'$.event.runId')=? AND json_extract(value,'$.event.environmentId')=? AND json_extract(value,'$.event.update.kind') IN ('completed','failed') LIMIT 1",
    )
    .get(receipt.threadId, receipt.runId, receipt.environmentId);
  if (!report) return "handoff-ready";
  return report.fact === "visible" || report.phase === "delivered"
    ? "delivered"
    : "confirmed-by-native-terminal";
}

export interface CheckVerification {
  handoffId: string;
  phase: "verified" | "unverified" | "unavailable";
  runStatus: string | null;
  workerStatus?: string;
  sourceIdentity?: string;
  verifiedAt: string;
  checks: {
    commandHash: string;
    result: "passed" | "failed" | "not-run" | "unverified";
    itemId?: string;
    exitCode?: number | null;
  }[];
}
export const checkVerificationKey = (handoffId: string) =>
  `check-verification:${handoffId}` as const;
export const handoffVerification = (store: ReadStore, handoffId: string) =>
  store.get<CheckVerification>(checkVerificationKey(handoffId));
