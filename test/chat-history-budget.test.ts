import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { prepareConnectBackend } from "../scripts/prepare-connect-benchmark.ts";
import { nativeProjection } from "./fixtures/native-projection.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";

const root = resolve(import.meta.dirname, "..");
mkdirSync(join(root, "out"), { recursive: true });
const directory = prepareConnectBackend(
  join(mkdtempSync(join(root, "out/history-budget-test-")), "source"),
  true,
);
const paging = await import(
  pathToFileURL(join(directory, "apps/server/src/orchestration-v2/threadHistoryPaging.ts")).href
);
type Row = ChatProjection["visibleTurnItems"][number];
function row(index: number, type = "command_execution", output = "output"): Row {
  const item = {
    id: `item:${index}`,
    threadId: "thread",
    runId: "run",
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: index + 1,
    status: "completed",
    startedAt: "2026-10-20T00:00:00Z",
    completedAt: "2026-10-20T00:00:00Z",
    updatedAt: "2026-10-20T00:00:00Z",
    type,
    input: "command",
    output,
    exitCode: 0,
    ...(type === "user_message"
      ? {
          createdBy: "user",
          inputIntent: "turn_start",
          text: "request",
          messageId: `message:${index}`,
          attachments: [],
        }
      : {}),
    ...(type.startsWith("run_interrupt") ? { message: type } : {}),
  } as Row["item"];
  return {
    position: index,
    visibility: "local",
    sourceThreadId: "thread",
    sourceItemId: String(item.id),
    item,
  };
}

test("a long user turn opens with 75 rows and every earlier row remains reachable in order", () => {
  const rows = Array.from({ length: 902 }, (_, index) =>
    row(index, index === 0 ? "user_message" : undefined),
  );
  const projection = nativeProjection({
    turnItems: rows.map((row) => row.item),
    visibleTurnItems: rows,
  });
  const bounded = paging.buildBoundedThreadProjection({ projection, snapshotSequence: 7 });
  assert.equal(bounded.projection.visibleTurnItems.length, 75);
  assert.equal(bounded.hasMoreHistory, true);
  let cursor = bounded.historyCursor;
  let recovered = bounded.projection.visibleTurnItems;
  const cursors = new Set();
  while (cursor) {
    assert.ok(!cursors.has(cursor));
    cursors.add(cursor);
    const page = paging.selectHistoryPageFromCursor({ items: rows, cursor, snapshotSequence: 7 });
    assert.ok(page.items.length > 0);
    recovered = [...page.items, ...recovered];
    cursor = page.nextCursor;
  }
  assert.deepEqual(
    recovered.map((row: Row) => row.sourceItemId),
    rows.map((row) => row.sourceItemId),
  );
  assert.equal(new Set(recovered.map((row: Row) => row.sourceItemId)).size, rows.length);
});

test("ordinary turns stay whole, bytes bound user turns, and oversized rows cannot stop paging", () => {
  const rows = Array.from({ length: 30 }, (_, index) =>
    row(index, index === 0 ? "user_message" : undefined),
  );
  assert.equal(
    paging.selectRecentTimelineWindow({ items: rows, snapshotSequence: 7 }).items.length,
    rows.length,
  );
  const large = rows.map((row) => ({ ...row, item: { ...row.item, output: "x".repeat(1000) } }));
  const window = paging.selectRecentTimelineWindow({
    items: large,
    snapshotSequence: 7,
    policy: { maxUserTurns: 10, maxItems: 75, maxTurnItems: 500, maxEncodedBytes: 5000 },
  });
  assert.ok(window.items.length < large.length);
  assert.ok(
    window.items.reduce(
      (bytes: number, row: Row) => bytes + Buffer.byteLength(JSON.stringify(row)),
      0,
    ) <= 5000,
  );
  const oversize = [...rows, row(30, "command_execution", "x".repeat(2 * 1024 * 1024))];
  const page = paging.selectRecentTimelineWindow({ items: oversize, snapshotSequence: 7 });
  assert.equal(page.items.length, 1);
  assert.equal(page.hasMoreHistory, true);
  assert.ok(
    paging.selectHistoryPageFromCursor({
      items: oversize,
      cursor: page.nextCursor,
      snapshotSequence: 7,
    }).items.length > 0,
  );
});

test("a bounded interrupt result retains its off-window request and inherited row identity", () => {
  const rows = [
    row(0, "run_interrupt_request"),
    ...Array.from({ length: 100 }, (_, index) => row(index + 1)),
    row(101, "run_interrupt_result"),
  ];
  rows[1] = { ...rows[1], visibility: "inherited", sourceThreadId: "parent" };
  const projection = nativeProjection({
    turnItems: rows.filter((row) => row.visibility === "local").map((row) => row.item),
    visibleTurnItems: rows,
  });
  const bounded = paging.buildBoundedThreadProjection({ projection, snapshotSequence: 7 });
  assert.ok(bounded.projection.turnItems.some((item: Row["item"]) => item.id === "item:0"));
  assert.equal(bounded.projection.visibleTurnItems.at(-1).sourceItemId, "item:101");
  const page = paging.selectHistoryPageFromCursor({
    items: rows,
    cursor: bounded.historyCursor,
    snapshotSequence: 7,
  });
  assert.ok(
    page.items.some((row: Row) => row.sourceThreadId === "parent" && row.sourceItemId === "item:1"),
  );
});
