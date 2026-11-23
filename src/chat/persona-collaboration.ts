import { createHash } from "node:crypto";
import { actingFor } from "../acting-for.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatProjection } from "./contracts.ts";
import type { McpTool, McpResult } from "../shared/worker-mcp.ts";
import { isRecord } from "../shared/json.ts";
import { projectAuthorized } from "../connections.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { safeMemoryText } from "../personal-memory.ts";
import { projectBotBinding } from "./project-bots.ts";
import {
  effectiveWorkflow,
  privateWorkflowGuidance,
  requestWorkflow,
} from "../hapstack-context.ts";

export const personaCollaborationTool: McpTool = {
  name: "tot_personas",
  description:
    "Find eligible personas or project bots by name and job, or consult one for a bounded advisory task. Include only the context needed for the task. The specialist receives no private history, new account access, or access to another checkout. A consultation may ask one level deeper when materially useful. Native results return to their immediate requester, who owns the final answer. Identical requests reuse the native receipt. Use status with the returned taskId if the result is uncertain. Project implementation uses normal project workers.",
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
    // A stopped binding still names its request, so the stop below refuses instead of falling back.
    const sourceWorkId =
      consultation?.sourceWorkId ?? (!consultation && persona.projectBot
        ? projectBotBinding(
            this.chat.store,
            this.chat.requireSession().environmentId,
            projection,
            run.id,
          )?.originId
        : undefined) ??
      actingFor(this.chat.store, {
        environmentId: this.chat.requireSession().environmentId,
        threadId: projection.thread.id,
        messageId: run.userMessageId,
      })?.originId ?? input?.sourceWorkId;
    if (!inspectExistingWorkers && sourceWorkId && this.chat.store.get(`stop:${sourceWorkId}`))
      throw new Error("The persona's original request was stopped.");
    return { persona, provider, run, sourceWorkId };
  }

  async call(
    claims: Record<string, unknown>,
    args: Record<string, unknown>,
    projection: ChatProjection,
    assertCurrent: () => void,
    consultation?: Receipt,
  ): Promise<McpResult> {
    assertCurrent();
    const owner = this.owner(claims, projection, false, consultation);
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
      const child = projection.subagents.find((item) => item.id === receipt.taskId);
      const retained = receipt.result?.structuredContent;
      const value = {
        taskId: receipt.taskId,
        childThreadId: receipt.childThreadId,
        status: child?.status ?? (isRecord(retained) ? retained.status : "pending"),
        result: child?.result ?? (isRecord(retained) ? retained.summary : null),
      };
      return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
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
          task: `Tot persona consultation ${key}\nYou are helping ${JSON.stringify(owner.persona.name)} as ${JSON.stringify(peer.name)} (/${peer.id}).\n\nSaved skill:\n${peer.projectBot ? peer.description : peer.instructions}\n\nConsultation boundaries: answer the concrete advisory task below and return one result to the requester, who owns the user-facing response. Do not delegate through native tools, create routines, edit projects, change accounts, send messages externally, request credentials or read another persona's private history. Your skill grants no extra access, including to another project's checkout. If another specialist can materially improve the answer, use tot_personas within this request's existing limits and send only the needed context. Preserve the original user's scope, stops and approval gates. Report any unavailable evidence.\n\nTask:\n${task}\n\n${privateWorkflowGuidance(workflow)}`,
          title: `Consult ${peer.name}`,
          interactionMode: "plan",
          mode: "wait",
          timeoutMs: 50000,
          clientRequestId: `persona-consult:${key}`,
        },
      };
      // Persist the exact brief before dispatch. Native command receipts make an uncertain retry safe.
      this.save(receipt);
    }
    if (this.pending.has(key)) return this.pending.get(key)!;
    const saved = receipt;
    const invoke = async () => {
      const guard = async () => {
        assertCurrent();
        this.assertChild(saved);
        const current = this.owner(claims, await this.chat.nativeMcp.childScope(claims, true), false, consultation);
        assertCurrent();
        this.assertChild(saved);
        if (
          current.persona.id !== saved.requesterId ||
          current.run.id !== saved.runId ||
          current.persona.updatedAt !== saved.requesterVersion ||
          current.provider.id !== saved.providerThreadId ||
          current.provider.providerSessionId !== saved.providerSessionId ||
          current.sourceWorkId !== saved.sourceWorkId ||
          this.recipient(saved.peerId, saved.environmentId).updatedAt !== saved.peerVersion
        )
          throw new Error("The persona consultation owner changed or was deleted.");
      };
      await guard();
      if (saved.result) return saved.result;
      if (
        !(await this.chat.nativeMcp.catalog(claims)).some((tool) => tool.name === "delegate_task")
      )
        throw new Error("This provider session does not advertise native delegation.");
      await guard();
      const result = await this.chat.nativeMcp
        .client(claims)
        .rpc("tools/call", { name: "delegate_task", arguments: saved.forwarded }, 60000);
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
      } else if (result.isError) this.save({ ...saved, rejected: true });
      // Retain accepted ownership even when a stop/deletion arrives while waiting; never resume it here.
      await guard();
      return result;
    };
    const promise = invoke();
    this.pending.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.pending.get(key) === promise) this.pending.delete(key);
    }
  }

  /** Resolve the server-created prompt too: a child can start before delegate_task returns. */
  async childReceipt(projection: ChatProjection) {
    const parentId = projection.thread.lineage.parentThreadId;
    if (!parentId || projection.thread.lineage.relationshipToParent !== "subagent") return null;
    const receipts = this.receipts(parentId);
    if (!receipts.length) return null;
    const parent = await this.chat.rpc.request("orchestration.getThreadProjection", {
      threadId: parentId,
    });
    const child = parent.subagents.find((item) => item.childThreadId === projection.thread.id);
    const receipt =
      receipts.find(
        (item) =>
          item.childThreadId === projection.thread.id || child?.prompt === item.forwarded.task,
      ) ?? null;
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
    if (!receipt || receipt.childThreadId) return receipt;
    if (!child || child.runId !== receipt.runId && child.runId !== undefined) return null;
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
    const requester = actAs
      ? this.recipient(receipt.requesterId, receipt.environmentId)
      : undefined;
    const peer = actAs ? this.recipient(receipt.peerId, receipt.environmentId) : undefined;
    if (
      session.id !== receipt.sessionId ||
      session.epoch !== receipt.epoch ||
      session.environmentId !== receipt.environmentId ||
      (!ancestor && !actAs?.threadIdsOf(receipt.requesterId).includes(receipt.threadId)) ||
      requester?.updatedAt !== receipt.requesterVersion ||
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
    const child = projection.subagents.find(
      (item) =>
        item.childThreadId === receipt.childThreadId || item.prompt === receipt.forwarded.task,
    );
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
