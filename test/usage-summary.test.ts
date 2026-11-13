import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { recordProviderTurnUsage, usageSummary } from "../src/run-usage.ts";

const turn = (id: string, inputTokens: number, outputTokens: number) => ({
  id,
  turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", inputTokens, outputTokens },
});

test("usage separates Tot's conversation from workers and dates each turn once", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-usage-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.set("chat-session:main" as never, { id: "main", threadId: "tot-thread" } as never);
  recordProviderTurnUsage(
    store,
    { environmentId: "env", threadId: "tot-thread", runId: "r1" },
    turn("t1", 100, 10),
  );
  recordProviderTurnUsage(
    store,
    { environmentId: "env", threadId: "worker-thread", runId: "r2" },
    turn("t2", 1000, 50),
  );
  const revision = store.readRevision;
  recordProviderTurnUsage(
    store,
    { environmentId: "env", threadId: "tot-thread", runId: "r1" },
    turn("t1", 100, 10),
  );
  assert.equal(
    store.readRevision,
    revision,
    "a repeated turn keeps its first date and writes nothing",
  );
  // A turn saved before dates were recorded counts only in allTime.
  store.set(
    "run-usage:old" as never,
    { threadId: "worker-thread", status: "complete", inputTokens: 7, outputTokens: 1 } as never,
  );
  const summary = usageSummary(store);
  assert.deepEqual(summary.last24Hours.tot, {
    turns: 1,
    inputTokens: 100,
    outputTokens: 10,
    incompleteTurns: 0,
  });
  assert.deepEqual(summary.last24Hours.workers, {
    turns: 1,
    inputTokens: 1000,
    outputTokens: 50,
    incompleteTurns: 0,
  });
  assert.equal(summary.allTime.workers.inputTokens, 1007);
  assert.equal(summary.undatedTurns, 1);
  assert.equal(usageSummary(store, Date.now() + 2 * 24 * 3600e3).last24Hours.tot.turns, 0);
});
