import { createHash } from "node:crypto";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { TotHostLinks } from "../host-links.ts";
import type { ChatProjection } from "./contracts.ts";
import type { HostAssignmentIntent, HostAssignmentReservation } from "../shared/host-links.ts";
import { preparedBriefForId, preparedBriefScope } from "./developer-brief.ts";
import { taskAcceptanceScope, taskHasLiveWorker } from "../task-acceptance.ts";
import { checkedTaskContract } from "../task-contract.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { isRecord, errorMessage } from "../shared/json.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
export interface PeerAssignmentPreparation {
  id: string;
  hostId: string;
  peerInstanceId: string;
  peerGrantHash: string;
  briefId: string;
  briefHash: string;
  intent: HostAssignmentIntent;
  state: "preparing" | "prepared";
  reservation?: HostAssignmentReservation;
  error?: string;
}

/** Canonical preflight only. Neither a prepared record nor its reservation authorizes execution. */
export class PeerAssignments {
  readonly chat: T3ChatCoordinator;
  readonly links: TotHostLinks;
  constructor(chat: T3ChatCoordinator, links: TotHostLinks) {
    if (chat.store !== links.store)
      throw new Error("Peer preparation must belong to this Tot host's store.");
    this.chat = chat;
    this.links = links;
  }
  async prepare(
    binding: CoordinatorBinding,
    input: { hostId: string; briefId: string },
    projection?: ChatProjection,
  ) {
    const { chat, links } = this,
      { store } = chat;
    const brief = preparedBriefForId(store, input.briefId);
    const sourceWorkId = binding.sourceWorkId ?? binding.workId;
    if (store.get(`report-only:${sourceWorkId}`))
      throw new Error("A report-only notification cannot prepare a peer assignment.");
    const authority = chat.source({ ...binding, workId: brief.assignmentWorkId });
    let current =
      projection ??
      (await chat.rpc.request("orchestration.getThreadProjection", {
        threadId: chat.requireSession().threadId,
      }));
    await authority.verify(current);
    const source = store.get(`work-source:${sourceWorkId}`);
    if (
      source?.backend !== "tot-t3" ||
      !source.environmentId ||
      !source.sessionId ||
      !source.epoch ||
      !source.threadId ||
      chat.rpc.runtime().environmentId !== source.environmentId ||
      brief.runId !== binding.coordinatorRunId
    )
      throw new Error("Prepare the peer assignment from its exact accepted source run.");
    const session = chat.requireSession(source.sessionId);
    const hostId = store.get<string>("pairing:instanceId");
    const taskId = store.get(`work-goal:${brief.assignmentWorkId}`) ?? brief.assignmentWorkId;
    const goal = store.get(`goal:${taskId}`);
    if (
      !hostId ||
      !goal ||
      goal.workId !== taskId ||
      !Array.isArray(goal.revisions) ||
      !brief.contract
    )
      throw new Error(
        "A peer assignment needs an accepted canonical task and its prepared contract.",
      );
    const contract = checkedTaskContract(brief.contract, {
      workId: brief.assignmentWorkId,
      projectId: goal.projectId,
      workspaceRoot: brief.contract.workspaceRoot,
    });
    const scopeBasis = taskAcceptanceScope(store, taskId);
    const briefScope = preparedBriefScope(store, brief.assignmentWorkId, brief.feedbackIds);
    if (brief.scopeBasis !== briefScope)
      throw new Error(
        "The accepted task scope changed or this brief has no scope stamp. Prepare a fresh brief first.",
      );
    const peer = links.require(input.hostId),
      peerGrantHash = hash(peer);
    if (brief.environmentId !== peer.environmentId)
      throw new Error(
        "Prepare the brief for this exact peer environment; no other host was selected.",
      );
    const briefHash = hash(brief),
      sourceHash = hash(source),
      selectedMode = session.selection.runtimeMode;
    const actualMode = current.thread.runtimeMode;
    let scopeRevision = store.taskReadRevision,
      checkedScope = scopeBasis,
      checkedBriefScope = briefScope;
    let liveOwner = taskHasLiveWorker(store, taskId);
    const refreshScope = () => {
      if (scopeRevision === store.taskReadRevision) return;
      checkedScope = taskAcceptanceScope(store, taskId);
      checkedBriefScope = preparedBriefScope(store, brief.assignmentWorkId, brief.feedbackIds);
      liveOwner = taskHasLiveWorker(store, taskId);
      scopeRevision = store.taskReadRevision;
    };
    const check = () => {
      authority.assertCurrent();
      const currentSession = chat.session(source.sessionId);
      const owner = chat.session();
      const currentGoal = store.get(`goal:${taskId}`);
      const mode = current.thread.runtimeMode;
      if (
        owner?.id !== session.id ||
        owner.epoch !== session.epoch ||
        chat.rpc.runtime().environmentId !== source.environmentId
      )
        throw new Error("This peer preparation belongs to a former coordinator owner.");
      if (chat.background) {
        const parent = store.get("chat-background-parent");
        const currentParent = chat.session(store.get("chat-current-session"));
        if (
          !parent ||
          currentParent?.id !== parent.sessionId ||
          currentParent.epoch !== parent.epoch
        )
          throw new Error("This peer preparation belongs to a former background parent.");
      }
      if (
        current.thread.interactionMode !== "default" ||
        !modes.includes(mode) ||
        mode !== actualMode ||
        !modes.includes(selectedMode ?? "") ||
        currentSession?.selection.runtimeMode !== selectedMode
      )
        throw new Error(
          "Peer assignment preparation must retain the selected access mode, outside Plan mode.",
        );
      // Repeated transport guards need fresh authority, not repeated global task-scope scans.
      refreshScope();
      if (
        hash(store.get(`work-source:${sourceWorkId}`)) !== sourceHash ||
        hash(preparedBriefForId(store, input.briefId)) !== briefHash ||
        hash(links.require(input.hostId)) !== peerGrantHash ||
        (store.get(`work-goal:${brief.assignmentWorkId}`) ?? brief.assignmentWorkId) !== taskId ||
        currentGoal?.projectId !== goal.projectId ||
        !Array.isArray(currentGoal?.revisions) ||
        currentGoal.revisions.length !== goal.revisions.length ||
        checkedScope !== scopeBasis ||
        brief.scopeBasis !== checkedBriefScope ||
        (brief.source &&
          hash(store.get(`work-source:${brief.sourceWorkId}`)) !== hash(brief.source)) ||
        brief.feedbackIds.some((id) => store.get(`stop:${id}`))
      )
        throw new Error(
          "The canonical task, prepared feedback or peer binding changed before preparation completed.",
        );
      const gate = continuationGate(store, brief.assignmentWorkId);
      if (gate) throw new Error(gate);
      if (
        ["done", "shipped", "superseded"].includes(
          store.get(`task-lifecycle:${taskId}`)?.status ?? "",
        )
      )
        throw new Error("This canonical task is already closed.");
      if (liveOwner)
        throw new Error(
          "This task already has a live owner. Continue that owner instead of preparing a duplicate launch.",
        );
    };
    check();
    const intent: HostAssignmentIntent = {
      taskId,
      taskRevision: goal.revisions.length,
      scopeBasis,
      projectId: contract.projectId,
      source: {
        hostId,
        environmentId: source.environmentId!,
        sessionId: source.sessionId!,
        epoch: source.epoch!,
        workId: sourceWorkId,
        runId: binding.coordinatorRunId,
      },
    };
    const id = hash([
      input.hostId,
      peerGrantHash,
      input.briefId,
      briefHash,
      intent,
      selectedMode,
      current.thread.runtimeMode,
    ]);
    const key = `peer-assignment:${id}`;
    const previous = store.get<PeerAssignmentPreparation>(key);
    const record: PeerAssignmentPreparation = {
      id,
      hostId: input.hostId,
      peerInstanceId: peer.instanceId,
      peerGrantHash,
      briefId: input.briefId,
      briefHash,
      intent,
      state: "preparing",
      ...(previous?.reservation ? { reservation: previous.reservation } : {}),
    };
    store.set(key, record);
    let reservation: HostAssignmentReservation | undefined;
    try {
      const projects = await links.call(
        input.hostId,
        { operation: "projects", projectId: contract.projectId },
        check,
      );
      check();
      if (
        !Array.isArray(projects.projects) ||
        projects.projects.length !== 1 ||
        !isRecord(projects.projects[0]) ||
        projects.projects[0].id !== contract.projectId ||
        projects.projects[0].workspaceRoot !== contract.workspaceRoot
      )
        throw new Error(
          "The peer's registered checkout differs from the prepared contract. Prepare against its current project metadata.",
        );
      reservation = await links.reserveAssignment(input.hostId, `task:${id}`, intent, check);
      check();
      current = await chat.rpc.request("orchestration.getThreadProjection", {
        threadId: session.threadId,
      });
      await authority.verify(current);
      check();
      const prepared: PeerAssignmentPreparation = { ...record, state: "prepared", reservation };
      store.set(key, prepared);
      return prepared;
    } catch (error) {
      store.set(key, {
        ...record,
        ...(reservation ? { reservation } : {}),
        error: errorMessage(error).slice(0, 400),
      });
      throw error;
    }
  }
}
