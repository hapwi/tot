import test from "node:test";
import assert from "node:assert/strict";
import { check, parseCases, type EvalCase } from "../evals/coordinator/checks.ts";
import { coordinatorContext, loadCases } from "../evals/coordinator/run.ts";

const sample: EvalCase = {
  id: "sample",
  kind: "bad",
  experience: "A sample mistake.",
  messages: [{ role: "user", content: "Do the thing and tell me how fees work." }],
  expect: {
    calls: ["tot_prepare_brief"],
    callsOneOf: ["tot_outcome", "tot_task_update"],
    callsMustNot: ["delegate_task"],
    maxCalls: 3,
    maxCallsPerTool: 1,
    argsMust: { tot_prepare_brief: ["questions"] },
    textMust: ["fee"],
    textMustNot: ["^\\s*on it\\.?\\s*$"],
  },
};

test("a transcript passes only when every expectation holds, and each failure is named", () => {
  assert.deepEqual(
    check(sample, {
      calls: [
        { name: "tot_prepare_brief", input: { questions: ["How do fees work?"] } },
        { name: "tot_outcome", input: {} },
      ],
      text: "Started the change. Fees: admins can waive but not reduce them.",
    }),
    [],
  );
  assert.deepEqual(
    check(sample, {
      calls: [
        { name: "tot_prepare_brief", input: { questions: [] } },
        { name: "tot_prepare_brief", input: {} },
        { name: "delegate_task", input: {} },
        { name: "worker_t3_thread_send", input: {} },
      ],
      text: "On it.",
    }),
    [
      "expected a call to one of tot_outcome, tot_task_update",
      "must not call delegate_task",
      "made 4 tool calls, at most 3 allowed",
      "called tot_prepare_brief 2 times, at most 1 allowed",
      "expected tot_prepare_brief with questions",
      "reply must match /fee/i",
      "reply must not match /^\\s*on it\\.?\\s*$/i",
    ],
  );
});

test("cases that could not be replayed are rejected with their location", () => {
  assert.throws(() => parseCases("{nope", "x.ndjson"), /x\.ndjson:1: not valid JSON/);
  const bad = (change: Partial<EvalCase>) => JSON.stringify({ ...sample, ...change });
  assert.throws(() => parseCases(bad({ id: "Not Kebab" })), /kebab-case/);
  assert.throws(() => parseCases(bad({ kind: "other" as never })), /kind/);
  assert.throws(
    () => parseCases(bad({ messages: [{ role: "assistant", content: "hi" }] })),
    /end with a user message/,
  );
  assert.throws(() => parseCases(bad({ expect: { textMust: ["("] } })), /Invalid regular expression/);
  assert.equal(parseCases(`// comment\n\n${bad({})}\n`).length, 1);
});

test("the eval replays the production instructions and every tool its cases name", () => {
  const context = coordinatorContext();
  assert.match(context.system, /^Identity\. You are the user's persistent Tot Bot/);
  const names = new Set(context.tools.map((tool) => tool.name));
  assert.equal(names.size, context.tools.length, "tool names are unique");
  for (const tool of context.tools) assert.equal(tool.input_schema.type, "object", tool.name);
  const cases = loadCases();
  assert.ok(cases.length >= 5);
  for (const item of cases) {
    const named = [
      ...(item.expect.calls ?? []),
      ...(item.expect.callsOneOf ?? []),
      ...(item.expect.callsMustNot ?? []),
      ...Object.keys(item.expect.argsMust ?? {}),
      ...Object.keys(item.mocks ?? {}),
    ];
    for (const name of named) assert.ok(names.has(name), `${item.id} names unknown tool ${name}`);
  }
});
