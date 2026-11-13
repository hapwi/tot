import { controlMembers, controlScope } from "./chat/control-scope.ts";
import { acceptedRun, type RunReference } from "./accepted-runs.ts";
import { workerEnvironment } from "./connections.ts";
import type { CoordinatorBinding } from "./provider/coordinator-base.ts";
import type { InputReceipt } from "./shared/settings.ts";
import type { ReadStore } from "./store.ts";

/** Read an accepted result without transferring execution ownership or reopening its task.
 * The caller separately validates its own live source before and after each native read.
 */
export function workerResultRead(
  store: ReadStore,
  binding: CoordinatorBinding,
  target: RunReference & { workId: string },
  input?: InputReceipt | null,
) {
  const sourceId = binding.sourceWorkId ?? binding.workId;
  const select = () => {
    const environmentId = workerEnvironment(store, target.workId);
    const ref = { ...target, environmentId: environmentId ?? undefined };
    const worker = environmentId && acceptedRun(store, target.workId, ref);
    if (!worker || (target.environmentId && target.environmentId !== environmentId)) {
      const current = store
        .get(`workers:${target.workId}`, [])
        .find(
          (record) => record.threadId === target.threadId && record.environmentId === environmentId,
        );
      throw new Error(
        current
          ? `That run is not an accepted result for this task. Its current accepted run is ${current.runId}; use it, with scope "thread" to read earlier runs.`
          : "Choose an exact accepted worker reference.",
      );
    }
    if (!store.all("work", "id=?", target.workId)[0])
      throw new Error("The accepted task is no longer available.");
    const scopedTo = (ids: string[]) =>
      ids.includes(target.workId) || Boolean(acceptedRun(store, ids, ref));
    const scope = controlScope(store, sourceId);
    const origin = store.get(`work-source:${sourceId}`);
    if (scope) {
      // A result or unfinished-request turn reads only the results of the tasks it was sent about.
      if (!scopedTo(scope.workIds))
        throw new Error("This result is outside the tasks this notification concerns.");
    } else if (sourceId !== target.workId) {
      const kind = store.get(`work-kind:${sourceId}`);
      const control = store.get(`worker-control:${sourceId}`);
      const completion = store.get(`chat-native-completion:${sourceId}`);
      if (control) {
        if (!scopedTo(controlMembers(control).map((member) => member.workId)))
          throw new Error("This worker notification can read only its accepted task results.");
      } else if (completion) {
        const ids = completion.taskIds.flatMap((taskId) => {
          const child = store.get<{
            sourceWorkId: string;
            sessionId: string;
            environmentId: string;
            threadId: string;
          }>(`chat-child-receipt:${taskId}`);
          return child &&
            origin &&
            child.sessionId === origin.sessionId &&
            child.environmentId === origin.environmentId &&
            child.threadId === origin.threadId
            ? [child.sourceWorkId]
            : [];
        });
        if (!scopedTo(ids))
          throw new Error("This child result can read only its original task results.");
      } else if (
        kind?.endsWith("control") ||
        kind === "native-child-result" ||
        !input ||
        input.workId !== sourceId ||
        input.phase !== "accepted" ||
        !["user", "request"].includes(input.kind)
      ) {
        throw new Error(
          "Worker result reads need a live user request or a scoped task notification.",
        );
      }
    }
    return worker;
  };
  const worker = select();
  return {
    worker,
    assertCurrent() {
      const current = select();
      if (
        current.environmentId !== worker.environmentId ||
        current.threadId !== worker.threadId ||
        current.runId !== worker.runId ||
        current.projectId !== worker.projectId
      )
        throw new Error("The accepted worker result identity changed during the read.");
    },
  };
}
