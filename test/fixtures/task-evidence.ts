import type { Store } from "../../src/store.ts";
import type { WorkerRecord } from "../../src/shared/settings.ts";
import type { TaskContract } from "../../src/task-contract.ts";
import { saveHandoff, type WorkerHandoff } from "../../src/worker-handoff.ts";
import { recordCheckedHandoff } from "../../src/task-checks.ts";

export function seedTaskEvidence(
  store: Store,
  workId: string,
  worker: WorkerRecord,
  checks: WorkerHandoff["checks"] | null = [{ command: "focused check", result: "passed" }],
  requiredEvidence: TaskContract["requiredEvidence"] = { checks: "required" },
) {
  const key = `project-route:${workId}:${worker.runId}` as const;
  const contract: TaskContract = {
    version: 1,
    workId,
    projectId: worker.projectId!,
    workspaceRoot: "/project",
    goal: "Complete the accepted scope",
    scope: ["*"],
    constraints: ["Preserve authority"],
    doneWhen: ["Return the checked result"],
    requiredEvidence,
  };
  store.set(key, {
    phase: "accepted",
    contract,
    projectId: worker.projectId!,
    environmentId: worker.environmentId,
    intent: "new",
    assignmentWorkId: workId,
    fingerprint: "fixture",
    createdAt: "2026-10-25",
    accepted: { threadId: worker.threadId, runId: worker.runId, status: "completed" },
  });
  store.set(
    `workers:${workId}`,
    store
      .get(`workers:${workId}`, [])
      .map((saved) =>
        saved.threadId === worker.threadId && saved.runId === worker.runId
          ? { ...saved, routingReceipt: key }
          : saved,
      ),
  );
  if (checks) {
    const handoff = saveHandoff(
      store,
      {
        workId,
        environmentId: worker.environmentId!,
        threadId: worker.threadId,
        runId: worker.runId!,
      },
      {
        summary: "The scoped result",
        changedFiles: ["src/example.ts"],
        checks,
        unfinished: [],
        proof: [],
      },
    );
    recordCheckedHandoff(store, handoff, worker.projectId!, {
      thread: { id: worker.threadId, projectId: worker.projectId! },
      runs: [{ id: worker.runId!, status: "completed" }],
      turnItems: checks
        .filter((check) => check.result !== "not-run")
        .map((check, ordinal) => ({
          id: check.evidenceItemId ?? `check-${ordinal}`,
          type: "command_execution",
          threadId: worker.threadId,
          runId: worker.runId,
          input: check.command,
          ordinal,
          status: "completed",
          exitCode: check.result === "passed" ? 0 : 1,
        })),
    });
  }
  return { key, contract };
}
