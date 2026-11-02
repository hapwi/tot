import { createHash } from "node:crypto";
import type { Store } from "./store.ts";
import { isRecord } from "./shared/json.ts";
import { taskEvidenceSubjects } from "./task-evidence.ts";
import {
  handoffForRun,
  handoffVerification,
  checkVerificationKey,
  type HandoffReceipt,
  type CheckVerification,
} from "./worker-handoff.ts";
import { recordProviderTurnUsage } from "./run-usage.ts";

export interface CheckProjection {
  thread: { id: string; projectId: string };
  runs: { id: string; status: string }[];
  turnItems: unknown[];
  attempts?: { id: string; runId: string }[];
  providerTurns?: { runAttemptId: string | null; [key: string]: unknown }[];
}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// Codex records a launcher around the executed input. Recognize only a complete,
// quoted shell argument; substring matches could mistake quoted prose for a check.
function sameCommand(recorded: string, command: string) {
  if (recorded.trim() === command.trim()) return true;
  const shell = /^(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh) -(?:l?c) (.+)$/s.exec(recorded.trim());
  if (!shell) return false;
  const single = "'" + command.replaceAll("'", "'\\''") + "'";
  const double = '"' + command.replace(/[\\"$`]/g, value => "\\" + value) + '"';
  return shell[1] === single || shell[1] === double;
}

/** Trusted public T3 projection only. No command is executed and no output enters the receipt. */
export function recordCheckedHandoff(
  store: Store,
  receipt: HandoffReceipt,
  projectId: string,
  projection: CheckProjection,
  sourceIdentity?: string,
  workerStatus?: string,
): CheckVerification {
  const run = projection.runs.find((run) => run.id === receipt.runId);
  const bound =
    projection.thread.id === receipt.threadId && projection.thread.projectId === projectId && !!run;
  const checks = receipt.handoff.checks.map((check): CheckVerification["checks"][number] => {
    const commandHash = hash(check.command);
    if (check.result === "not-run") return { commandHash, result: "not-run" };
    const candidates = bound
      ? projection.turnItems
          .filter(isRecord)
          .filter(
            (item) =>
              item.type === "command_execution" &&
              item.runId === receipt.runId &&
              item.threadId === receipt.threadId &&
              typeof item.input === "string" &&
              sameCommand(item.input, check.command),
          )
          .sort((a, b) => Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0))
      : [];
    const item = candidates.at(-1);
    const itemId = item && typeof item.id === "string" ? item.id : undefined;
    if (!item || (check.evidenceItemId && check.evidenceItemId !== itemId))
      return { commandHash, result: "unverified" };
    return {
      commandHash,
      itemId,
      exitCode: typeof item.exitCode === "number" ? item.exitCode : null,
      result:
        item.status === "completed" && item.exitCode === 0 && item.outputIndicatesFailure !== true
          ? "passed"
          : item.status === "failed" ||
              (typeof item.exitCode === "number" && item.exitCode !== 0) ||
              item.outputIndicatesFailure === true
            ? "failed"
            : "unverified",
    };
  });
  const verification: CheckVerification = {
    handoffId: receipt.receiptId,
    runStatus: bound ? run!.status : null,
    phase:
      checks.some((check) => check.result === "passed") &&
      checks.every((check) => ["passed", "not-run"].includes(check.result))
        ? "verified"
        : "unverified",
    checks,
    verifiedAt: new Date().toISOString(),
    ...(sourceIdentity ? { sourceIdentity } : {}),
    ...(workerStatus ? { workerStatus } : {}),
  };
  store.set(checkVerificationKey(receipt.receiptId), verification);
  if (bound) {
    const attempts = new Map(
      (projection.attempts ?? []).map((attempt) => [attempt.id, attempt.runId]),
    );
    for (const turn of projection.providerTurns ?? [])
      if (turn.runAttemptId && attempts.get(turn.runAttemptId) === receipt.runId)
        recordProviderTurnUsage(
          store,
          {
            environmentId: receipt.environmentId,
            threadId: receipt.threadId,
            runId: receipt.runId,
          },
          turn,
        );
  }
  return verification;
}

export class TaskCheckVerifier {
  private inflight = new Map<string, Promise<CheckVerification>>();
  private store: Store;
  private read: (threadId: string, environmentId: string) => Promise<CheckProjection>;
  constructor(
    store: Store,
    read: (threadId: string, environmentId: string) => Promise<CheckProjection>,
  ) {
    this.store = store;
    this.read = read;
  }

  private sourceIdentity(environmentId: string) {
    const slot = (this.store.get("environment-registry")?.remotes ?? []).find(
      (entry) =>
        this.store.get(`connection:${entry.slot}` as `connection:env-${string}`)?.environmentId ===
        environmentId,
    )?.slot;
    const connection = this.store.get("connection");
    const runtime = this.store.get("chat-t3-runtime");
    const owned = connection?.owner === "tot" && connection.environmentId === environmentId;
    const auth = owned ? this.store.get("chat-t3-auth")
      : this.store.get(slot ? `worker-stream-auth:${slot}` : "worker-stream-auth");
    return hash(JSON.stringify(["command-evidence-v3", environmentId, auth,
      ...(owned ? [connection, runtime] : [])]));
  }
  async verifyHandoff(receipt: HandoffReceipt, projectId: string, workerStatus: string) {
    const identity = this.sourceIdentity(receipt.environmentId);
    const saved = handoffVerification(this.store, receipt.receiptId);
    if (
      saved?.sourceIdentity === identity &&
      (saved.runStatus === "completed" || saved.workerStatus === workerStatus) &&
      (saved.phase === "verified" || Date.now() - Date.parse(saved.verifiedAt) < 60000)
    )
      return saved;
    const pending = this.inflight.get(receipt.receiptId);
    if (pending) return pending;
    const verify = (async () => {
      let result: CheckVerification;
      try {
        const projection = await this.read(receipt.threadId, receipt.environmentId);
        if (this.sourceIdentity(receipt.environmentId) !== identity)
          throw new Error("Verification authority changed");
        result = recordCheckedHandoff(
          this.store,
          receipt,
          projectId,
          projection,
          identity,
          workerStatus,
        );
      } catch {
        result = {
          handoffId: receipt.receiptId,
          phase: "unavailable",
          runStatus: null,
          workerStatus,
          checks: [],
          verifiedAt: new Date().toISOString(),
          sourceIdentity: identity,
        };
        this.store.set(checkVerificationKey(receipt.receiptId), result);
      }
      return result;
    })().finally(() => this.inflight.delete(receipt.receiptId));
    this.inflight.set(receipt.receiptId, verify);
    return verify;
  }
  async verifyTask(workId: string, runs?: { threadId: string; runId: string }[]) {
    const { root, workers } = taskEvidenceSubjects(this.store, workId, runs);
    // Each handoff has its own receipt and in-flight entry, so their reads run together.
    await Promise.all(
      [...workers.values()].map(({ workId: rowId, worker }) => {
        if (!worker.environmentId || !worker.runId || !worker.projectId) return null;
        const ref = {
          environmentId: worker.environmentId,
          threadId: worker.threadId,
          runId: worker.runId,
        };
        const handoff =
          handoffForRun(this.store, { ...ref, workId: root }) ??
          handoffForRun(this.store, { ...ref, workId: rowId });
        if (!handoff || !handoff.handoff.checks.some((check) => check.result !== "not-run"))
          return null;
        return this.verifyHandoff(handoff, worker.projectId, worker.status);
      }),
    );
  }
  retryUnavailable() {
    for (const row of this.store.db
      .prepare(
        "SELECT key,value FROM settings WHERE key GLOB 'check-verification:*' AND json_extract(value,'$.phase')!='verified' LIMIT 128",
      )
      .all()) {
      const saved = JSON.parse(String(row.value));
      this.store.set(String(row.key), { ...saved, sourceIdentity: undefined });
    }
  }
}
