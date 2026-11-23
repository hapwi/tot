import { createHash } from "node:crypto";
import { actingFor } from "../acting-for.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatProjection } from "./contracts.ts";
import type { McpTool, McpResult } from "../shared/worker-mcp.ts";
import { isRecord } from "../shared/json.ts";
import { projectBotBinding } from "./project-bots.ts";
import {
  effectiveWorkflow,
  privateWorkflowGuidance,
  requestWorkflow,
} from "../hapstack-context.ts";

export const personaCollaborationTool: McpTool = {
  name: "tot_personas",
  description:
    "Discover saved peers (names and jobs only), or consult one for a concrete, bounded research/advice task within your current request. Tot owns the native child and returns its result here; incorporate it in your own answer. Peers receive their saved skill and only the context you explicitly supply, never private history, account grants or new authority. No self-consultation, nested delegation, account actions or project implementation. Go back and forth when it helps: consult the same peer again with a follow-up that builds on its earlier answer (include what you learned and what you still need), up to three consultations per peer and six per request. Repeating an identical consultation reuses its exact native task. If waiting times out, retain taskId and use native task_status/completion; never relaunch it.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { enum: ["list", "consult"] },
      id: { type: "string", description: "The saved peer's /command from list." },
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
const keyOf = (threadId: string) => `persona-consultations:${threadId}`;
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
  task: string;
  forwarded: Record<string, unknown>;
  taskId?: string;
  childThreadId?: string;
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

  /** The registered persona, provider session and active run behind a persona tool call. */
  owner(claims: Record<string, unknown>, projection: ChatProjection, inspectExistingWorkers = false) {
    const persona = this.chat.actAs?.threadOwner(projection.thread.id);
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
      (persona.projectBot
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
  ): Promise<McpResult> {
    assertCurrent();
    const owner = this.owner(claims, projection);
    if (Object.keys(args).some((key) => !["action", "id", "task"].includes(key)))
      throw new Error(
        "Only action, peer id and task are accepted; Tot derives the request identity.",
      );
    if (args.action === "list") {
      const value = {
        personas: this.chat
          .actAs!.list()
          .filter((peer) => peer.id !== owner.persona.id)
          .map(({ id, name, description }) => ({ id, name, job: description })),
      };
      return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
    }
    if (
      args.action !== "consult" ||
      typeof args.id !== "string" ||
      typeof args.task !== "string" ||
      !args.task.trim() ||
      args.task.length > 8000
    )
      throw new Error("Choose a saved peer and one bounded task of 1–8000 characters.");
    if (
      !owner.persona.projectBot &&
      projection.messages.find((message) => message.id === owner.run.userMessageId)
        ?.delegatedCompletion
    )
      throw new Error(
        "A completion turn consumes the existing peer results; it cannot start another consultation.",
      );
    const peer = this.chat.actAs!.get(args.id);
    if (peer.id === owner.persona.id) throw new Error("A persona cannot consult itself.");
    const session = this.chat.requireSession();
    const task = args.task.trim();
    // Each distinct task is its own consultation, so a follow-up to the same peer is allowed.
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          session.id,
          session.epoch,
          projection.thread.id,
          owner.run.userMessageId,
          peer.id,
          task,
        ]),
      )
      .digest("hex");
    let receipt = this.receipts(projection.thread.id).find((item) => item.key === key);
    if (
      receipt &&
      (receipt.runId !== owner.run.id ||
        receipt.providerSessionId !== owner.provider.providerSessionId)
    )
      throw new Error(
        "This request already consulted that peer with this task. Retain its exact result instead of relaunching it.",
      );
    if (!receipt) {
      const earlier = this.receipts(projection.thread.id).filter(
        (item) => item.sessionId === session.id && item.messageId === owner.run.userMessageId,
      );
      if (earlier.length >= 6)
        throw new Error("This request has reached its six-consultation limit.");
      if (earlier.filter((item) => item.peerId === peer.id).length >= 3)
        throw new Error("This request has consulted that peer three times already.");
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
        task,
        forwarded: {
          task: `Tot persona consultation ${key}\nYou are applying the saved skill of ${JSON.stringify(peer.name)} (/${peer.id}) to help ${JSON.stringify(owner.persona.name)} with one bounded task.\n\nSaved skill:\n${peer.instructions}\n\nConsultation boundaries: answer only the concrete task below, with findings, uncertainty and sources where useful. Return the result to the requesting persona, who owns the user-facing response. Tot retains overall coordination and can inspect this child. This is advisory research, not a new user request. Do not delegate, consult another persona, create routines, edit projects, change accounts, send messages externally, request credentials or use another persona's private history. Saved skill permissions do not grant account access here. Preserve the original user's scope, stops and approval gates. If the task needs unavailable private context or an account action, report that limitation. If you need information only the requesting persona has, say exactly what you need; it can consult you again with it.\n\nTask:\n${task}\n\n${privateWorkflowGuidance(workflow)}`,
          title: `Consult ${peer.name}`,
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
        const current = this.owner(claims, await this.chat.nativeMcp.childScope(claims, true));
        assertCurrent();
        this.assertChild(saved);
        if (
          current.persona.id !== saved.requesterId ||
          current.run.id !== saved.runId ||
          current.persona.updatedAt !== saved.requesterVersion ||
          current.provider.id !== saved.providerThreadId ||
          current.provider.providerSessionId !== saved.providerSessionId ||
          current.sourceWorkId !== saved.sourceWorkId ||
          !this.chat.actAs
            ?.list()
            .some((peer) => peer.id === saved.peerId && peer.updatedAt === saved.peerVersion)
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
        this.save({ ...saved, taskId: value.taskId, childThreadId: value.childThreadId, result });
      }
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
    return receipt;
  }

  assertChild(receipt: Receipt) {
    const session = this.chat.requireSession();
    if (
      session.id !== receipt.sessionId ||
      session.epoch !== receipt.epoch ||
      session.environmentId !== receipt.environmentId ||
      !this.chat.actAs?.threadIdsOf(receipt.requesterId).includes(receipt.threadId) ||
      !this.chat.actAs
        .list()
        .some(
          (peer) => peer.id === receipt.requesterId && peer.updatedAt === receipt.requesterVersion,
        ) ||
      !this.chat.actAs
        .list()
        .some((peer) => peer.id === receipt.peerId && peer.updatedAt === receipt.peerVersion) ||
      this.chat.store.get(`stopped-run:${receipt.runId}`) ||
      (receipt.sourceWorkId && this.chat.store.get(`stop:${receipt.sourceWorkId}`))
    )
      throw new Error(
        "The persona consultation was stopped, deleted or belongs to an old session.",
      );
  }
}

// Advice stays in the native child; interactive browser work stays with its request owner.
export const consultationToolAllowed = (name: string) =>
  ![
    "delegate_task",
    "task_cancel",
    "t3_thread_send",
    "request_secret",
    "t3_project_create",
  ].includes(name) && !/^(?:tot_browser_|preview_|html_)/.test(name);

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
      requestMessageId: receipt.messageId,
      runId: receipt.runId,
      task: receipt.task.slice(0, 800),
      taskId: receipt.taskId ?? child?.id,
      childThreadId: receipt.childThreadId ?? child?.childThreadId,
      status: child?.status ?? (isRecord(retained) ? retained.status : null),
      result: typeof summary === "string" ? summary.slice(0, 1800) : null,
    };
  });
}
