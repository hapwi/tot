import { createHash } from "node:crypto";
import type { Store } from "../store.ts";
import type { T3ChatClient } from "./t3-client.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
import type { McpResult } from "../shared/worker-mcp.ts";
import { isRecord } from "../shared/json.ts";

type Launch = ChatMethods["orchestration.launchThread"]["input"];
type Send = ChatMethods["orchestration.sendToThread"]["input"];
const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Tot's canonical worker path uses native intake, without an MCP execution round trip.
 * The persisted receipt key stays unchanged so earlier accepted work keeps its identity.
 */
export async function dispatchNativeProject(
  rpc: Pick<T3ChatClient, "request" | "runtime">,
  store: Store,
  operation: "t3_thread_launch" | "t3_thread_send",
  args: Record<string, unknown>,
  owner: {
    receiptKey: `native-mcp:${string}`;
    environmentId: string;
    runtimeMode: string;
    interactionMode: string;
    /** A read-only review: Tot's host runs it in the read-only sandbox without approval prompts. */
    readOnly?: boolean;
    assertCurrent: () => void;
  },
): Promise<McpResult> {
  const current = () => {
    owner.assertCurrent();
    if (rpc.runtime().environmentId !== owner.environmentId)
      throw new Error("Tot's owned project environment changed. No other backend was selected.");
  };
  const checkMode = (runtimeMode: string, interactionMode: string) => {
    if (
      !modes.includes(runtimeMode) ||
      !modes.includes(owner.runtimeMode) ||
      modes.indexOf(runtimeMode) > modes.indexOf(owner.runtimeMode) ||
      (owner.interactionMode === "plan" && interactionMode !== "plan")
    )
      throw new Error("The native worker exceeds the current Tot caller's access or Plan mode.");
  };
  current();
  const saved = store.get(owner.receiptKey);
  if (
    !saved ||
    saved.environmentId !== owner.environmentId ||
    saved.tool !== operation ||
    saved.phase !== "uncertain"
  )
    throw new Error("Native project execution requires its canonical dispatch receipt.");
  const id = digest([owner.environmentId, owner.receiptKey, operation]);
  const commandId = `tot-project-command:${id}`,
    messageId = `tot-project-message:${id}`;
  const retain = (payload: unknown, threadId = saved.threadId) => {
    const native = { commandId, messageId, fingerprint: digest(payload) };
    if (
      saved.native &&
      (saved.native.commandId !== commandId ||
        saved.native.messageId !== messageId ||
        saved.native.fingerprint !== native.fingerprint)
    )
      throw new Error("The native dispatch intent changed. Preserve its original receipt.");
    store.set(owner.receiptKey, { ...saved, threadId, native });
  };
  let accepted: Record<string, unknown>;
  if (operation === "t3_thread_launch") {
    if (
      typeof args.projectId !== "string" ||
      !args.projectId ||
      typeof args.title !== "string" ||
      !isRecord(args.modelSelection) ||
      typeof args.runtimeMode !== "string"
    )
      throw new Error(
        "A native worker launch needs its prepared project, title, model and access mode.",
      );
    const interactionMode = args.interactionMode ?? owner.interactionMode;
    if (interactionMode !== "default" && interactionMode !== "plan")
      throw new Error("Choose the native worker's default or Plan interaction mode.");
    checkMode(args.runtimeMode, interactionMode);
    const threadId = owner.readOnly ? `tot-worker:read-only:${id}` : `tot-worker:${id}`;
    const payload: Launch = {
      commandId,
      threadId,
      projectId: args.projectId,
      title: args.title,
      modelSelection: args.modelSelection as Launch["modelSelection"],
      runtimeMode: args.runtimeMode as Launch["runtimeMode"],
      interactionMode,
      workspaceStrategy: (args.workspaceStrategy ?? {
        type: "root",
      }) as Launch["workspaceStrategy"],
      creationSource: "server",
      initialMessage: {
        messageId,
        text: typeof args.message === "string" ? args.message : "",
        attachments: (args.attachments ?? []) as NonNullable<
          Launch["initialMessage"]
        >["attachments"],
      },
    };
    // Persist the exact thread/message before execution can finish or the reply can be lost.
    retain(payload, threadId);
    current();
    const result = await rpc.request("orchestration.launchThread", payload, { mutation: true });
    if (
      result.threadId !== threadId ||
      result.projection.thread.id !== threadId ||
      result.projection.thread.projectId !== args.projectId
    )
      throw new Error(
        "Native worker acceptance changed its reserved thread or project. Preserve its receipt.",
      );
    const run = result.projection.runs.find((run) => run.userMessageId === messageId);
    if (!run)
      throw new Error("The native worker did not confirm its exact input. Preserve its receipt.");
    accepted = {
      threadId,
      projectId: args.projectId,
      runId: run.id,
      status: run.status,
      modelSelection: result.projection.thread.modelSelection,
    };
  } else {
    if (typeof args.threadId !== "string" || typeof args.message !== "string")
      throw new Error("A native follow-up needs its exact worker and message.");
    if (args.resumeRunId != null && typeof args.resumeRunId !== "string")
      throw new Error("A native resume must name the exact original run.");
    const projection = await rpc.request("orchestration.getThreadProjection", {
      threadId: args.threadId,
    });
    current();
    if (
      projection.thread.id !== args.threadId ||
      projection.thread.projectId !== saved.projectId
    )
      throw new Error("The native follow-up no longer names its active, accepted project worker.");
    if (
      projection.thread.archivedAt ||
      projection.thread.deletedAt ||
      projection.thread.settledAt ||
      projection.thread.settledOverride === "settled"
    )
      throw new Error(
        "The worker is closed or settled. Keep its history and launch a fresh project thread for new work.",
      );
    checkMode(projection.thread.runtimeMode, projection.thread.interactionMode);
    const mode = args.mode ?? "auto";
    if (!["auto", "queue", "steer", "restart", "steer_or_start"].includes(String(mode)))
      throw new Error("Choose auto, queue, steer or restart for the native follow-up.");
    const payload: Send = {
      projectId: projection.thread.projectId,
      threadId: args.threadId,
      commandId,
      messageId,
      text: args.message,
      mode: mode as Send["mode"],
      ...(typeof args.resumeRunId === "string" ? { resumeRunId: args.resumeRunId } : {}),
    };
    retain(payload);
    current();
    const result = await rpc.request("orchestration.sendToThread", payload, { mutation: true });
    if (result.threadId !== args.threadId || result.messageId !== messageId)
      throw new Error(
        "Native follow-up acceptance changed its worker or input. Preserve its receipt.",
      );
    accepted = result;
  }
  // Compatibility envelope for canonical task recording; it is not an MCP transport.
  return {
    structuredContent: accepted,
    content: [{ type: "text" as const, text: JSON.stringify(accepted) }],
  };
}
