import { InterruptedRpc } from "../t3.ts";
import { createHash } from "node:crypto";
import { actingFor } from "../acting-for.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatProjection, ChatRun } from "./contracts.ts";
import type { McpTool, McpResult } from "../shared/worker-mcp.ts";
import { isRecord } from "../shared/json.ts";
import { projectAuthorized } from "../connections.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { safeMemoryText } from "../personal-memory.ts";
import { inheritedAssignmentStopped } from "./project-bot-assignments.ts";
import { projectBotBinding } from "./project-bots.ts";
import {
  effectiveWorkflow,
  privateWorkflowGuidance,
  requestWorkflow,
} from "../hapstack-context.ts";

export const personaCollaborationTool: McpTool = {
  name: "tot_personas",
  description:
    "Find eligible personas or project bots by name and job, or consult one for bounded advice from supplied context. Use consult when the user names a peer or its expertise can resolve part of the request. Both personas and project bots can ask each other for help across projects without moving the run, sharing private history, or borrowing the specialist's checkout, apps or account. A consultation may ask one level deeper when materially useful. Results return to the immediate requester, who owns the answer. Identical requests reuse the native receipt. Use status with the returned taskId. Project bots: when the user asks a named project for facts from its repository, use tot_project_assignment send instead of consult.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { enum: ["list", "consult", "status"] },
      id: { type: "string", description: "The eligible specialist ID from list." },
      taskId: { type: "string", description: "status: the exact task ID returned by consult." },
      task: {
        type: "string",
        minLength: 1,
        maxLength: 8000,
        description:
          "One specific question or advisory task, with only the relevant context and desired result.",
      },
    },
  },
};

// A queued handoff can already name the same provider session as the executing run.
const active = new Set(["preparing", "starting", "running", "waiting"]);
const final = new Set(["completed", "failed", "cancelled", "interrupted"]);
const keyOf = (threadId: string) => `persona-consultations:${threadId}`;
const normalizedTask = (text: string) => text.trim().replace(/\s+/g, " ");

// V2 derives the child ID from the encoded native delegate_task command. Recognize our
// reserved receipt key even before the parent projection contains the new child.
export const isPersonaConsultationThread = (threadId: string) =>
  /^thread:delegated-task:command%3Amcp%3A.+%3Adelegate-task%3Apersona-consult%253A[0-9a-f]{64}$/.test(threadId);

type Receipt = {
  key: string;
  sessionId: string;
  epoch: string;
  environmentId: string;
  requesterId: string;
  peerId: string;
  threadId: string;
  runId: string;
  messageId: string;
  requesterVersion: string;
  peerVersion: string;
  providerThreadId: string;
  providerSessionId: string;
  sourceWorkId?: string;
  sourceProjectId?: string;
  worker?: { projectId: string; dispatch: string; taskId?: string; threadSlot?: true };
  chain?: string[];
  root?: { threadId: string; runId: string; messageId: string };
  task: string;
  forwarded: Record<string, unknown>;
  taskId?: string;
  childThreadId?: string;
  childRunId?: string;
  rejected?: true;
  result?: McpResult;
};

function projectedChild(projection: ChatProjection, receipt: Receipt) {
  return projection.subagents.find((child) =>
    !!child.childThreadId &&
    (!child.runId || child.runId === receipt.runId) &&
    (!child.origin || child.origin === "app_owned") &&
    (receipt.childThreadId
      ? child.childThreadId === receipt.childThreadId && (!receipt.taskId || child.id === receipt.taskId)
      : child.prompt === receipt.forwarded.task));
}

function consultationResult(receipt: Receipt, child?: ChatProjection["subagents"][number]): McpResult {
  const retained = receipt.result?.structuredContent;
  const value = {
    taskId: receipt.taskId ?? child?.id,
    childThreadId: receipt.childThreadId ?? child?.childThreadId,
    status: child?.status ?? (isRecord(retained) ? retained.status : receipt.rejected ? "failed" : "pending"),
    result: child?.result ?? (isRecord(retained) ? retained.summary ?? retained.result : null),
  };
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

/** One bounded use of a saved skill through the existing native child lifecycle. */
export class PersonaCollaboration {
  private readonly pending = new Map<string, Promise<McpResult>>();
  private readonly chat: T3ChatCoordinator;
  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
  }

  private receipts(threadId: string) {
    return this.chat.store.get<Receipt[]>(keyOf(threadId), []) ?? [];
  }
  private save(receipt: Receipt) {
    this.chat.store.set(keyOf(receipt.threadId), [
      ...this.receipts(receipt.threadId).filter((item) => item.key !== receipt.key),
      receipt,
    ]);
  }

  private recipient(id: string, environmentId: string) {
    let peer;
    try {
      peer = this.chat.actAs?.recipient(id);
    } catch {
      throw new Error("The specialist was deleted or is unavailable.");
    }
    if (!peer) throw new Error("The specialist was deleted or is unavailable.");
    if (peer.projectId && !projectAuthorized(this.chat.store, peer.projectId, environmentId))
      throw new Error("This specialist's project is no longer available.");
    return peer;
  }

  private tree(root: NonNullable<Receipt["root"]>, sessionId: string) {
    const parents = this.receipts(root.threadId).filter(
      (item) => item.sessionId === sessionId && item.messageId === root.messageId,
    );
    return parents.flatMap((item) => [item, ...(item.childThreadId
      ? this.receipts(item.childThreadId).filter((child) => child.root?.threadId === root.threadId &&
        child.root.messageId === root.messageId && child.sessionId === sessionId)
      : [])]);
  }

  /** The registered persona, provider session and active run behind a persona tool call. */
  owner(claims: Record<string, unknown>, projection: ChatProjection, inspectExistingWorkers = false, consultation?: Receipt) {
    if (consultation) this.assertChild(consultation);
    const persona = consultation
      ? this.recipient(consultation.peerId, consultation.environmentId)
      : this.chat.actAs?.threadOwner(projection.thread.id);
    const provider = projection.providerThreads.find(
      (item) =>
        item.providerInstanceId === claims.providerInstanceId &&
        item.providerSessionId === claims.runtimeProviderSessionId,
    );
    const run = projection.runs
      .filter((item) => item.providerThreadId === provider?.id && active.has(item.status))
      .toSorted((a, b) => b.ordinal - a.ordinal)[0];
    if (
      !persona ||
      !provider ||
      !run?.userMessageId ||
      (consultation && consultation.childThreadId !== projection.thread.id) ||
      projection.thread.id !== claims.threadId ||
      projection.thread.deletedAt ||
      projection.thread.archivedAt ||
      (projection.thread.activeProviderThreadId &&
        projection.thread.activeProviderThreadId !== provider.id) ||
      this.chat.store.get(`stopped-run:${run.id}`)
    )
      throw new Error("The registered persona provider session is no longer active.");
    const input = this.chat.store.get<{ sourceWorkId?: string }>(
      `persona-browser-input:${projection.thread.id}:${run.userMessageId}`,
    );
    const projectBinding = !consultation && persona.projectBot
      ? projectBotBinding(this.chat.store, this.chat.requireSession().environmentId, projection, run.id)
      : undefined;
    if (!inspectExistingWorkers && projectBinding &&
        inheritedAssignmentStopped(this.chat.store, projectBinding, persona.id))
      throw new Error("The inherited project assignment is stopped or held.");
    const sourceWorkId = consultation?.sourceWorkId ?? projectBinding?.originId ??
      actingFor(this.chat.store, {
        environmentId: this.chat.requireSession().environmentId,
        threadId: projection.thread.id,
        messageId: run.userMessageId,
      })?.originId ?? input?.sourceWorkId;
    if (!inspectExistingWorkers && sourceWorkId && this.chat.store.get(`stop:${sourceWorkId}`))
      throw new Error("The persona's original request was stopped.");
    return { persona, provider, run, sourceWorkId };
  }

  /** A worker must act for an accepted project assignment, not just descend from a Tot thread. */
  workerOwner(claims: Record<string, unknown>, projection: ChatProjection) {
    const environmentId = this.chat.session()?.environmentId;
    if (!environmentId || !this.chat.active() || !this.chat.actAs) return null;
    const { thread } = projection;
    const provider = projection.providerThreads.find((item) =>
      item.providerInstanceId === claims.providerInstanceId &&
      item.providerSessionId === claims.runtimeProviderSessionId);
    const run = provider && projection.runs.filter((item) =>
      item.providerThreadId === provider.id && active.has(item.status))
      .reduce<ChatRun | undefined>((latest, item) => !latest || item.ordinal > latest.ordinal ? item : latest, undefined);
    if (!provider || !run?.userMessageId || claims.environmentId !== environmentId ||
        thread.id !== claims.threadId || !thread.projectId || thread.deletedAt || thread.archivedAt ||
        (thread.activeProviderThreadId && thread.activeProviderThreadId !== provider.id) ||
        this.chat.store.get(`stopped-run:${run.id}`) ||
        this.chat.store.get(`closed-worker:${environmentId}:${thread.id}`) ||
        !projectAuthorized(this.chat.store, thread.projectId, environmentId)) return null;
    const exact = { environmentId, threadId: thread.id };
    const runBinding = actingFor(this.chat.store, { ...exact, runId: run.id });
    // A project bot's launch receipt binds the child thread before its first run is projected.
    const taskId = run.delegatedTaskId ??
      (run.ordinal === 1 && thread.forkedFrom?.type === "node" ? thread.forkedFrom.nodeId : undefined);
    const initial = taskId ? actingFor(this.chat.store, exact) : null;
    const binding = runBinding ?? (initial?.route === "child" && initial.taskId === taskId ? initial : null);
    if (!binding || binding.stopped || !["worker", "child"].includes(binding.route) ||
        binding.projectId !== thread.projectId || continuationGate(this.chat.store, binding.originId))
      return null;
    return {
      persona: { id: `worker:${thread.id}`, name: thread.title, updatedAt: binding.boundAt, projectBot: false },
      provider, run, sourceWorkId: binding.originId,
      worker: { projectId: thread.projectId, dispatch: binding.dispatch, taskId: binding.taskId,
        ...(!runBinding ? { threadSlot: true as const } : {}) },
    };
  }

  private caller(claims: Record<string, unknown>, projection: ChatProjection, consultation?: Receipt) {
    if (consultation || this.chat.actAs?.ownsThread(projection.thread.id))
      return { ...this.owner(claims, projection, false, consultation), worker: undefined };
    const worker = this.workerOwner(claims, projection);
    if (!worker) throw new Error("Peer consultation needs an active persona or an accepted project worker.");
    return worker;
  }

  async call(
    claims: Record<string, unknown>,
    args: Record<string, unknown>,
    projection: ChatProjection,
    assertCurrent: () => void,
    consultation?: Receipt,
    refresh = () => this.chat.nativeMcp.childScope(claims, true),
  ): Promise<McpResult> {
    assertCurrent();
    const owner = this.caller(claims, projection, consultation);
    const session = this.chat.requireSession();
    const chain = consultation?.chain ?? [owner.persona.id];
    const root = consultation?.root ?? {
      threadId: projection.thread.id, runId: owner.run.id, messageId: owner.run.userMessageId!,
    };
    if (Object.keys(args).some((key) => !["action", "id", "task", "taskId"].includes(key)))
      throw new Error(
        "Tot derives the request identity. Supply only the action and its specialist or task ID.",
      );
    if (args.action === "list") {
      const actAs = this.chat.actAs!;
      const value = {
        personas: [...actAs.list(), ...actAs.projectBots()]
          .filter((peer) => !chain.includes(peer.id) &&
            (!peer.projectId || projectAuthorized(this.chat.store, peer.projectId, session.environmentId)))
          .map(({ id, name, description, capabilities, projectId, projectBot }) => ({
            id, name, job: description,
            ...(capabilities?.length ? { capabilities } : {}),
            ...(projectId ? { projectId } : {}),
            ...(projectBot ? { role: "Project bot" } : {}),
          })),
      };
      return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
    }
    if (args.action === "status") {
      if (typeof args.taskId !== "string" || !args.taskId)
        throw new Error("Provide the exact accepted consultation task ID.");
      const receipt = this.receipts(projection.thread.id).find((item) =>
        item.sessionId === session.id && item.requesterId === owner.persona.id &&
        item.taskId === args.taskId && item.sourceWorkId === owner.sourceWorkId);
      if (!receipt) throw new Error("Choose a consultation accepted for this request.");
      this.assertChild(receipt);
      return consultationResult(receipt, projectedChild(projection, receipt));
    }
    if (
      args.action !== "consult" ||
      typeof args.id !== "string" ||
      typeof args.task !== "string" ||
      !args.task.trim() ||
      args.task.length > 8000 || !safeMemoryText(args.task)
    )
      throw new Error("Choose an eligible specialist and one non-sensitive task of 1–8000 characters.");
    if (
      (consultation || !owner.persona.projectBot) &&
      projection.messages.find((message) => message.id === owner.run.userMessageId)
        ?.delegatedCompletion
    )
      throw new Error(
        "A completion turn consumes the existing peer results; it cannot start another consultation.",
      );
    if (!owner.sourceWorkId || continuationGate(this.chat.store, owner.sourceWorkId))
      throw new Error("The original request is unavailable, stopped or held.");
    const peer = this.recipient(args.id, session.environmentId);
    if (!safeMemoryText(peer.instructions)) throw new Error("The saved skill includes restricted material.");
    if (peer.id === owner.persona.id) throw new Error("A persona cannot consult itself.");
    if (chain.includes(peer.id)) throw new Error("This consultation would create a cycle.");
    if (chain.length >= 3) throw new Error("This request has reached its consultation depth limit.");
    const task = args.task.trim();
    const model = owner.run.modelSelection;
    if (!model?.model || model.instanceId !== owner.provider.providerInstanceId)
      throw new Error("The originating model and provider could not be verified for this consultation.");
    // Each distinct task is its own consultation, so a follow-up to the same peer is allowed.
    let key = createHash("sha256")
      .update(
        JSON.stringify([
          session.id,
          session.epoch,
          projection.thread.id,
          owner.run.userMessageId,
          peer.id,
          normalizedTask(task),
        ]),
      )
      .digest("hex");
    let receipt = this.receipts(projection.thread.id).find((item) => item.key === key ||
      (item.sessionId === session.id && item.epoch === session.epoch &&
        item.messageId === owner.run.userMessageId && item.peerId === peer.id &&
        normalizedTask(item.task) === normalizedTask(task)));
    if (receipt) key = receipt.key;
    if (
      receipt &&
      (receipt.runId !== owner.run.id ||
        receipt.providerSessionId !== owner.provider.providerSessionId)
    )
      throw new Error(
        "This request already consulted that peer with this task. Retain its exact result instead of relaunching it.",
      );
    if (!receipt) {
      const earlier = this.tree(root, session.id);
      if (earlier.length >= 6)
        throw new Error("This request has reached its six-consultation limit.");
      if (earlier.filter((item) => item.peerId === peer.id).length >= 3)
        throw new Error("This request has consulted that peer three times already.");
      const statusOf = (item: Receipt) => {
        const saved = item.result?.structuredContent;
        return projection.subagents.find((child) => child.id === item.taskId)?.status ??
          (isRecord(saved) && typeof saved.status === "string" ? saved.status : "");
      };
      const inFlight = earlier.filter((item) => {
        if (item.rejected || item.childThreadId === projection.thread.id) return false;
        const parent = earlier.find((other) => other.childThreadId === item.threadId);
        return !(parent && final.has(statusOf(parent))) && !final.has(statusOf(item));
      });
      if (inFlight.length >= 2)
        throw new Error("Two specialist handoffs are already outstanding. Use their results before starting another.");
      const workflow = owner.sourceWorkId
        ? requestWorkflow(this.chat.store, owner.sourceWorkId)
        : effectiveWorkflow(this.chat.store);
      receipt = {
        key,
        sessionId: session.id,
        epoch: session.epoch,
        environmentId: session.environmentId,
        requesterId: owner.persona.id,
        peerId: peer.id,
        threadId: projection.thread.id,
        requesterVersion: owner.persona.updatedAt,
        peerVersion: peer.updatedAt,
        runId: owner.run.id,
        messageId: owner.run.userMessageId!,
        providerThreadId: owner.provider.id,
        providerSessionId: owner.provider.providerSessionId!,
        sourceWorkId: owner.sourceWorkId,
        chain: [...chain, peer.id],
        root,
        task,
        forwarded: {
          task: `Tot persona consultation ${key}\nYou are helping ${JSON.stringify(owner.persona.name)} as ${JSON.stringify(peer.name)} (/${peer.id}).\n\nSaved skill:\n${peer.projectBot ? peer.description : peer.instructions}\n\nConsultation boundaries: answer from the supplied task and return one result to the requester, who owns the user-facing response. Do not delegate through native tools, create routines, edit projects, change accounts, send messages externally, request credentials or read another persona's private history. Stay in the origin project. Do not open the specialist's checkout or use their apps, connections or account. If another specialist can materially improve the answer, use tot_personas within this request's existing limits and send only the needed context. Preserve the original user's scope, stops and approval gates. Report any unavailable evidence.\n\nTask:\n${task}\n\n${privateWorkflowGuidance(workflow)}`,
          title: `Consult ${peer.name}`,
          interactionMode: "plan",
          runtimeMode: "approval-required",
          target: { providerInstanceId: model.instanceId, model: model.model, ...(model.options ? { options: model.options } : {}) },
          mode: "wait",
          timeoutMs: 50000,
          clientRequestId: `persona-consult:${key}`,
        },
        sourceProjectId: projection.thread.projectId,
        ...(owner.worker ? { worker: owner.worker } : {}),
      };
      // Persist the exact brief before dispatch. Native command receipts make an uncertain retry safe.
      this.save(receipt);
    }
    if (this.pending.has(key)) return this.pending.get(key)!;
    const saved = receipt;
    let dispatching = false;
    const invoke = async () => {
      const guard = async () => {
        assertCurrent();
        this.assertChild(saved);
        const projection = await refresh();
        const current = this.caller(claims, projection, consultation);
        assertCurrent();
        this.assertChild(saved);
        if (
          current.persona.id !== saved.requesterId ||
          current.run.id !== saved.runId ||
          current.persona.updatedAt !== saved.requesterVersion ||
          current.provider.id !== saved.providerThreadId ||
          current.provider.providerSessionId !== saved.providerSessionId ||
          current.sourceWorkId !== saved.sourceWorkId ||
          (saved.sourceProjectId && projection.thread.projectId !== saved.sourceProjectId) ||
          this.recipient(saved.peerId, saved.environmentId).updatedAt !== saved.peerVersion
        )
          throw new Error("The persona consultation owner changed or was deleted.");
        return projection;
      };
      const current = await guard();
      if (saved.result) return saved.result;
      const child = projectedChild(current, saved);
      if (child) {
        const linked = { ...saved, taskId: child.id, childThreadId: child.childThreadId!, rejected: undefined };
        this.save(linked);
        return consultationResult(linked, child);
      }
      if (
        !(await this.chat.nativeMcp.catalog(claims)).some((tool) => tool.name === "delegate_task")
      )
        throw new Error("This provider session does not advertise native delegation.");
      await guard();
      dispatching = true;
      const result = await this.chat.nativeMcp
        .client(claims)
        .rpc("tools/call", { name: "delegate_task", arguments: saved.forwarded }, 60000);
      dispatching = false;
      const value = result.structuredContent;
      if (
        !result.isError &&
        isRecord(value) &&
        typeof value.taskId === "string" &&
        typeof value.childThreadId === "string"
      ) {
        this.save({
          ...saved, taskId: value.taskId, childThreadId: value.childThreadId,
          childRunId: typeof value.childRunId === "string" ? value.childRunId : undefined,
          rejected: undefined, result,
        });
      } else if (result.isError) {
        this.save({ ...saved, rejected: true });
      } else {
        throw new Error("The native consultation did not confirm acceptance. Reconcile the original task before sending it again.");
      }
      // Retain accepted ownership even when a stop/deletion arrives while waiting; never resume it here.
      await guard();
      return result;
    };
    const promise = invoke().catch(async (error) => {
      if (!dispatching || !(error instanceof InterruptedRpc) || !saved.forwarded.clientRequestId) throw error;
      // Recheck authority and the projected child before replaying this exact
      // receipt once. A tool rejection or a stop is never a transport retry.
      await new Promise((resolve) => setTimeout(resolve, 300));
      return invoke();
    });
    this.pending.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.pending.get(key) === promise) this.pending.delete(key);
    }
  }

  /** Resolve the server-created prompt too: a child can start before delegate_task returns. */
  async childReceipt(projection: ChatProjection) {
    const awaitingReceipt = () => {
      if (isPersonaConsultationThread(projection.thread.id))
        throw new Error("The persona consultation's original receipt is unavailable. Do not retry with a different task.");
      return null;
    };
    const parentId = projection.thread.lineage.parentThreadId;
    if (!parentId || projection.thread.lineage.relationshipToParent !== "subagent") return awaitingReceipt();
    const receipts = this.receipts(parentId);
    if (!receipts.length) return awaitingReceipt();
    const parent = await this.chat.rpc.request("orchestration.getThreadProjection", {
      threadId: parentId,
    });
    const receipt = receipts.find((item) => item.childThreadId === projection.thread.id ||
      projectedChild(parent, item)?.childThreadId === projection.thread.id) ?? null;
    const child = receipt && projectedChild(parent, receipt);
    if (receipt?.sourceProjectId && projection.thread.projectId !== receipt.sourceProjectId)
      throw new Error("The consultation's originating project changed.");
    if (
      receipt &&
      (!parent.providerThreads.some(
        (provider) =>
          provider.id === receipt.providerThreadId &&
          provider.providerSessionId === receipt.providerSessionId,
      ) ||
        (parent.thread.activeProviderThreadId &&
          parent.thread.activeProviderThreadId !== receipt.providerThreadId))
    )
      throw new Error("The consultation's originating provider session changed.");
    if (!receipt) return awaitingReceipt();
    if (receipt.childThreadId) return receipt;
    if (!child) return awaitingReceipt();
    const linked = { ...receipt, taskId: child.id, childThreadId: projection.thread.id };
    this.save(linked);
    return linked;
  }

  assertChild(receipt: Receipt) {
    const session = this.chat.requireSession();
    const root = receipt.root;
    const ancestor = root && root.threadId !== receipt.threadId
      ? this.receipts(root.threadId).find((candidate) =>
        candidate.messageId === root.messageId && candidate.childThreadId === receipt.threadId &&
        candidate.peerId === receipt.requesterId)
      : undefined;
    if (root && root.threadId !== receipt.threadId) {
      if (!ancestor) throw new Error("The consultation's parent is unavailable.");
      this.assertChild(ancestor);
    }
    const actAs = this.chat.actAs;
    const requester = actAs && !receipt.worker
      ? this.recipient(receipt.requesterId, receipt.environmentId)
      : undefined;
    const peer = actAs ? this.recipient(receipt.peerId, receipt.environmentId) : undefined;
    const worker = receipt.worker;
    const binding = worker && actingFor(this.chat.store, {
      environmentId: receipt.environmentId, threadId: receipt.threadId,
      ...(!worker.threadSlot ? { runId: receipt.runId } : {}),
    });
    if (
      session.id !== receipt.sessionId ||
      session.epoch !== receipt.epoch ||
      session.environmentId !== receipt.environmentId ||
      (worker
        ? !binding || binding.stopped || binding.originId !== receipt.sourceWorkId ||
          binding.dispatch !== worker.dispatch || binding.projectId !== worker.projectId || binding.taskId !== worker.taskId ||
          this.chat.store.get(`closed-worker:${receipt.environmentId}:${receipt.threadId}`) ||
          !projectAuthorized(this.chat.store, worker.projectId, receipt.environmentId)
        : (!ancestor && !actAs?.threadIdsOf(receipt.requesterId).includes(receipt.threadId)) ||
          requester?.updatedAt !== receipt.requesterVersion) ||
      peer?.updatedAt !== receipt.peerVersion ||
      this.chat.store.get(`stopped-run:${receipt.runId}`) ||
      (root && this.chat.store.get(`stopped-run:${root.runId}`)) ||
      (receipt.sourceWorkId && (this.chat.store.get(`stop:${receipt.sourceWorkId}`) ||
        continuationGate(this.chat.store, receipt.sourceWorkId)))
    )
      throw new Error(
        "The persona consultation was stopped, deleted or belongs to an old session.",
      );
  }
}

// Advice stays in the native child; interactive browser work stays with its request owner.
export const consultationToolAllowed = (name: string) =>
  name === "task_status";

export function personaHasConsultation(chat: T3ChatCoordinator, threadId: string, messageId: string) {
  return (chat.store.get<Receipt[]>(keyOf(threadId), []) ?? [])
    .some((receipt) => receipt.messageId === messageId && !receipt.rejected);
}

export function personaConsultationResults(
  chat: T3ChatCoordinator,
  threadId: string,
  projection: ChatProjection,
) {
  return (chat.store.get<Receipt[]>(keyOf(threadId), []) ?? []).slice(-6).map((receipt) => {
    const child = projectedChild(projection, receipt);
    const retained = receipt.result?.structuredContent;
    const summary = child?.result ?? (isRecord(retained) ? retained.summary : null);
    return {
      peerId: receipt.peerId,
      requesterId: receipt.requesterId,
      ...(receipt.root ? { originalMessageId: receipt.root.messageId } : {}),
      requestMessageId: receipt.messageId,
      runId: receipt.runId,
      task: receipt.task.slice(0, 800),
      taskId: receipt.taskId ?? child?.id,
      childThreadId: receipt.childThreadId ?? child?.childThreadId,
      status: child?.status ?? (isRecord(retained) ? retained.status : receipt.rejected ? "failed" : "pending"),
      result: typeof summary === "string" ? summary.slice(0, 1800) : null,
    };
  });
}
