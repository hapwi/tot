import { createHash } from "node:crypto";
import type { Store, ReadStore } from "./store.ts";
import { journalEntry } from "./personal-memory.ts";

export const HANDOFF_FIELDS =
  'Handoff fields: summary is non-empty text; changedFiles, unfinished, decisions and risks are lists of strings. checks is a list of objects with command (the exact executed command, one line, at most 300 characters), result and optional note and evidenceItemId. result must be "passed", "failed" or "not-run"; put explanations in note, not result. evidenceItemId is the exact native command item.id (at most 1000 characters), never a tool-call ID or output chunk ID; omit it when unavailable and state the missing evidence. Tot independently verifies check exits. proof is a list of at most 8 exact posted IDs returned by tot_proof for this task, never paths, URLs, commit hashes, command IDs or handoff receipts. Use proof: [] when none were posted or tot_proof is unavailable; describe other evidence in summary or checks. Never invent proof or mark an unrun check passed. Limits: 20 checks, 50 changedFiles, 20 unfinished items, 8 decisions and 8 risks; keep notes and list entries within 300 characters and summary within 2000 characters.';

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
  /** Live PR heads observed when this exact result was saved; absent on older receipts. */
  reviewHeads?: Record<string, string>;
}
export type HandoffState = "handoff-ready" | "confirmed-by-native-terminal" | "delivered";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Identifiers that verification matches exactly: never shortened, so they stay strict. */
const line = (value: unknown, max: number, what: string) => {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\r\n]/.test(value))
    throw new Error(`${what} must be one non-empty line of at most ${max} characters.`);
  return value.trim();
};
// Free text is shortened, not refused: a rejected handoff keeps the worker running and Tot waiting.
const clip = (value: string, max: number) => {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};
const prose = (value: unknown, max: number, what: string) => {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} must be text.`);
  return clip(value, max);
};
const list = (value: unknown, max: number, each: number, what: string) => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${what} must be a list.`);
  return value.slice(0, max).map((item) => prose(item, each, what));
};

/** The public handoff a worker chooses to share. Plain bounded text; it carries no authority. */
export function checkedHandoff(
  store: Store,
  workId: string,
  input: Record<string, unknown>,
): WorkerHandoff {
  const summary = input.summary;
  if (typeof summary !== "string" || !summary.trim()) throw new Error("Give a summary.");
  const checks = input.checks;
  if (checks !== undefined && !Array.isArray(checks)) throw new Error("Checks must be a list.");
  if (input.proof !== undefined && (!Array.isArray(input.proof) || input.proof.length > 8))
    throw new Error("Proof references may list at most 8 items.");
  const proof = ((input.proof ?? []) as unknown[]).map((id) => line(id, 80, "Proof references"));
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
    summary:
      summary.trim().length > 2000 ? `${summary.trim().slice(0, 1999).trimEnd()}…` : summary.trim(),
    changedFiles: list(input.changedFiles, 50, 300, "Changed files"),
    checks: (checks ?? []).slice(0, 20).map((entry) => {
      const check = entry as Record<string, unknown>;
      if (!["passed", "failed", "not-run"].includes(String(check.result)))
        throw new Error("Each check result is passed, failed or not-run.");
      return {
        command: line(check.command, 300, "Check command"),
        ...(check.evidenceItemId === undefined
          ? {}
          : { evidenceItemId: line(check.evidenceItemId, 1000, "Check evidence item") }),
        result: check.result as "passed" | "failed" | "not-run",
        ...(check.note === undefined ? {} : { note: prose(check.note, 300, "Check note") }),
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
    reviewHeads: Object.fromEntries(
      store
        .get("pull-request-cards", [])
        .filter(
          (card) =>
            card.source === "github_live" &&
            card.headCommit &&
            ((card.linkedThreadId === ref.threadId &&
              card.linkedEnvironmentId === ref.environmentId) ||
              card.associations?.some(
                (link) =>
                  link.threadId === ref.threadId && link.environmentId === ref.environmentId,
              )),
        )
        .map((card) => [card.id, card.headCommit!]),
    ),
    savedAt: new Date().toISOString(),
  };
  store.transaction(() => {
    if (!saved) store.set(key, receipt);
    store.set(runKey(ref), receiptId);
  });
  if (!saved) learnFromHandoff(store, ref, handoff, receiptId);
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

/**
 * A finished worker result becomes project history Tot and later workers can draw on. It is
 * labelled as the worker's report: its decisions are observations, not the user's decisions.
 */
function learnFromHandoff(
  store: Store,
  ref: { workId: string; threadId: string; runId: string },
  handoff: WorkerHandoff,
  receiptId: string,
) {
  const projectId = store.all("work", "id=?", ref.workId)[0]?.project_id;
  if (!projectId || projectId === "__workspace__") return;
  const source = { kind: "coordinator", reference: `worker-handoff:${receiptId}` };
  const clip = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);
  const entries: [string, string][] = [
    ["result", clip(handoff.summary, 600)],
    ...(handoff.decisions ?? []).slice(0, 4).map((text): [string, string] => ["observation", `Worker decided: ${clip(text, 300)}`]),
    ...handoff.unfinished.slice(0, 3).map((text): [string, string] => ["unfinished", clip(text, 300)]),
  ];
  try {
    entries.forEach(([kind, text], index) => {
      if (text) journalEntry(store, { id: `${receiptId}:${index}`, projectId, kind, text, source });
    });
  } catch {
    // Memory is best effort: a project that left Tot's inventory keeps its handoff regardless.
  }
}
