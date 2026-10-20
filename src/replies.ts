import type { T3 } from "./t3.ts";
import { sourceClient, workerEnvironment, isTotSource } from "./connections.ts";
import type { Store } from "./store.ts";
import { isRecord } from "./shared/json.ts";
export function normalizeReplyTarget(input: unknown) {
  if (input == null) return null;
  const target = typeof input === "string" ? { kind: "message", messageId: input } : input;
  const validId = (value: unknown): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= 300;
  if (
    !isRecord(target) ||
    !["message", "group"].includes(String(target.kind)) ||
    !validId(target.messageId)
  )
    throw new Error("Choose an existing Tot response to reply to.");
  if (target.kind === "group") {
    if (!validId(target.workId)) throw new Error("Choose an existing Tot response to reply to.");
    return { kind: "group" as const, messageId: target.messageId, workId: target.workId };
  }
  return { kind: "message" as const, messageId: target.messageId };
}

export function replyReference(
  store: Store,
  t3: T3,
  discovery: { projects: { id: string }[] } | null,
  input: unknown,
) {
  const target = normalizeReplyTarget(input);
  if (!target) return null;
  const message = store.all("messages", "id=?", target.messageId)[0];
  if (!message || message.role !== "assistant")
    throw new Error("That Tot response is no longer available. Your draft is kept.");
  const work = message.work_id ? store.all("work", "id=?", message.work_id)[0] : null;
  if (target.kind === "group" && (!work || work.id !== target.workId))
    throw new Error("That response does not belong to the chosen request. Your draft is kept.");
  const coordinator = work && store.all("coordinators", "id=?", work.coordinator_id)[0];
  const projects = new Set((discovery?.projects ?? []).map((project) => project.id));
  const providerSource = work && store.get(`work-source:${work.id}`);
  const environmentId = isTotSource(providerSource)
    ? null
    : work
      ? sourceClient(store, t3, work).connection()?.environmentId
      : t3.connection()?.environmentId;
  if (
    work &&
    !isTotSource(providerSource) &&
    workerEnvironment(store, work.id) !== t3.connection()?.environmentId
  )
    throw new Error("This historical reply has no authorized project environment.");
  const members =
    target.kind === "group" && work
      ? store.all("messages", "work_id=? AND role='assistant' ORDER BY created_at, rowid", work.id)
      : [message];
  let workspaceScope = isTotSource(providerSource);
  if (coordinator?.selection && !workspaceScope) {
    try {
      workspaceScope = JSON.parse(coordinator.selection).scope === "workspace";
    } catch {
      workspaceScope = false;
    }
  }
  for (const member of members) {
    const environment = store.get(`message-environment:${member.id}`);
    const workspace =
      member.project_id === "__workspace__" &&
      work?.project_id === "__workspace__" &&
      workspaceScope;
    const authorizedScope = workspace ? projects.size > 0 : projects.has(member.project_id);
    if (isTotSource(providerSource)) {
      const source = store.get(`message-source:${member.id}`);
      if (
        source?.backend !== providerSource.backend ||
        source.sessionId !== providerSource.sessionId
      )
        throw new Error("This provider reply has no matching saved session source.");
      continue;
    }
    if (
      !authorizedScope ||
      (target.kind === "group" &&
        (!environmentId || !environment || member.project_id !== work?.project_id)) ||
      (environment && environment !== environmentId)
    )
      throw new Error(
        "This reply target is outside the current authorized T3 environment. Your draft is kept.",
      );
  }
  const records = members.length > 128 ? [...members.slice(0, 64), ...members.slice(-64)] : members;
  const textLimit =
    target.kind === "group" ? Math.min(1600, Math.floor(24000 / records.length)) : 1600;
  const updates = records.map((member) => {
    const linkedIds = new Set(store.get(`message-artifacts:${member.id}`, []));
    const visuals = store
      .get(`artifacts:${member.work_id}`, [])
      .filter((artifact) => linkedIds.has(artifact.id))
      .slice(0, 16)
      .map(({ attachmentId, title, itemId, runId }) => ({
        attachmentId,
        title: title?.slice(0, 300),
        itemId,
        runId,
      }));
    const source = store.get(`message-source:${member.id}`);
    return {
      messageId: member.id,
      excerpt:
        member.text.slice(0, textLimit) ||
        visuals
          .map((visual) => visual.title)
          .join(", ")
          .slice(0, textLimit),
      truncated: member.text.length > textLimit,
      source: source ? { itemId: source.itemId, runId: source.runId } : undefined,
      visuals,
      photos: store.get(`message-photos:${member.id}`, []).slice(0, 16),
    };
  });
  const scope = { workId: message.work_id, projectId: message.project_id, environmentId };
  const provenance = {
    originalRequest: work?.request.slice(0, 1200),
    workers: work
      ? store
          .get(`workers:${work.id}`, [])
          .slice(0, 64)
          .map((worker) => ({
            environmentId: worker.environmentId,
            threadId: worker.threadId,
            runId: worker.runId,
            projectId: worker.projectId,
            status: worker.status,
          }))
      : [],
  };
  return target.kind === "message"
    ? { ...target, ...scope, ...updates[0], ...provenance }
    : {
        ...target,
        ...scope,
        updates,
        totalUpdates: members.length,
        omittedUpdates: members.length - records.length,
        ...provenance,
      };
}
