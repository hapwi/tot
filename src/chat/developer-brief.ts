import type { WorkRow } from "../shared/records.ts";
import type { TotToolArguments } from "../shared/tool-contracts.ts";
import type { DeveloperBrief } from "../shared/worker-mcp.ts";
import { requestWorkflow, withWorkflowContext } from "../hapstack-context.ts";
import { recordTaskTarget } from "../task-target.ts";
import { createHash } from "node:crypto";
import { assertOrderedContinuation, orderedWork } from "../ordered-work.ts";
import { focusedScope } from "../autonomous-coordination.ts";
import type { Store } from "../store.ts";

const bounded = (value: string, max: number) =>
  typeof value === "string" && value.trim() && value.length <= max;
/** Compile a developer brief from related, accepted feedback in this exact turn.
 * This records source identities; it neither dispatches nor grants authority.
 */
export function prepareDeveloperBrief(
  store: Store,
  source: WorkRow,
  input: TotToolArguments["tot_prepare_brief"],
): DeveloperBrief {
  if (
    !bounded(input.intendedBehavior, 2400) ||
    !bounded(input.context, 2400) ||
    !Array.isArray(input.acceptanceCriteria) ||
    !input.acceptanceCriteria.length ||
    input.acceptanceCriteria.length > 10 ||
    input.acceptanceCriteria.some((item) => !bounded(item, 400))
  )
    throw new Error("Provide concise intended behavior, context and 1–10 acceptance criteria.");
  if (!source.run_id) throw new Error("Prepare a brief only from the exact accepted source turn.");
  const ordered = store.get(`ordered-control:${source.id}`);
  if (ordered) assertOrderedContinuation(store, source.id);
  const feedback = ordered
    ? [source]
    : store
        .all("work", "thread_id=? AND run_id=?", source.thread_id, source.run_id)
        .filter(
          (work) =>
            store.get(`provider-input:${work.id}`)?.nativeClient && !store.get(`stop:${work.id}`),
        )
        .sort((a: { created_at: string }, b) => a.created_at.localeCompare(b.created_at));
  const ids = input.feedbackIds ?? [source.id];
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 30 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !feedback.some((work) => work.id === id))
  )
    throw new Error("Brief feedback must belong to this exact accepted Tot turn.");
  const selectedIds = new Set(ids);
  const assignmentWorkId = ids[0];
  const projectId =
    input.projectId ??
    store.get(`goal:${store.get(`work-goal:${assignmentWorkId}`) ?? assignmentWorkId}`)?.projectId;
  if (projectId && !store.get("discovery")?.projects.some((project) => project.id === projectId))
    throw new Error("Choose an authorized project for this brief.");
  for (const id of ids) {
    const goal = store.get(`goal:${store.get(`work-goal:${id}`) ?? id}`);
    if (goal && projectId && goal.projectId !== projectId && !input.coordination)
      throw new Error("This feedback already belongs to another project.");
  }
  if (input.targetVersion && !projectId)
    throw new Error("A release target needs an explicit project.");
  const coordination = input.coordination
    ? focusedScope(input.coordination, assignmentWorkId)
    : null;
  const target = projectId
    ? recordTaskTarget(
        store,
        assignmentWorkId,
        projectId,
        input.targetVersion,
        feedback.filter((work) => selectedIds.has(work.id)),
      )
    : null;
  const content = `Intended behavior\n${input.intendedBehavior.trim()}\n\nRelevant context\n${input.context.trim()}${target ? `\n\nRelease target\n${target.version}` : ""}\n\nAcceptance criteria\n${input.acceptanceCriteria.map((item: string) => `- ${item.trim()}`).join("\n")}`;
  const message = withWorkflowContext(content, requestWorkflow(store, assignmentWorkId));
  const record = {
    sourceWorkId: source.id,
    assignmentWorkId,
    projectId,
    coordination,
    targetVersion: target?.version,
    content,
    runId: source.run_id,
    feedbackIds: ordered ? [orderedWork(store).source?.workId ?? source.id] : ids,
    message,
    fingerprint: createHash("sha256").update(message).digest("hex"),
  };
  store.set(`developer-brief:${source.id}`, record);
  return record;
}
