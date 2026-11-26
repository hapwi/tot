import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type ModelSelection,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ProviderTurnStartServiceTestkit from "./ProviderTurnStartService.testkit.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { totFactProof } from "../totFact.ts";

const layerPlatformTest = Layer.merge(
  NodeServices.layer,
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-orchestration-v2-delegated-completion-",
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const layerVcsDriverRegistryTest = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(layerServerConfig),
  Layer.provide(layerPlatformTest),
);

const layerCheckpointStoreTest = CheckpointStore.layer.pipe(
  Layer.provide(layerVcsDriverRegistryTest),
);

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by delegated completion tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test",
  },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerTestProviderInstanceRegistry = Layer.succeed(
  ProviderInstanceRegistry.ProviderInstanceRegistry,
  {
    getInstance: (instanceId) =>
      Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
    listInstances: Effect.succeed([providerInstance]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  },
);

const layerTest = Layer.mergeAll(RuntimeLayer.layer, RuntimeLayer.layerEventSink).pipe(
  Layer.provideMerge(RuntimeLayer.layerProjectService),
  Layer.provide(
    Layer.mock(WorkspacePaths.WorkspacePaths)({
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
    }),
  ),
  Layer.provide(ProviderTurnStartServiceTestkit.layer),
  Layer.provide(
    Layer.succeed(ProjectEnrichmentService.ProjectEnrichmentService, {
      peek: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      request: () => Effect.void,
      getAvailable: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      invalidate: () => Effect.void,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(layerCheckpointStoreTest),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(layerTestProviderInstanceRegistry),
  Layer.provide(layerPlatformTest),
);

const secret = "k".repeat(43);
const secretFile = join(mkdtempSync(join(tmpdir(), "tot-fact-key-")), "gateway");
writeFileSync(secretFile, secret);
process.env.TOT_CHAT_GATEWAY_SECRET_FILE = secretFile;

const seedThread = (threadId: ThreadId, projectId: ProjectId) =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* projects.create({
      commandId: CommandId.make(`command:project:${threadId}`),
      projectId,
      title: "Tot facts",
      workspaceRoot: `/workspace/${projectId}`,
    });
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:create:${threadId}`),
      threadId,
      projectId,
      title: "Tot facts",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
  });

const fact = (threadId: ThreadId, id: string, text: string, signed = text) => ({
  type: "tot.fact.record" as const,
  commandId: CommandId.make(`command:fact:${id}:${text.length}`),
  threadId,
  messageId: MessageId.make(`message:fact:${id}`),
  text,
  proof: totFactProof({ threadId, messageId: `message:fact:${id}`, text: signed }, secret),
});

it.layer(layerTest)("Tot facts", (it) => {
  it.effect("the signature matches the one Tot's service computes", () =>
    Effect.sync(() => {
      assert.strictEqual(
        totFactProof(
          { threadId: "thread-vector", messageId: "message-vector", text: "Worker finished." },
          "k".repeat(43),
        ),
        "MpN6l5IB_AV0PbwQSuhDX5q9RBJH_EDFvxEDzyZ5REw",
      );
    }),
  );

  it.effect("a signed visual reference projects once without copying tool input or starting a run", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("tot-fact-visual");
      yield* seedThread(threadId, ProjectId.make("tot-fact-visual-project"));
      const visual = {
        attachmentId: "tot-persona-source-e306b2a7-39cd-4409-a22a-513ea05589c9-html",
        title: "ATS picks",
        height: 113,
        heights: [[320, 113], [728, 113]],
      };
      const claim = { ...fact(threadId, "visual", "[[act-as:reviewer]]"), visual };
      const signed = { ...claim, proof: totFactProof(claim, secret) };
      const invalid = yield* orchestrator.dispatch({
        ...signed,
        commandId: CommandId.make("command:fact:visual:forged"),
        visual: { ...visual, title: "Altered" },
      }).pipe(Effect.result);
      assert.strictEqual(invalid._tag, "Failure");
      yield* orchestrator.dispatch(signed);
      yield* orchestrator.dispatch({ ...signed, commandId: CommandId.make("command:fact:visual:retry") });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.strictEqual(projection.messages.length, 0);
      assert.strictEqual(projection.runs.length, 0);
      assert.strictEqual(projection.visibleTurnItems.length, 1);
      const item = projection.visibleTurnItems[0]!.item;
      assert.strictEqual(item.type, "dynamic_tool");
      if (item.type !== "dynamic_tool") return;
      assert.strictEqual(item.toolName, "html_render");
      assert.strictEqual(item.input, null);
      assert.deepStrictEqual(item.output, { htmlRender: visual });
    }),
  );

  it.effect("a signed fact becomes one visible assistant message without starting a run", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("tot-fact-idle");
      yield* seedThread(threadId, ProjectId.make("tot-fact-idle-project"));
      yield* orchestrator.dispatch(fact(threadId, "a", "Worker finished. Checks passed."));
      yield* orchestrator.dispatch({
        ...fact(threadId, "a", "Worker finished. Checks passed."),
        commandId: CommandId.make("command:fact:a:retry"),
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepStrictEqual(
        projection.messages.map((message) => [
          message.id,
          message.role,
          message.runId,
          message.text,
        ]),
        [["message:fact:a", "assistant", null, "Worker finished. Checks passed."]],
      );
      const items = projection.turnItems.filter((item) => item.type === "assistant_message");
      assert.strictEqual(items.length, 1);
      assert.strictEqual(items[0]!.runId, null);
      assert.strictEqual(projection.runs.length, 0);
      assert.deepStrictEqual(
        projection.visibleTurnItems.map((row) => [row.visibility, row.item.type]),
        [["local", "assistant_message"]],
      );
    }),
  );

  it.effect("a persona reply keeps signed context without starting a coordinator run", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("tot-fact-reply-context");
      yield* seedThread(threadId, ProjectId.make("tot-fact-reply-context-project"));
      const context = {
        version: 1 as const,
        records: [
          {
            version: 1,
            contextId: "reply-original",
            kind: "tot-reply",
            label: "Reply",
            payload: {
              environmentId: "native",
              threadId,
              messageId: "original",
              runId: null,
              quote: "Original response",
            },
          },
        ],
      };
      const command = {
        ...fact(threadId, "reply", "Make this shorter"),
        role: "user" as const,
        context,
      };
      const proof = totFactProof(command, secret);
      const forged = yield* Effect.flip(
        orchestrator.dispatch({ ...command, context: { version: 1, records: [] }, proof }),
      );
      assert.ok(forged !== undefined);
      assert.strictEqual((yield* orchestrator.getThreadProjection(threadId)).messages.length, 0);
      yield* orchestrator.dispatch({
        ...command,
        proof,
        commandId: CommandId.make("command:fact:reply:valid"),
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepStrictEqual(projection.messages[0]?.context, context);
      assert.strictEqual(projection.messages[0]?.role, "user");
      assert.strictEqual(projection.runs.length, 0);
    }),
  );

  it.effect(
    "signed attachments ride on the message and its turn item, and any change is rejected",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("tot-fact-proof");
        yield* seedThread(threadId, ProjectId.make("tot-fact-proof-project"));
        const attachments = [
          {
            type: "image" as const,
            id: "tot-fact-proof-0123456789abcdef0123456789abcdef",
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 12,
          },
        ];
        const signed = (list: typeof attachments, text = "Proof") => ({
          type: "tot.fact.record" as const,
          commandId: CommandId.make(`command:proof:${list.length}:${list[0]?.id ?? "none"}`),
          threadId,
          messageId: MessageId.make("message:proof"),
          text,
          attachments: list,
          proof: totFactProof({ threadId, messageId: "message:proof", text, attachments }, secret),
        });
        const forged = yield* Effect.flip(
          orchestrator.dispatch(signed([{ ...attachments[0]!, id: "tot-fact-proof-other" }])),
        );
        assert.ok(forged !== undefined);
        assert.strictEqual((yield* orchestrator.getThreadProjection(threadId)).messages.length, 0);
        yield* orchestrator.dispatch(signed(attachments));
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.deepStrictEqual(
          projection.messages.map((message) => message.attachments.map((a) => a.id)),
          [[attachments[0]!.id]],
        );
        const item = projection.turnItems.find((entry) => entry.type === "assistant_message");
        assert.strictEqual(
          item?.type === "assistant_message" ? item.attachments?.[0]?.name : null,
          "shot.png",
        );
      }),
  );

  it.effect("an unsigned or altered fact is rejected and records nothing", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("tot-fact-forged");
      yield* seedThread(threadId, ProjectId.make("tot-fact-forged-project"));
      const failure = yield* Effect.flip(
        orchestrator.dispatch(fact(threadId, "b", "Forged completion.", "Original text.")),
      );
      assert.ok(failure !== undefined);
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.strictEqual(projection.messages.length, 0);
      assert.strictEqual(projection.turnItems.length, 0);
    }),
  );

  it.effect("a fact lands beside a live run without changing it", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("tot-fact-live");
      const runId = RunId.make("tot-fact-live-run");
      const rootNodeId = NodeId.make("tot-fact-live-root");
      const providerThreadId = ProviderThreadId.make("provider-thread:tot-fact-live");
      yield* seedThread(threadId, ProjectId.make("tot-fact-live-project"));
      yield* sink.write({
        commandId: CommandId.make("command:seed-live"),
        events: [
          {
            id: EventId.make("event:live-provider-thread"),
            type: "provider-thread.updated",
            threadId,
            driver,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId: null,
              appThreadId: threadId,
              ownerNodeId: rootNodeId,
              nativeThreadRef: { driver, nativeId: "native:tot-fact-live", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "active",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("event:live-run"),
            type: "run.updated",
            threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              id: runId,
              threadId,
              ordinal: 1,
              providerInstanceId: modelSelection.instanceId,
              modelSelection,
              providerThreadId,
              userMessageId: MessageId.make("message:live-user"),
              rootNodeId,
              activeAttemptId: null,
              status: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
        ],
      });
      yield* orchestrator.dispatch(fact(threadId, "c", "A worker finished while you were busy."));
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepStrictEqual(
        projection.runs.map((run) => [run.id, run.status]),
        [[runId, "running"]],
      );
      assert.strictEqual(projection.messages.length, 1);
      assert.strictEqual(projection.visibleTurnItems.length, 1);
    }),
  );

  it.effect("a fact with an image sorts after sparse provider items and stays in the window", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("tot-fact-sparse");
      const runId = RunId.make("tot-fact-sparse-run");
      const rootNodeId = NodeId.make("tot-fact-sparse-root");
      const providerThreadId = ProviderThreadId.make("provider-thread:tot-fact-sparse");
      yield* seedThread(threadId, ProjectId.make("tot-fact-sparse-project"));
      yield* sink.write({
        commandId: CommandId.make("command:seed-sparse"),
        events: [
          {
            id: EventId.make("event:sparse-provider-thread"),
            type: "provider-thread.updated",
            threadId,
            driver,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId: null,
              appThreadId: threadId,
              ownerNodeId: rootNodeId,
              nativeThreadRef: { driver, nativeId: "native:tot-fact-sparse", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "active",
              firstRunOrdinal: 584,
              lastRunOrdinal: 584,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("event:sparse-run"),
            type: "run.updated",
            threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              id: runId,
              threadId,
              ordinal: 584,
              providerInstanceId: modelSelection.instanceId,
              modelSelection,
              providerThreadId,
              userMessageId: MessageId.make("message:sparse-user"),
              rootNodeId,
              activeAttemptId: null,
              status: "completed",
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: EventId.make("event:sparse-provider-message"),
            type: "message.updated",
            threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              createdBy: "agent",
              creationSource: "server",
              id: MessageId.make("message:sparse-provider"),
              threadId,
              runId,
              nodeId: rootNodeId,
              role: "assistant",
              text: "Provider answer.",
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("event:sparse-provider-item"),
            type: "turn-item.updated",
            threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("item:sparse-provider"),
              threadId,
              runId,
              nodeId: rootNodeId,
              providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 584_000_001,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "assistant_message",
              messageId: MessageId.make("message:sparse-provider"),
              text: "Provider answer.",
              streaming: false,
            },
          },
        ],
      });
      const attachments = [
        {
          type: "image" as const,
          id: "tot-fact-sparse-0123456789abcdef0123456789abcdef",
          name: "teaser.png",
          mimeType: "image/png",
          sizeBytes: 1767178,
        },
      ];
      const image = {
        type: "tot.fact.record" as const,
        commandId: CommandId.make("command:fact:sparse-image"),
        threadId,
        messageId: MessageId.make("message:fact:sparse-image"),
        text: "The teaser image.",
        attachments,
        proof: totFactProof(
          {
            threadId,
            messageId: "message:fact:sparse-image",
            text: "The teaser image.",
            attachments,
          },
          secret,
        ),
      };
      yield* orchestrator.dispatch(image);
      yield* orchestrator.dispatch({
        ...image,
        commandId: CommandId.make("command:fact:sparse-image:replay"),
      });
      const snapshot = yield* orchestrator.getThreadSnapshotWindow(threadId, {
        rowLimit: 77,
        userTurnLimit: 10,
      });
      const factItems = snapshot.projection.visibleTurnItems.filter(
        (row) => row.item.type === "assistant_message" && row.item.runId === null,
      );
      assert.strictEqual(factItems.length, 1);
      assert.ok(factItems[0]!.item.ordinal > 584_000_000);
      assert.deepStrictEqual(
        snapshot.projection.visibleTurnItems.map((row) => row.item.id),
        [TurnItemId.make("item:sparse-provider"), factItems[0]!.item.id],
      );
      const stored = snapshot.projection.messages.find((m) => m.id === image.messageId);
      assert.deepStrictEqual(
        stored?.attachments.map((a) => a.id),
        [attachments[0]!.id],
      );
      const full = yield* orchestrator.getThreadProjection(threadId);
      assert.deepStrictEqual(
        full.runs.map((run) => run.id),
        [runId],
      );
      assert.strictEqual(full.turnItems.filter((item) => item.type === "user_message").length, 0);
    }),
  );
});
