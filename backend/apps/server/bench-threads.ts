/**
 * Repeatable Focus Area 3 (Backend SQLite Projection & Replay) benchmark.
 * Uses isolated temporary SQLite databases only.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SqlitePersistence from "./src/persistence/Sqlite.ts";
import * as ProjectionStore from "./src/orchestration-v2/ProjectionStore.ts";
import { buildBoundedThreadStreamSnapshot } from "./src/orchestration-v2/ThreadStream.ts";
import {
  applyToProjection,
  emptyProjection,
} from "./src/orchestration-v2/ProjectionLogic.ts";

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    medianMs: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(3)),
    p95Ms: Number(sorted[Math.floor(sorted.length * 0.95)]!.toFixed(3)),
    minMs: Number(sorted[0]!.toFixed(3)),
    maxMs: Number(sorted.at(-1)!.toFixed(3)),
  };
}

const tempRoot = await mkdtemp(join(tmpdir(), "tot-bench-threads-backend-"));
try {
  const dbPath = join(tempRoot, "statev2.sqlite");
  const sqliteLayer = SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));
  const storeLayer = Layer.mergeAll(
    ProjectionStore.layer.pipe(Layer.provideMerge(sqliteLayer)),
    sqliteLayer,
  );

  const projectId = ProjectId.make("project-bench");
  const providerInstanceId = ProviderInstanceId.make("codex");
  const modelSelection: ModelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };
  const longThreadId = ThreadId.make("thread-long");
  const siblingCount = 199;
  const turns = 40;
  const toolsPerTurn = 48; // 40 * (1 user + 48 tools + 1 assistant) = 2,000 rows

  const report = await Effect.runPromise(
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
      const ts = (offsetMs: number) => DateTime.makeUnsafe(baseMs + offsetMs);

      for (let s = 0; s < siblingCount; s++) {
        const tid = ThreadId.make(`thread-sibling-${s}`);
        const now = ts(s * 1000);
        yield* projectionStore.apply({
          id: EventId.make(`ev:sib:${s}:create`),
          type: "thread.created",
          threadId: tid,
          occurredAt: now,
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: tid,
            projectId,
            title: `Sibling thread ${s}`,
            providerInstanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: "main",
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: tid },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            deletedAt: null,
            settledOverride: null,
            settledAt: s < 170 ? now : null,
            lastVisitedAt: now,
          },
        });
      }

      const longCreatedAt = ts(siblingCount * 1000);
      yield* projectionStore.apply({
        id: EventId.make("ev:long:create"),
        type: "thread.created",
        threadId: longThreadId,
        occurredAt: longCreatedAt,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: longThreadId,
          projectId,
          title: "Long conversation benchmark thread",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "main",
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: longThreadId },
          forkedFrom: null,
          createdAt: longCreatedAt,
          updatedAt: longCreatedAt,
          archivedAt: null,
          deletedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: longCreatedAt,
        },
      });

      const replayEvents: OrchestrationV2DomainEvent[] = [];
      let ordinal = 0;
      for (let turn = 0; turn < turns; turn++) {
        const runId = RunId.make(`run-${turn}`);
        const userMsgId = MessageId.make(`msg-user-${turn}`);
        const asstMsgId = MessageId.make(`msg-asst-${turn}`);
        const turnAt = ts(500_000 + turn * 60_000);

        yield* projectionStore.apply({
          id: EventId.make(`ev:run:${turn}`),
          type: "run.created",
          threadId: longThreadId,
          runId,
          occurredAt: turnAt,
          payload: {
            id: runId,
            threadId: longThreadId,
            ordinal: turn + 1,
            providerInstanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: userMsgId,
            rootNodeId: NodeId.make(`node-root-${turn}`),
            activeAttemptId: null,
            status: "completed",
            requestedAt: turnAt,
            startedAt: turnAt,
            completedAt: ts(500_000 + turn * 60_000 + 50_000),
            checkpointId: null,
            contextHandoffId: null,
          },
        });

        const userItem: OrchestrationV2TurnItem = {
          id: TurnItemId.make(`item-u-${turn}`),
          type: "user_message",
          threadId: longThreadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ++ordinal,
          status: "completed",
          title: `Turn ${turn}`,
          messageId: userMsgId,
          text: `User prompt for turn ${turn}: ` + "Please inspect and improve performance. ".repeat(6),
          createdBy: "user",
          creationSource: "web",
          attachments: [],
          inputIntent: "turn_start",
          startedAt: turnAt,
          completedAt: turnAt,
          updatedAt: turnAt,
        };
        yield* projectionStore.apply({
          id: EventId.make(`ev:umsg:${turn}`),
          type: "message.updated",
          threadId: longThreadId,
          runId,
          occurredAt: turnAt,
          payload: {
            id: userMsgId,
            threadId: longThreadId,
            runId,
            nodeId: null,
            createdBy: "user",
            creationSource: "web",
            role: "user",
            text: userItem.text,
            streaming: false,
            attachments: [],
            createdAt: turnAt,
            updatedAt: turnAt,
          },
        });
        yield* projectionStore.apply({
          id: EventId.make(`ev:uitem:${turn}`),
          type: "turn-item.updated",
          threadId: longThreadId,
          runId,
          occurredAt: turnAt,
          payload: userItem,
        });

        for (let k = 0; k < toolsPerTurn; k++) {
          const itemAt = ts(500_000 + turn * 60_000 + (k + 1) * 500);
          const toolItem: OrchestrationV2TurnItem = {
            id: TurnItemId.make(`item-cmd-${turn}-${k}`),
            type: "command_execution",
            threadId: longThreadId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: ++ordinal,
            status: "completed",
            title: `Command ${turn}-${k}`,
            input: `rg -n "pattern" src/module-${k}.ts`,
            output: `Command output ${turn}-${k}\n` + "line of tool output text here\n".repeat(60),
            exitCode: 0,
            startedAt: itemAt,
            completedAt: itemAt,
            updatedAt: itemAt,
          };
          const ev: OrchestrationV2DomainEvent = {
            id: EventId.make(`ev:cmd:${turn}:${k}`),
            type: "turn-item.updated",
            threadId: longThreadId,
            runId,
            occurredAt: itemAt,
            payload: toolItem,
          };
          yield* projectionStore.apply(ev);
          if (replayEvents.length < 500) replayEvents.push(ev);
        }

        const doneAt = ts(500_000 + turn * 60_000 + 50_000);
        const asstItem: OrchestrationV2TurnItem = {
          id: TurnItemId.make(`item-a-${turn}`),
          type: "assistant_message",
          threadId: longThreadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ++ordinal,
          status: "completed",
          title: `Reply ${turn}`,
          messageId: asstMsgId,
          text: `Assistant answer for turn ${turn}.\n\n` + "**Summary**: Measured and verified. ".repeat(18),
          streaming: false,
          attachments: [],
          startedAt: doneAt,
          completedAt: doneAt,
          updatedAt: doneAt,
        };
        yield* projectionStore.apply({
          id: EventId.make(`ev:amsg:${turn}`),
          type: "message.updated",
          threadId: longThreadId,
          runId,
          occurredAt: doneAt,
          payload: {
            id: asstMsgId,
            threadId: longThreadId,
            runId,
            nodeId: null,
            createdBy: "user",
            creationSource: "web",
            role: "assistant",
            text: asstItem.text,
            streaming: false,
            attachments: [],
            createdAt: doneAt,
            updatedAt: doneAt,
          },
        });
        yield* projectionStore.apply({
          id: EventId.make(`ev:aitem:${turn}`),
          type: "turn-item.updated",
          threadId: longThreadId,
          runId,
          occurredAt: doneAt,
          payload: asstItem,
        });
      }

      // 1. Bounded snapshot (opening long thread — exact production path: SQL window + wire projection)
      const boundedSamples: number[] = [];
      let boundedCursor: string | null = null;
      for (let i = 0; i < 15; i++) {
        const t0 = performance.now();
        const raw = yield* projectionStore.getThreadSnapshotWindow(longThreadId, {
          rowLimit: 75,
          userTurnLimit: 10,
        });
        const snap = buildBoundedThreadStreamSnapshot({
          snapshotSequence: raw.snapshotSequence,
          projection: raw.projection,
          acceptCompactTurnItems: true,
        });
        const dt = performance.now() - t0;
        assert.ok(snap.projection.visibleTurnItems.length > 0);
        if (snap.historyCursor) boundedCursor = snap.historyCursor;
        if (i >= 2) boundedSamples.push(dt);
      }

      // 2. Scroll back 5 older history pages via getThreadHistoryPage
      assert.ok(boundedCursor, "expected historyCursor for 2000-row thread");
      const historyPageSamples: number[] = [];
      for (let i = 0; i < 12; i++) {
        let cursor: string | null = boundedCursor;
        const t0 = performance.now();
        for (let page = 0; page < 5 && cursor; page++) {
          const res = yield* projectionStore.getThreadHistoryPage(longThreadId, cursor);
          assert.ok(res.items.length > 0);
          cursor = res.nextCursor;
        }
        const dt = performance.now() - t0;
        if (i >= 2) historyPageSamples.push(dt);
      }

      // 3. Timeline page (recent + 5 scroll-back pages via getTimelinePage)
      const timelineRecentSamples: number[] = [];
      const timelineScroll5Samples: number[] = [];
      for (let i = 0; i < 15; i++) {
        const t0 = performance.now();
        const recent = yield* projectionStore.getTimelinePage(longThreadId, {
          recent: true,
          limit: 50,
          view: "activity",
        });
        const tRecent = performance.now() - t0;
        assert.equal(recent.items.length, 50);

        const t1 = performance.now();
        let before = recent.items[0]!.position;
        for (let p = 0; p < 5; p++) {
          const older = yield* projectionStore.getTimelinePage(longThreadId, {
            recent: true,
            beforePosition: before,
            limit: 50,
            view: "activity",
          });
          assert.ok(older.items.length > 0, `expected older items before ${before}`);
          before = older.items[0]!.position;
        }
        const tScroll = performance.now() - t1;
        if (i >= 2) {
          timelineRecentSamples.push(tRecent);
          timelineScroll5Samples.push(tScroll);
        }
      }

      // 4. Full thread projection
      const fullProjSamples: number[] = [];
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now();
        const proj = yield* projectionStore.getThreadProjection(longThreadId);
        const dt = performance.now() - t0;
        assert.equal(proj.visibleTurnItems.length, turns * (toolsPerTurn + 2));
        if (i >= 2) fullProjSamples.push(dt);
      }

      // 5. Shell snapshot across 200 threads
      const shellSamples: number[] = [];
      for (let i = 0; i < 15; i++) {
        const t0 = performance.now();
        const shell = yield* projectionStore.getShellSnapshot();
        const dt = performance.now() - t0;
        assert.equal(shell.threads.length, siblingCount + 1);
        if (i >= 2) shellSamples.push(dt);
      }

      // 6. Streaming ingest: 500 incremental message.updated + turn-item.updated deltas into SQLite
      const streamRunId = RunId.make("run-stream");
      const streamMsgId = MessageId.make("msg-stream");
      const streamItemId = TurnItemId.make("item-stream");
      const streamStartAt = ts(9_000_000);
      yield* projectionStore.apply({
        id: EventId.make("ev:stream:run"),
        type: "run.created",
        threadId: longThreadId,
        runId: streamRunId,
        occurredAt: streamStartAt,
        payload: {
          id: streamRunId,
          threadId: longThreadId,
          ordinal: turns + 1,
          providerInstanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make("msg-user-stream"),
          rootNodeId: NodeId.make("node-root-stream"),
          activeAttemptId: null,
          status: "running",
          requestedAt: streamStartAt,
          startedAt: streamStartAt,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      const tStream0 = performance.now();
      let streamedText = "";
      for (let d = 0; d < 250; d++) {
        streamedText += `token_${d} `;
        const dAt = ts(9_000_000 + d * 10);
        yield* projectionStore.apply({
          id: EventId.make(`ev:stream:m:${d}`),
          type: "message.updated",
          threadId: longThreadId,
          runId: streamRunId,
          occurredAt: dAt,
          payload: {
            id: streamMsgId,
            threadId: longThreadId,
            runId: streamRunId,
            nodeId: null,
            createdBy: "user",
            creationSource: "web",
            role: "assistant",
            text: streamedText,
            streaming: d < 249,
            attachments: [],
            createdAt: streamStartAt,
            updatedAt: dAt,
          },
        });
        yield* projectionStore.apply({
          id: EventId.make(`ev:stream:i:${d}`),
          type: "turn-item.updated",
          threadId: longThreadId,
          runId: streamRunId,
          occurredAt: dAt,
          payload: {
            id: streamItemId,
            type: "assistant_message",
            threadId: longThreadId,
            runId: streamRunId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: ordinal + 1,
            status: d < 249 ? "running" : "completed",
            title: "Streaming reply",
            messageId: streamMsgId,
            text: streamedText,
            streaming: d < 249,
            attachments: [],
            startedAt: streamStartAt,
            completedAt: d < 249 ? null : dAt,
            updatedAt: dAt,
          },
        });
      }
      const streamIngest500Ms = performance.now() - tStream0;

      // 7. In-memory projection replay of 500 events (applyToProjection)
      const replaySamples: number[] = [];
      const baseProj = emptyProjection({
        createdBy: "user",
        creationSource: "web",
        id: longThreadId,
        projectId,
        title: "Replay bench",
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "main",
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: longThreadId },
        forkedFrom: null,
        createdAt: longCreatedAt,
        updatedAt: longCreatedAt,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: longCreatedAt,
      });
      for (let i = 0; i < 15; i++) {
        const t0 = performance.now();
        let proj = baseProj;
        for (const ev of replayEvents) {
          proj = applyToProjection(proj, ev);
        }
        const dt = performance.now() - t0;
        assert.equal(proj.turnItems.length, replayEvents.length);
        if (i >= 2) replaySamples.push(dt);
      }

      return {
        sqlBoundedSnapshot: stats(boundedSamples),
        sqlHistoryPage5: stats(historyPageSamples),
        sqlTimelineRecent: stats(timelineRecentSamples),
        sqlTimelineScroll5: stats(timelineScroll5Samples),
        sqlFullProjection: stats(fullProjSamples),
        sqlShellSnapshot200: stats(shellSamples),
        sqlStreamIngest500Ms: Number(streamIngest500Ms.toFixed(2)),
        memoryReplay500: stats(replaySamples),
      };
    }).pipe(Effect.provide(storeLayer)),
  );
  process.stdout.write(`__BENCH_JSON__${JSON.stringify(report)}\n`);
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
