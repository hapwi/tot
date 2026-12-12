import { test } from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../src/chat/context-usage.ts";
import type { ChatOutput5 } from "../src/shared/chat-contracts.ts";

const projection = {
  thread: { activeProviderThreadId: "active" },
  providerThreads: [{ id: "active" }, { id: "other" }],
  providerTurns: [
    { providerThreadId: "other", ordinal: 7, tokenUsage: { usedTokens: 999 } },
    { providerThreadId: "active", nodeId: "node", ordinal: 3, tokenUsage: {
      usedTokens: 100, maxTokens: 200, inputTokens: 80, cachedInputTokens: 40,
      reasoningOutputTokens: 10, updatedAt: "2026-02-03", private: "secret" } },
    { providerThreadId: "active", ordinal: 1, tokenUsage: { usedTokens: 170, updatedAt: "2026-01-01" } },
  ],
  messages: [{ nodeId: "node", text: "secret!!", createdAt: "2026-02-02" }],
  turnItems: [
    { type: "compaction", providerThreadId: "active", status: "completed", completedAt: "2026-02-01" },
    { type: "command_execution", providerThreadId: "active", input: "secret", startedAt: "2026-01-01" },
    { type: "dynamic_tool", providerThreadId: "active", input: { private: "secret" }, startedAt: "2026-02-02" },
  ],
} as unknown as ChatOutput5;

test("context reports preserve measured totals and omit private material and previous contexts", () => {
  const report = contextUsage(projection);
  assert.deepEqual(report.turns.map(t => t.used), [170, 100]);
  assert.deepEqual([report.used, report.limit, report.input, report.cached], [100, 200, 80, 40]);
  assert.deepEqual(report.categories.map(c => c.label), ["Unattributed", "Thinking", "Tools", "Messages"]);
  assert.equal(report.categories.reduce((sum, c) => sum + c.tokens, 0), 100);
  assert.ok(!JSON.stringify(report).includes("secret"));
});

test("unknown readings remain absent and estimates fit a small reported window", () => {
  const empty = { ...projection, providerTurns: [] };
  assert.deepEqual(contextUsage(empty), { used: null, cached: null, input: null, limit: null, turns: [], categories: [] });
  const tiny = contextUsage({ ...projection, messages: [{ ...projection.messages[0]!, text: "a".repeat(2000) }] });
  assert.equal(tiny.categories.reduce((sum, c) => sum + c.tokens, 0), 100);
});

import { totCompactAt } from "../backend/apps/server/src/totContextBudget.ts";

test("native compaction reserves headroom and respects explicit settings and valid windows", () => {
  assert.equal(totCompactAt(200_000, undefined, true), 170_000);
  assert.equal(totCompactAt(262_000, null), 222_700);
  for (const setting of [0, 100_000]) assert.equal(totCompactAt(200_000, setting), undefined);
  for (const value of [null, NaN, 0, 100_000, 2_000_000])
    assert.equal(totCompactAt(value, undefined, true), undefined);
});
