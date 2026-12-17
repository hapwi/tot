import { test } from "node:test";
import assert from "node:assert/strict";
import { closeSync, openSync, writeSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextReport, contextUsage } from "../src/chat/context-usage.ts";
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

test("fallback handles partial projection items and only counts retained messages once", () => {
  const sample = { ...projection, messages: [], turnItems: [
    ...projection.turnItems,
    { type: "compaction", providerThreadId: "active", status: "completed", completedAt: {} },
    ...[undefined, undefined, "id", "id"].map(messageId => ({
      type: "user_message", providerThreadId: "active", startedAt: "2026-02-02", messageId, text: "test", context: null,
    })),
  ] } as unknown as ChatOutput5;
  assert.equal(contextUsage(sample).categories.find(c => c.label === "Messages")?.tokens, 3);
  assert.deepEqual(contextUsage(sample, true).categories, []);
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

test("Context uses only the active, matching Codex history through the measured event", async t => {
  const home = mkdtempSync(join(tmpdir(), "tot-context-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const date = "2026-02-03T12:00:00Z";
  const hex = Date.parse(date).toString(16).padStart(12, "0");
  const id = hex.slice(0, 8) + "-" + hex.slice(8) + "-7000-8000-000000000001";
  const dir = join(home, "sessions", "2026", "02", "03");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "rollout-2026-02-03T12-00-00-" + id + ".jsonl");
  const usage = { usedTokens: 100, inputTokens: 85, outputTokens: 15, cachedInputTokens: 40,
    reasoningOutputTokens: 5, updatedAt: date };
  const resolved: string[] = [];
  const profiles = { contextHome: async (id: string) => {
    resolved.push(id);
    return id === "work" ? home : undefined;
  } };
  const active = { ...projection, providerThreads: [{ id: "active", driver: "codex", providerInstanceId: "work",
    nativeThreadRef: { driver: "codex", strength: "strong", nativeId: id } }],
    providerTurns: [{ providerThreadId: "active", ordinal: 5264, tokenUsage: usage,
      nativeTurnRef: { driver: "codex", strength: "strong", nativeId: "current" } }] } as unknown as ChatOutput5;
  const item = (payload: object) => ({ type: "response_item", payload });
  const measure = { type: "event_msg", timestamp: date, payload: { type: "token_count", info: {
    last_token_usage: { total_tokens: 100, input_tokens: 85, cached_input_tokens: 40, output_tokens: 15, reasoning_output_tokens: 5 },
    total_token_usage: { total_tokens: 700 } } } };
  const base = "secret rules";
  const meta = { type: "session_meta", payload: { id, base_instructions: { text: base } } };
  const turn = { type: "turn_context", payload: { turn_id: "current" } };
  const events = [
    meta, turn, item({ type: "additional_tools", tools: [{ name: "secret" }] }),
    item({ type: "function_call", name: "apply_patch", arguments: "secret".repeat(500) }),
    { type: "compacted", payload: { replacement_history: [
      { type: "message", role: "developer", content: [{ text: base }, { text: "<skills_instructions>secret" }] },
      { type: "message", role: "user", content: [{ text: "secret!!" }] },
    ] } },
    item({ type: "function_call", name: "exec_command", arguments: "test", call_id: "id" }),
    item({ type: "function_call_output", call_id: "id", output: "secret!!" }),
    item({ type: "reasoning", encrypted_content: "secret".repeat(1000) }),
    measure, item({ type: "function_call", name: "apply_patch", arguments: "secret".repeat(500) }),
  ];
  const write = () => writeFileSync(path, events.map(e => JSON.stringify(e)).join("\n"));
  write();
  const report = await contextReport(active, profiles);
  assert.deepEqual(resolved, ["work"]);
  const sizes = Object.fromEntries(report.categories.map(c => [c.label, c.tokens]));
  assert.equal(sizes.System, 3);
  assert.equal(sizes.Shell, 3);
  assert.equal(sizes.Messages, 2);
  assert.equal(sizes.Thinking, 5);
  assert.ok(sizes["Tool catalog"] && sizes.Skills && sizes.Unattributed);
  assert.ok(!sizes.Files && !JSON.stringify(report).includes("secret"));
  assert.equal(report.categories.reduce((n, c) => n + c.tokens, 0), 100);
  const tools = (name: string, description: string) => item({ type: "additional_tools",
    tools: [{ name: "mcp__tot", tools: [{ name, description }] }] });
  events.splice(events.indexOf(measure), 0,
    tools("tot_browser_open", "secret".repeat(100)),
    tools("tot_project_read", "secret"),
    tools("tot_browser_open", "secret"),
    item({ type: "function_call", name: "tot_project_read", arguments: "secret", call_id: "read" }),
    item({ type: "function_call_output", output: "secret".repeat(2), call_id: "read" }));
  write();
  const updated = await contextReport(active, profiles);
  const catalog = updated.categories.find(c => c.label === "Tool catalog")!;
  assert.equal(catalog.details?.find(part => part.label === "Browser")?.count, 1);
  assert.equal(catalog.details?.find(part => part.label === "Projects")?.count, 1);
  assert.equal(catalog.details?.reduce((sum, part) => sum + part.tokens, 0), catalog.tokens);
  assert.deepEqual(updated.categories.find(c => c.label === "Tools")?.details?.map(p => [p.label, p.count]), [["Projects", 1]]);
  assert.doesNotMatch(JSON.stringify(updated), /secret|tot_project_read|tot_browser_open/);
  const fallback = contextUsage(active);
  events.splice(events.indexOf(measure), 0,
    item({ type: "tool_search_call", arguments: { query: "secret" } }),
    item({ type: "tool_search_output", tools: [{ name: "secret_tool", description: "secret" }] }),
    item({ type: "web_search_call", action: { query: "secret" } }));
  write();
  const searched = await contextReport(active, profiles);
  const detail = searched.categories.flatMap(c => c.details ?? []);
  assert.equal(detail.find(d => d.label === "Provider tools")?.count, 2);
  assert.ok(detail.some(d => d.label === "Tool discovery") && detail.some(d => d.label === "Web searches"));
  assert.doesNotMatch(JSON.stringify(searched), /secret|current|work/);
  for (const unavailable of [async () => { throw new Error("secret"); }, async () => undefined])
    assert.deepEqual(await contextReport(active, { contextHome: unavailable }), fallback);
  turn.payload.turn_id = "different";
  write();
  assert.deepEqual(await contextReport(active, profiles), fallback);
  turn.payload.turn_id = "current";
  // A sparse discarded prefix represents a long-running project. Only the
  // latest valid replacement window and its matching reading may contribute.
  const large = (sessionId: string) => {
    const fd = openSync(path, "w");
    try {
      writeSync(fd, JSON.stringify({ ...meta, payload: { ...meta.payload, id: sessionId } }) + "\n");
      const compacted = { timestamp: date, ordinal: 12, type: "compacted",
        payload: { replacement_history: [
          { type: "message", role: "user", content: [{ text: "secret!!" }] },
        ] } };
      const tail = [compacted, measure, { ...compacted, timestamp: "2026-02-04T12:00:00Z" }];
      writeSync(fd, "\n" + tail.map(e => JSON.stringify(e)).join("\n"), 65 * 1024 * 1024);
    } finally {
      closeSync(fd);
    }
  };
  large(id);
  const replay = await contextReport(active, profiles);
  assert.equal(replay.categories.find(c => c.label === "Messages")?.tokens, 2);
  assert.equal(replay.categories.find(c => c.label === "System")?.tokens, 3);
  assert.doesNotMatch(JSON.stringify(replay), /secret/);
  large("other");
  assert.deepEqual(await contextReport(active, profiles), fallback);
  for (const change of [() => { meta.payload.id = "different"; },
    () => { meta.payload.id = id; measure.timestamp = "2026-02-04T12:00:00Z"; },
    () => { measure.timestamp = date; measure.payload.info.last_token_usage.input_tokens = 84; }]) {
    change();
    write();
    assert.deepEqual(await contextReport(active, profiles), fallback);
  }
});

test("total-only windows keep the provider total separate from visible transcript estimates", async () => {
  const sample = { ...projection, providerThreads: [{ id: "active", driver: "antigravity",
    contextUsage: { usedTokens: 23611, maxTokens: 1048576 } }], providerTurns: [], turnItems: [],
    messages: [{ role: "user", text: "x".repeat(56), createdAt: "2026-02-01" }] } as unknown as ChatOutput5;
  let reads = 0;
  const report = await contextReport(sample, { contextHome: async () => { reads++; throw new Error(); } });
  assert.equal(reads, 0);
  assert.equal(report.used, 23611);
  assert.deepEqual(report.categories.map(c => [c.label, c.tokens]), [["Unattributed", 23597], ["Messages", 14]]);
  assert.deepEqual([report.input, report.cached, report.turns], [null, null, []]);
});
