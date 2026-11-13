import test from "node:test";
import assert from "node:assert/strict";
import { harnessTiming, harnessLatency } from "../src/chat/harness-performance.ts";

test("timing records stage metadata only and preserves results, errors and opt-out", async (t) => {
  const previous = process.env.TOT_HARNESS_PERFORMANCE;
  const logs: string[] = [];
  t.after(() => {
    if (previous === undefined) delete process.env.TOT_HARNESS_PERFORMANCE;
    else process.env.TOT_HARNESS_PERFORMANCE = previous;
  });
  t.mock.method(console, "info", (message: string) => {
    logs.push(message);
  });
  delete process.env.TOT_HARNESS_PERFORMANCE;
  const result = { structuredContent: { private: "never log this" } };
  assert.equal(await harnessTiming("catalog_fetch", async () => result), result);
  assert.equal(logs.length, 0);
  process.env.TOT_HARNESS_PERFORMANCE = "1";
  assert.equal(await harnessTiming("catalog_fetch", async () => result), result);
  await assert.rejects(
    harnessTiming("request_reconciliation", async () => {
      throw Error("private failure detail");
    }),
    /private failure/,
  );
  harnessLatency("first_reply", 12.345);
  assert.deepEqual(
    logs.map((line) => JSON.parse(line).outcome),
    ["success", "error", "success"],
  );
  for (const line of logs)
    assert.deepEqual(Object.keys(JSON.parse(line)), ["metric", "phase", "outcome", "durationMs"]);
  assert.ok(!logs.join("").includes("private"));
});
