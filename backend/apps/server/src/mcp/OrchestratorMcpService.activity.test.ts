import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../config.ts";
import { createAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import { OrchestratorCommandPreviouslyRejectedError } from "../orchestration-v2/Orchestrator.ts";
import {
  ChatAttachmentId,
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@t3tools/shared/crypto";
import { expect, it } from "vite-plus/test";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";

const layerOrchestratorService = OrchestratorMcpService.layer.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
);

const environmentId = EnvironmentId.make("environment-mcp-orchestrator-detail");
const projectId = ProjectId.make("project-mcp-orchestrator-detail");
const parentThreadId = ThreadId.make("thread-mcp-orchestrator-parent");
const childThreadId = ThreadId.make("thread-mcp-orchestrator-child");
const activeRunId = RunId.make("run-mcp-active");
const cancelledRunId = RunId.make("run-mcp-cancelled");
const childRunId = RunId.make("run-mcp-child");
const taskId = NodeId.make("node-mcp-task-1");
const now = DateTime.makeUnsafe("2026-08-04T12:00:00.000Z");
const codexDriver = ProviderDriverKind.make("codex");

const customCodexInstanceId = ProviderInstanceId.make("codex-custom-workspace");
const parentInstanceId = ProviderInstanceId.make("codex");

const makeScope = (): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider-session-mcp-orchestrator-detail",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session-mcp-orchestrator-detail",
    providerInstanceId: parentInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

function baseThread(input: {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
}) {
  return {
    id: input.threadId,
    projectId,
    title: input.title,
    createdBy: "user" as const,
    creationSource: "mcp" as const,
    modelSelection: {
      instanceId: input.instanceId,
      model: input.model,
    },
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    archivedAt: null,
    deletedAt: null,
    providerInstanceId: input.instanceId,
    createdAt: now,
    updatedAt: now,
  };
}

function makeRun(input: {
  readonly id: RunId;
  readonly ordinal: number;
  readonly status: "running" | "waiting" | "cancelled" | "queued" | "completed";
  readonly instanceId?: ProviderInstanceId;
}) {
  return {
    id: input.id,
    ordinal: input.ordinal,
    status: input.status,
    modelSelection: {
      instanceId: input.instanceId ?? parentInstanceId,
      model: "gpt-5.4",
    },
    providerInstanceId: input.instanceId ?? parentInstanceId,
    requestedAt: now,
    startedAt: input.status === "cancelled" || input.status === "queued" ? null : now,
    completedAt: input.status === "cancelled" || input.status === "completed" ? now : null,
  };
}

it("queues a worker message with its exact assignment on the project bot", async () => {
  const botId = ThreadId.make("tot-project-bot:message-test");
  const bot = baseThread({ threadId: botId, title: "Project bot", instanceId: parentInstanceId, model: "gpt-5.4" });
  const worker = baseThread({ threadId: parentThreadId, title: "Worker", instanceId: parentInstanceId, model: "gpt-5.4" });
  const source = {
    thread: {
      ...worker,
      lineage: { parentThreadId: botId, relationshipToParent: "subagent", rootThreadId: botId },
      forkedFrom: { type: "node", nodeId: taskId },
    },
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
  };
  let accepted = true;
  const sent: ThreadManagementService.ThreadManagementSendInput[] = [];
  const layer = layerOrchestratorService.pipe(Layer.provide(Layer.mergeAll(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(bot as unknown as OrchestrationV2ThreadShell),
      getThreadRecords: (id) => Effect.succeed((id === botId ? {
        subagents: accepted ? [{ id: taskId, origin: "app_owned", childThreadId: worker.id, status: "running" }] : [],
      } : source) as unknown as OrchestrationV2ThreadProjection),
      sendToThread: (input) => {
        sent.push(input);
        return Effect.succeed({ run: { id: childRunId, status: "queued" }, delivery: "queued" } as unknown as ThreadManagementService.ThreadManagementSendResult);
      },
    }),
    ServerSettings.layerTest(),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
    Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
    Layer.mock(ProjectService.ProjectService)({}),
    Layer.mock(SecretRequests.SecretRequests)({}),
    NodeCrypto.layer,
  )));
  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const input = { threadId: botId, message: "Can you confirm the next step?", mode: "steer" as const };
    yield* service.sendToThread(makeScope(), input);
    expect(sent[0]).toMatchObject({
      mode: "queue",
      createdBy: "agent",
      creationSource: "server",
      senderThreadId: worker.id,
      text: input.message,
      notification: { source: { kind: "delegated_task", taskIds: [taskId] } },
    });
    accepted = false;
    const failure = yield* service.sendToThread(makeScope(), input).pipe(Effect.flip);
    expect(failure.code).toBe("task_not_found");
    expect(sent).toHaveLength(1);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("reuses exact user evidence and selected files for the same worker after its completion wakes the project bot", async () => {
  const botId = ThreadId.make("tot-project-bot:completion-evidence");
  const wakeRunId = RunId.make("run:bot-wake");
  const wakeId = MessageId.make("message:bot-wake");
  const evidence = "Merge PR #42 when the required checks pass. Do not deploy.";
  const bot = baseThread({ threadId: botId, title: "Project bot", instanceId: parentInstanceId, model: "gpt-5.4" });
  const worker = {
    ...baseThread({ threadId: childThreadId, title: "Worker", instanceId: parentInstanceId, model: "gpt-5.4" }),
    lineage: { parentThreadId: botId, relationshipToParent: "subagent", rootThreadId: botId },
    latestRunId: childRunId,
    forkedFrom: { type: "node", nodeId: taskId },
  };
  const firstWake = { ...makeRun({ id: wakeRunId, ordinal: 2, status: "running" }), userMessageId: wakeId };
  let activeRun = firstWake;
  const wake = {
    id: wakeId, runId: wakeRunId, createdBy: "agent", creationSource: "server", role: "user",
    text: "Worker completed its checks.",
    delegatedCompletion: { parentRunId: activeRunId, generation: 1, taskIds: [taskId] },
  };
  const file = { id: ChatAttachmentId.make(createAttachmentId(botId)!), name: "omitted.png",
    mimeType: "image/png", type: "image" as const, sizeBytes: 3 };
  const user = { id: MessageId.make("message:original"), runId: activeRunId, role: "user",
    createdBy: "user", text: evidence, attachments: [file] };
  const task = { id: taskId, threadId: botId, runId: activeRunId, origin: "app_owned", childThreadId, status: "completed" };
  const secondTask = { ...task, id: NodeId.make("node:correction"), runId: wakeRunId };
  const previousChild = { ...makeRun({ id: RunId.make("run:first-child"), ordinal: 1, status: "completed" }),
    delegatedTaskId: undefined as NodeId | undefined };
  const originalRun = { ...makeRun({ id: activeRunId, ordinal: 1, status: "completed" }), userMessageId: user.id };
  let currentTask = taskId;
  let currentInput: Array<typeof wake | typeof user> = [wake];
  const sent: ThreadManagementService.ThreadManagementSendInput[] = [];
  const storage = ServerConfig.layerTest(process.cwd(), { prefix: "tot-worker-wake-" }).pipe(
    Layer.provideMerge(NodeServices.layer), Layer.provideMerge(ServerSettings.layerTest()));
  const layer = layerOrchestratorService.pipe(Layer.provideMerge(Layer.mergeAll(
    storage,
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed((id === botId ? bot : { ...worker, id }) as unknown as OrchestrationV2ThreadShell),
      getThreadRecords: (id, fields, filter) => Effect.succeed((id !== botId ? {
        thread: worker,
        runs: [previousChild, { ...makeRun({ id: childRunId, ordinal: 2, status: "completed" }), delegatedTaskId: currentTask }]
          .filter(run => !filter?.runIds || filter.runIds.includes(run.id)),
      } : (fields as readonly string[]).includes("messages") ? {
        thread: bot,
        runs: [originalRun, firstWake, activeRun].filter(run => filter?.runIds?.includes(run.id)),
        messages: [...currentInput, user].filter((message) => filter?.messageRunIds?.includes(message.runId)),
      } : (fields as readonly string[]).includes("subagents") ? {
        thread: bot, subagents: [task, secondTask].filter((item) => filter?.subagentIds?.includes(item.id)),
      } : { thread: bot, runs: [activeRun] }) as unknown as OrchestrationV2ThreadProjection),
      hasReceipt: () => Effect.succeed(false),
      sendToThread: (input) => {
        sent.push(input);
        return Effect.succeed({ message: input, run: { id: childRunId, status: "queued" }, delivery: "queued" } as unknown as ThreadManagementService.ThreadManagementSendResult);
      },
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
    Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
    Layer.mock(ProjectService.ProjectService)({}),
    Layer.mock(SecretRequests.SecretRequests)({}),
    NodeCrypto.layer,
  )));
  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const scope = { ...makeScope(), thread: { ...makeScope().thread!, threadId: botId } };
    const input = { threadId: childThreadId, message: "Complete the authorized merge.", mode: "queue" as const, userEvidence: [evidence] };
    const result = yield* service.sendToThread(scope, input);
    expect(result).toMatchObject({ threadId: childThreadId, delivery: "queued" });
    expect(sent[0]?.text).toBe(`Complete the authorized merge.\n\nUser instructions (verbatim)\n${JSON.stringify(evidence)}`);
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const source = resolveAttachmentPath({ attachmentsDir, attachment: file })!;
    yield* fs.writeFileString(source, "abc");
    const followup = { threadId: childThreadId, workerInputId: user.id, message: "Check the omitted screenshot.",
      attachmentNames: [file.name], mode: "queue" as const };
    for (const request of [followup, { ...followup, userEvidence: [evidence] }]) {
      expect((yield* service.sendToThread(scope, request)).delivery).toBe("queued");
      const copy = sent.at(-1)!.attachments[0]!;
      expect(copy.id).not.toBe(file.id);
      expect(yield* fs.readFileString(resolveAttachmentPath({ attachmentsDir, attachment: copy })!)).toBe("abc");
    }
    expect(sent[1]!.text).toBe(followup.message);
    expect(sent[2]!.text).toContain(evidence);
    const invalid = (args: Parameters<typeof service.sendToThread>[1]) => service.sendToThread(scope, args).pipe(Effect.flip);
    expect((yield* invalid({ ...followup, threadId: ThreadId.make("thread:other-worker") })).code).toBe("invalid_request");
    expect((yield* invalid({ ...followup, workerInputId: wakeId })).code).toBe("invalid_request");
    expect((yield* invalid({ ...input, userEvidence: ["Merge PR #42"] })).code).toBe("invalid_request");
    expect((yield* invalid({ ...input, threadId: ThreadId.make("thread:other-worker") })).code).toBe("invalid_request");
    currentTask = NodeId.make("node:new-assignment");
    expect((yield* invalid(input)).code).toBe("invalid_request");
    expect((yield* invalid(followup)).code).toBe("invalid_request");
    currentTask = taskId;
    currentInput = [wake, { ...user, id: MessageId.make("message:hold"), runId: wakeRunId, text: "Hold the merge.", attachments: [] }];
    expect((yield* invalid(input)).code).toBe("invalid_request");
    expect((yield* invalid(followup)).code).toBe("invalid_request");
    expect(sent).toHaveLength(3);
    expect(yield* fs.readDirectory(attachmentsDir)).toHaveLength(3);

    // A correction has its own task ID and wakes the bot a second time.
    const second = { ...wake, id: MessageId.make("message:second-wake"), runId: RunId.make("run:second-wake"),
      delegatedCompletion: { parentRunId: wakeRunId, generation: 1, taskIds: [secondTask.id] } };
    activeRun = { ...firstWake, id: second.runId, ordinal: 3, userMessageId: second.id };
    currentInput = [second, wake];
    currentTask = secondTask.id;
    expect((yield* service.sendToThread(scope, { ...followup, userEvidence: [evidence] })).delivery).toBe("queued");
    expect(sent[3]!.text).toContain(evidence);
    const copied = resolveAttachmentPath({ attachmentsDir, attachment: sent[3]!.attachments[0]! })!;
    expect(yield* fs.readFileString(copied)).toBe("abc");
    task.childThreadId = ThreadId.make("thread:unrelated");
    expect((yield* invalid(followup)).code).toBe("invalid_request");
    task.childThreadId = childThreadId;
    previousChild.delegatedTaskId = NodeId.make("node:unrelated");
    expect((yield* invalid(input)).code).toBe("invalid_request");
    previousChild.delegatedTaskId = undefined;
    wake.delegatedCompletion.parentRunId = second.runId;
    task.runId = second.runId;
    expect((yield* invalid(followup)).code).toBe("invalid_request");
    wake.delegatedCompletion.parentRunId = activeRunId;
    task.runId = activeRunId;
    currentInput.push({ ...user, id: MessageId.make("message:newer-hold"), runId: wakeRunId, text: "Hold.", attachments: [] });
    expect((yield* invalid(followup)).code).toBe("invalid_request");
    expect((yield* invalid(input)).code).toBe("invalid_request");
    expect(sent).toHaveLength(4);
    expect(yield* fs.readDirectory(attachmentsDir)).toHaveLength(4);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("forwards only the latest user files to an owned worker and protects accepted copies on retries", async () => {
  const botId = ThreadId.make("tot-project-bot:files");
  const bot = baseThread({ threadId: botId, title: "Project bot", instanceId: parentInstanceId, model: "gpt-5.4" });
  const worker = {
    ...baseThread({ threadId: childThreadId, title: "Worker", instanceId: parentInstanceId, model: "gpt-5.4" }),
    lineage: { parentThreadId: botId, relationshipToParent: "subagent", rootThreadId: botId },
    latestRunId: childRunId,
  };
  const original = MessageId.make("message:original");
  const steer = MessageId.make("message:steer");
  const file = { id: ChatAttachmentId.make(createAttachmentId(botId)!), name: "header.png",
    mimeType: "image/png", type: "image" as const, sizeBytes: 3 };
  const caption = "Review these attachments.";
  const user = { role: "user", createdBy: "user", runId: activeRunId };
  const records = { thread: bot, runs: [{ ...makeRun({ id: activeRunId, ordinal: 1, status: "running" }), userMessageId: original }],
    messages: [
      { ...user, id: steer, text: caption, attachments: [file] },
      { ...user, id: original, text: "Ship this.", attachments: [{ ...file, name: "old.png" }] },
    ],
    turnItems: [original, steer].map((messageId, ordinal) => ({ type: "user_message", messageId, ordinal })),
  };
  let accepted: ThreadManagementService.ThreadManagementSendInput | undefined;
  let replay = false;
  let reject = false;
  const storage = ServerConfig.layerTest(process.cwd(), { prefix: "tot-worker-files-" }).pipe(
    Layer.provideMerge(NodeServices.layer), Layer.provideMerge(ServerSettings.layerTest()));
  const layer = layerOrchestratorService.pipe(Layer.provideMerge(Layer.mergeAll(
    storage, NodeCrypto.layer,
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed((id === botId ? bot : worker) as unknown as OrchestrationV2ThreadShell),
      getThreadRecords: () => Effect.succeed(records as unknown as OrchestrationV2ThreadProjection),
      hasReceipt: () => Effect.succeed(replay),
      sendToThread: (input) => {
        if (reject) return Effect.fail(new OrchestratorCommandPreviouslyRejectedError({
          commandId: input.commandId, commandType: "message.dispatch", detail: "fixture rejection",
        }));
        accepted ??= input;
        return Effect.succeed({ message: accepted, run: { id: childRunId, status: "running" }, delivery: "steered" } as unknown as ThreadManagementService.ThreadManagementSendResult);
      },
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
    Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
    Layer.mock(ProjectService.ProjectService)({}),
    Layer.mock(SecretRequests.SecretRequests)({}),
  )));
  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const source = resolveAttachmentPath({ attachmentsDir, attachment: file })!;
    yield* fs.writeFileString(source, "abc");
    const scope = { ...makeScope(), thread: { ...makeScope().thread!, threadId: botId } };
    const input = { threadId: childThreadId, message: "Check the narrow header.", workerInputId: steer,
      userEvidence: [caption], attachmentNames: [file.name], clientRequestId: "files" };
    const send = (overrides = {}) => service.sendToThread(scope, { ...input, ...overrides });
    for (const invalid of [{ userEvidence: ["Ship this."] }, { workerInputId: original },
      { attachmentNames: ["old.png"] }, { workerDocumentUnavailable: true }])
      expect((yield* Effect.flip(send(invalid))).code).toBe("invalid_request");
    expect(accepted).toBeUndefined();
    reject = true;
    yield* Effect.flip(send());
    expect(yield* fs.readDirectory(attachmentsDir)).toHaveLength(1);
    reject = false;
    expect((yield* send()).delivery).toBe("steered");
    expect(accepted!.text).toBe(input.message);
    const copy = resolveAttachmentPath({ attachmentsDir, attachment: accepted!.attachments[0]! })!;
    expect(copy).not.toBe(source);
    expect(yield* fs.readFileString(copy)).toBe("abc");
    yield* send(); // Competing retry lost the race. Only the accepted copy survives.
    expect(yield* fs.readDirectory(attachmentsDir)).toHaveLength(2);
    yield* fs.remove(copy);
    expect(yield* fs.readFileString(source)).toBe("abc");
    const task = { taskId: "layout", title: "Review the header", project: "Fixture", workIds: [], threadIds: [] };
    for (const metadata of [
      `<tot-task-reference>${JSON.stringify(task)}</tot-task-reference>`,
      `<tot-task-references>${JSON.stringify([task, { ...task, taskId: "other" }])}</tot-task-references>`,
    ]) {
      for (const separator of ["\n\n", "\r\n\r\n"]) {
        const body = caption + separator + metadata;
        records.messages[0]!.text = body;
        for (const excerpt of [caption, body, metadata]) {
          accepted = undefined;
          yield* send({ attachmentNames: undefined, userEvidence: [excerpt] });
          expect((accepted! as ThreadManagementService.ThreadManagementSendInput).text).toBe(input.message);
        }
      }
      records.messages[0]!.text = "Do not publish.\n\n" + metadata;
      accepted = undefined;
      yield* send({ attachmentNames: undefined, userEvidence: [records.messages[0]!.text] });
      expect((accepted! as ThreadManagementService.ThreadManagementSendInput).text)
        .toBe(input.message + '\n\nUser instructions (verbatim)\n"Do not publish."');
    }
    const sender = ThreadId.make("tot-project-bot:sender");
    const quoted = ["Do not publish.", caption, "This is for Built by Pete."].join("\n\n");
    Object.assign(records.messages[0]!, {
      createdBy: "agent", creationSource: "server", senderThreadId: sender,
      context: { totProjectHandoff: {} }, text: quoted,
    });
    const redirect = { workerAssignmentSender: sender, userEvidence: [quoted] };
    expect((yield* Effect.flip(send())).code).toBe("invalid_request");
    expect((yield* Effect.flip(send({ ...redirect, workerAssignmentSender: "tot-project-bot:other" }))).code).toBe("invalid_request");
    expect((yield* Effect.flip(send({ ...redirect, userEvidence: ["Ship it."] }))).code).toBe("invalid_request");
    expect((yield* Effect.flip(send({ ...redirect, userEvidence: [quoted.replace(caption, "Ship it.")] }))).code)
      .toBe("invalid_request");
    accepted = undefined;
    yield* send({ ...redirect, clientRequestId: "redirect" });
    const delivered = accepted! as ThreadManagementService.ThreadManagementSendInput;
    expect(delivered.text).toBe(input.message +
      '\n\nUser instructions (verbatim)\n"Do not publish."\n"This is for Built by Pete."');
    const redirected = resolveAttachmentPath({ attachmentsDir, attachment: delivered.attachments[0]! })!;
    expect(yield* fs.readFileString(redirected)).toBe("abc");
    yield* fs.remove(redirected);
    yield* fs.remove(source);
    replay = true;
    expect((yield* send({ workerDocumentUnavailable: true })).delivery).toBe("steered");
    expect(yield* fs.readDirectory(attachmentsDir)).toHaveLength(0);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread prefers activity-run status over a newer cancelled queued run", async () => {
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [
      { ...makeRun({ id: activeRunId, ordinal: 1, status: "running" }), userMessageId: MessageId.make("message:active-request") },
      makeRun({ id: cancelledRunId, ordinal: 2, status: "cancelled" }),
    ],
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getNativeAttemptObservations: (threadId, runId) => {
            expect(threadId).toBe(parentThreadId);
            expect(runId).toBe(activeRunId);
            return Effect.succeed({ total: 1, items: [{
              itemId: TurnItemId.make("item:attempt"), source: "claude-result", action: "tool",
              outcome: "failed", observedAt: DateTime.formatIso(now), tool: "Read",
            }] });
          },
          getTimelinePage: () => Effect.succeed({ items: [], totalItems: 0, hasMore: false }),
          getThreadRecords: (threadId) =>
            threadId === parentThreadId
              ? Effect.succeed(projection)
              : Effect.die(`unexpected thread ${threadId}`),
          getThreadShell: (threadId) =>
            Effect.succeed(
              threadId === parentThreadId
                ? (projection.thread as unknown as OrchestrationV2ThreadShell)
                : null,
            ),
          getRunCount: (threadId) =>
            threadId === parentThreadId
              ? Effect.succeed(projection.runs.length)
              : Effect.die(`unexpected thread ${threadId}`),
          getProjectThreadRecords: (input) =>
            input.threadId === parentThreadId
              ? Effect.succeed(projection)
              : Effect.die(`unexpected thread ${input.threadId}`),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const result = yield* service.readThread(makeScope(), { threadId: parentThreadId });
    expect(result.thread.status).toBe("running");
    expect(result.thread.latestRunId).toBe(cancelledRunId);
    expect(result.thread.activeRunId).toBe(activeRunId);
    expect(result.nativeAttemptReceipts).toBeUndefined();
    const active = yield* service.readThread(makeScope(), { threadId: parentThreadId, attemptRunId: activeRunId });
    expect(active.nativeAttemptReceipts).toMatchObject({
      runId: activeRunId, requestMessageId: "message:active-request", total: 1,
      items: [{ itemId: "item:attempt", outcome: "failed", tool: "Read" }],
    });
    const foreign = yield* service.readThread(makeScope(), {
      threadId: parentThreadId, attemptRunId: RunId.make("run:foreign"),
    }).pipe(Effect.flip);
    expect(foreign.code).toBe("invalid_request");
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread prefers waiting activity status over a newer cancelled queued run", async () => {
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent waiting",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [
      makeRun({ id: activeRunId, ordinal: 1, status: "waiting" }),
      makeRun({ id: cancelledRunId, ordinal: 2, status: "cancelled" }),
    ],
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () => Effect.succeed({ items: [], totalItems: 0, hasMore: false }),
          getThreadRecords: (threadId) =>
            threadId === parentThreadId
              ? Effect.succeed(projection)
              : Effect.die(`unexpected thread ${threadId}`),
          getThreadShell: (threadId) =>
            Effect.succeed(
              threadId === parentThreadId
                ? (projection.thread as unknown as OrchestrationV2ThreadShell)
                : null,
            ),
          getRunCount: (threadId) =>
            threadId === parentThreadId
              ? Effect.succeed(projection.runs.length)
              : Effect.die(`unexpected thread ${threadId}`),
          getProjectThreadRecords: (input) =>
            input.threadId === parentThreadId
              ? Effect.succeed(projection)
              : Effect.die(`unexpected thread ${input.threadId}`),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const result = yield* service.readThread(makeScope(), { threadId: parentThreadId });
    expect(result.thread.status).toBe("waiting");
    expect(result.thread.activeRunId).toBe(activeRunId);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("taskStatus returns task.providerInstanceId rather than the driver kind", async () => {
  const parentProjection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [
      {
        id: taskId,
        threadId: parentThreadId,
        runId: activeRunId,
        parentNodeId: NodeId.make("node-parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: codexDriver,
        providerInstanceId: customCodexInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Inspect the custom instance.",
        title: null,
        model: "gpt-5.4",
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    ],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const childProjection = {
    thread: {
      ...baseThread({
        threadId: childThreadId,
        title: "Child",
        instanceId: customCodexInstanceId,
        model: "gpt-5.4",
      }),
      lineage: {
        parentThreadId,
        relationshipToParent: "subagent",
        rootThreadId: parentThreadId,
      },
      createdBy: "agent",
    },
    runs: [
      makeRun({
        id: childRunId,
        ordinal: 1,
        status: "running",
        instanceId: customCodexInstanceId,
      }),
    ],
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [
      {
        type: "subagent_spawn",
        sourceThreadId: parentThreadId,
        targetThreadId: childThreadId,
        targetRunId: childRunId,
      },
    ],
    subagents: [],
    providerThreads: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () => Effect.succeed({ items: [], totalItems: 0, hasMore: false }),
          getThreadRecords: (threadId) => {
            if (threadId === parentThreadId) return Effect.succeed(parentProjection);
            if (threadId === childThreadId) return Effect.succeed(childProjection);
            return Effect.die(`unexpected thread ${threadId}`);
          },
          getRunCount: (threadId) => {
            if (threadId === parentThreadId) return Effect.succeed(parentProjection.runs.length);
            if (threadId === childThreadId) return Effect.succeed(childProjection.runs.length);
            return Effect.die(`unexpected thread ${threadId}`);
          },
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const result = yield* service.taskStatus(makeScope(), taskId);
    expect(result.providerInstanceId).toBe(customCodexInstanceId);
    expect(result.providerInstanceId).not.toBe(ProviderInstanceId.make(String(codexDriver)));
    expect(result.status).toBe("running");
    expect(result.taskId).toBe(taskId);
    expect(result.childThreadId).toBe(childThreadId);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread and sendToThread reach threads in other projects", async () => {
  let parentShell: OrchestrationV2ThreadShell | null = null;
  let parentRuns: ReadonlyArray<unknown> = [
    makeRun({ id: RunId.make("run-parent-live"), ordinal: 1, status: "running" }),
  ];
  const foreignProjectId = ProjectId.make("project-mcp-orchestrator-foreign");
  const foreignThreadId = ThreadId.make("thread-mcp-orchestrator-foreign");
  const projectBotId = ThreadId.make("tot-project-bot:fixture");
  const parentProjection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    get runs() {
      return parentRuns;
    },
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const foreignProjection = (threadId: ThreadId) =>
    ({
      thread: {
        ...baseThread({
          threadId,
          title: "Foreign",
          instanceId: parentInstanceId,
          model: "gpt-5.4",
        }),
        projectId: foreignProjectId,
      },
      runs: [],
      visibleTurnItems: [
        {
          position: 0,
          visibility: "inherited",
          sourceThreadId: threadId,
          sourceItemId: "item-1",
          item: {
            id: "item-1",
            type: "assistant_message",
            messageId: "assistant-1",
            status: "completed",
            title: null,
            text: "Foreign thread said hello",
            createdAt: now,
            updatedAt: now,
          },
        },
      ],
      runtimeRequests: [],
      messages: [],
      contextTransfers: [],
      subagents: [],
      updatedAt: now,
    }) as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (threadId) => {
            if (threadId === parentThreadId) return Effect.succeed(parentProjection);
            if (threadId === foreignThreadId || threadId === projectBotId)
              return Effect.succeed(foreignProjection(threadId));
            return Effect.die(`unexpected thread ${threadId}`);
          },
          getThreadShell: (threadId) =>
            Effect.succeed(
              threadId === foreignThreadId || threadId === projectBotId
                ? (foreignProjection(threadId).thread as unknown as OrchestrationV2ThreadShell)
                : threadId === parentThreadId
                  ? parentShell
                  : null,
            ),
          getTimelinePage: (threadId, options) =>
            Effect.succeed({
              items: options.view === "worker-progress" ? [
                ...foreignProjection(threadId).visibleTurnItems,
                {
                  position: 1, visibility: "local" as const, sourceThreadId: threadId,
                  sourceItemId: TurnItemId.make("command-1"),
                  item: {
                    type: "command_execution" as const, id: TurnItemId.make("command-1"), threadId,
                    runId: null, ordinal: 1, status: "failed" as const, nodeId: null, nativeItemRef: null,
                    providerThreadId: null, providerTurnId: null, parentItemId: null,
                    title: "SECRET_TITLE", input: "cat .env --token SECRET_INPUT",
                    output: "SECRET_OUTPUT", exitCode: 1,
                    startedAt: now, completedAt: now, updatedAt: now,
                  },
                },
                {
                  position: 2, visibility: "local" as const, sourceThreadId: threadId,
                  sourceItemId: TurnItemId.make("safe-check"),
                  item: {
                    type: "command_execution" as const, id: TurnItemId.make("safe-check"), threadId,
                    runId: null, ordinal: 2, status: "failed" as const, nodeId: null, nativeItemRef: null,
                    providerThreadId: null, providerTurnId: null, parentItemId: null,
                    title: "SECRET_TITLE", input: "cargo test --locked", output: "tests failed\nAPI_TOKEN=fixture-private",
                    exitCode: 101, startedAt: now, completedAt: now, updatedAt: now,
                  },
                },
              ].filter((row) => !options.itemId || row.sourceItemId === options.itemId) : foreignProjection(threadId).visibleTurnItems,
              totalItems: 1,
              hasMore: false,
            }),
          getRunCount: (threadId) =>
            threadId === foreignThreadId || threadId === projectBotId
              ? Effect.succeed(foreignProjection(threadId).runs.length)
              : Effect.succeed(0),
          getProjectThreadRecords: (input) =>
            (input.threadId === foreignThreadId || input.threadId === projectBotId) &&
            input.projectId === foreignProjectId
              ? Effect.succeed(foreignProjection(input.threadId))
              : Effect.fail(
                  new ThreadManagementService.ThreadManagementThreadNotFoundError({
                    projectId: input.projectId,
                    threadId: input.threadId,
                  }),
                ),
          sendToThread: () =>
            Effect.succeed({
              run: { id: "run-foreign", status: "queued" },
              delivery: "started",
            } as unknown as ThreadManagementService.ThreadManagementSendResult),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () =>
            Effect.succeed({
              tasks: [
                {
                  id: "task-foreign",
                  projectId: foreignProjectId,
                  runtimeMode: "approval-required",
                  interactionMode: "default",
                } as never,
              ],
            }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const foreign = yield* service.readThread(makeScope(), { threadId: foreignThreadId });
    expect(foreign.thread.threadId).toBe(foreignThreadId);
    expect(foreign.thread.projectId).toBe(foreignProjectId);
    expect(foreign.items.map((item) => item.text)).toEqual(["Foreign thread said hello"]);
    const progress = yield* service.readThread(makeScope(), { threadId: foreignThreadId, view: "worker-progress" });
    expect(progress.items.map((item) => item.text)).toEqual(["Foreign thread said hello", "Exit code 1", "Exit code 101"]);
    expect(progress.items[1]).toMatchObject({
      title: "File read", workerProgress: true, status: "failed",
      workerContext: { preview: "cat .env --token [redacted]", inputHidden: true },
    });
    expect(JSON.stringify(progress)).not.toContain("SECRET_");
    expect(foreign.items.every((item) => item.workerContext === undefined)).toBe(true);
    expect(progress.items.every((item) => item.workerDetail === undefined)).toBe(true);
    const detail = {
      threadId: foreignThreadId, view: "worker-progress" as const, workerDetail: true as const,
      itemId: TurnItemId.make("safe-check"),
    };
    const denied = yield* service.readThread(makeScope(), detail).pipe(Effect.flip);
    expect(denied.code).toBe("invalid_request");
    const client = { ...makeScope(), thread: undefined };
    const exact = yield* service.readThread(client, detail);
    expect(exact.items).toHaveLength(1);
    expect(exact.items[0]?.workerDetail).toEqual({
      inputLabel: "Command", input: "cargo test --locked",
      label: "Output", state: "visible", text: "tests failed\nAPI_TOKEN=[redacted]", truncated: false, redacted: true,
    });
    const hidden = yield* service.readThread(client, { ...detail, itemId: TurnItemId.make("command-1") });
    expect(hidden.items[0]?.workerDetail).toEqual({
      inputLabel: "Command", input: "cat .env --token [redacted]", inputRedacted: true,
      label: "Output", state: "hidden",
    });
    const conversation = yield* service.readThread(makeScope(), {
      threadId: projectBotId, view: "worker-progress",
    }).pipe(Effect.flip);
    expect(conversation.code).toBe("invalid_request");

    const sent = yield* service.sendToThread(makeScope(), {
      threadId: foreignThreadId,
      message: "hi",
    });
    expect(sent.threadId).toBe(foreignThreadId);

    parentRuns = [];
    yield* service.readThread(makeScope(), { threadId: foreignThreadId });
    const stale = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "hi again" })
      .pipe(Effect.flip);
    expect(stale.code).toBe("parent_not_active");
    const staleInterrupt = yield* service
      .interruptThread(makeScope(), { threadId: foreignThreadId })
      .pipe(Effect.flip);
    expect(staleInterrupt.code).toBe("parent_not_active");

    const staleSchedule = yield* service
      .scheduleTask(makeScope(), {
        projectId: foreignProjectId,
        prompt: "check in later",
        schedule: { type: "interval", everyMs: 3_600_000 },
      })
      .pipe(Effect.flip);
    expect(staleSchedule.code).toBe("parent_not_active");
    const staleUpdate = yield* service
      .updateScheduledTask(makeScope(), {
        scheduledTaskId: ScheduledTaskId.make("task-foreign"),
        enabled: false,
      })
      .pipe(Effect.flip);
    expect(staleUpdate.code).toBe("parent_not_active");
    const staleDelete = yield* service
      .deleteScheduledTask(makeScope(), { scheduledTaskId: ScheduledTaskId.make("task-foreign") })
      .pipe(Effect.flip);
    expect(staleDelete.code).toBe("parent_not_active");

    // A background item keeps only its owning instance live, even after a switch.
    const backgroundTasks = [
      {
        taskId: "background-subagent",
        kind: "subagent" as const,
        providerInstanceId: parentInstanceId,
      },
    ];
    parentShell = {
      ...liveThreadShell(parentThreadId, { activeRunId: null }),
      pendingBackgroundTasks: backgroundTasks,
    };
    const backgroundSent = yield* service.sendToThread(makeScope(), {
      threadId: foreignThreadId,
      message: "background",
    });
    expect(backgroundSent.threadId).toBe(foreignThreadId);
    const delegate = yield* service
      .delegateTask(makeScope(), { task: "requires a run" })
      .pipe(Effect.flip);
    expect(delegate.code).toBe("parent_not_active");
    const create = yield* service
      .createThreads(makeScope(), { threads: [{ prompt: "requires a run" }] })
      .pipe(Effect.flip);
    expect(create.code).toBe("parent_not_active");
    const secret = yield* service
      .requestSecret(makeScope(), { label: "Secret", reason: "requires a run" })
      .pipe(Effect.flip);
    expect(secret.code).toBe("parent_not_active");

    parentShell = { ...parentShell, providerInstanceId: customCodexInstanceId };
    const switchedScope = {
      ...makeScope(),
      thread: { ...makeScope().thread!, providerInstanceId: customCodexInstanceId },
    };
    const switched = yield* service
      .sendToThread(switchedScope, { threadId: foreignThreadId, message: "wrong owner" })
      .pipe(Effect.flip);
    expect(switched.code).toBe("parent_not_active");
    const mismatched = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "stale provider" })
      .pipe(Effect.flip);
    expect(mismatched.code).toBe("parent_not_active");

    // A fresh active run wins over the earlier inactive projection and empty roster.
    parentShell = liveThreadShell(parentThreadId);
    const restarted = yield* service.sendToThread(makeScope(), {
      threadId: foreignThreadId,
      message: "new run",
    });
    expect(restarted.threadId).toBe(foreignThreadId);

    parentShell = {
      ...parentShell,
      activeRunId: null,
      pendingBackgroundTasks: backgroundTasks,
      archivedAt: now,
    };
    const archived = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "archived" })
      .pipe(Effect.flip);
    expect(archived.code).toBe("parent_not_active");

    parentShell = { ...parentShell, archivedAt: null, pendingBackgroundTasks: [] };
    const stopped = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "after stop" })
      .pipe(Effect.flip);
    expect(stopped.code).toBe("parent_not_active");
  }).pipe(Effect.provide(layer), Effect.runPromise);
});
