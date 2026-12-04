import test from "node:test";
import assert from "node:assert/strict";
import {
  selectedEffortLabel,
  withEffortChoice,
  withResolvedEffort,
  workerReasoning,
} from "../src/shared/reasoning-effort.ts";
import { workerIdentity } from "../src/work-summary.ts";

const sol = {
  id: "gpt-6.2-sol",
  label: "GPT-6.2 Sol",
  options: [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select" as const,
      currentValue: "medium",
      options: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", isDefault: true },
        { id: "xhigh", label: "Extra high" },
      ],
    },
    { id: "fastMode", label: "Fast", type: "boolean" as const },
  ],
};

test("an omitted effort resolves to the saved choice, then the advertised default", () => {
  assert.deepEqual(withResolvedEffort([], sol), [{ id: "reasoningEffort", value: "medium" }]);
  assert.deepEqual(withResolvedEffort([], sol, { reasoningEffort: "xhigh" }), [
    { id: "reasoningEffort", value: "xhigh" },
  ]);
  // An unsupported saved value never reaches T3.
  assert.deepEqual(withResolvedEffort([], sol, { reasoningEffort: "ultra" }), [
    { id: "reasoningEffort", value: "medium" },
  ]);
});

test("an explicit effort is kept and models without effort are unchanged", () => {
  assert.deepEqual(
    withResolvedEffort([{ id: "reasoningEffort", value: "low" }], sol, {
      reasoningEffort: "xhigh",
    }),
    [{ id: "reasoningEffort", value: "low" }],
  );
  assert.deepEqual(withResolvedEffort([{ id: "fastMode", value: true }], { options: [] }), [
    { id: "fastMode", value: true },
  ]);
});

test("new worker selections prefer High to the advertised lower default", () => {
  const model = {
    options: [
      {
        ...sol.options[0]!,
        options: [
          { id: "high", label: "High" },
          { id: "low", isDefault: true },
        ],
        currentValue: "low",
      },
    ],
  };
  assert.deepEqual(withResolvedEffort([], model), [{ id: "reasoningEffort", value: "high" }]);
  assert.deepEqual(withResolvedEffort({ reasoningEffort: "low" }, model), [
    { id: "reasoningEffort", value: "low" },
  ]);
});

test("Tot reports a known effort and distinguishes an unrecorded historic one", () => {
  const providers = [
    { providerInstanceId: "codex", driverKind: "codex", displayName: "Codex", models: [sol] },
  ] as never;
  const known = workerIdentity(
    {
      threadId: "t1",
      modelSelection: {
        instanceId: "codex",
        model: "gpt-6.2-sol",
        options: [{ id: "reasoningEffort", value: "xhigh" }],
      },
    },
    new Map(),
    providers,
  );
  assert.deepEqual(known.reasoning, { effort: "xhigh", label: "Extra high" });
  // An older worker record kept no options and its receipt recorded none.
  const historic = workerIdentity(
    { threadId: "t2", modelSelection: { instanceId: "codex", model: "gpt-6.2-sol" } },
    new Map([["t2", { instanceId: "codex", model: "gpt-6.2-sol", options: [] }]]),
    providers,
  );
  assert.deepEqual(historic.reasoning, { effort: null, label: "Effort unknown" });
  assert.equal(workerReasoning([], { options: [] }), undefined);
});

test("the thread header uses concrete recorded effort and never labels missing data as a default", () => {
  assert.equal(selectedEffortLabel([{ id: "reasoningEffort", value: "xhigh" }], sol), "Extra high");
  assert.equal(selectedEffortLabel([{ id: "reasoningEffort", value: "medium" }], sol), "Medium");
  assert.equal(selectedEffortLabel([], sol), "Not recorded");
  assert.equal(selectedEffortLabel([], { options: [] }), undefined);
});

test("choosing effort updates only that model option", () => {
  assert.deepEqual(
    withEffortChoice({ reasoningEffort: "medium", fastMode: true }, "reasoningEffort", "xhigh"),
    [
      { id: "fastMode", value: true },
      { id: "reasoningEffort", value: "xhigh" },
    ],
  );
});


test("ACP thought-level selections are recognized and keep the provider label", () => {
  const neon = { options: [
    { id: "thought_level", type: "select", label: "Thinking level", options: [{ id: "medium", label: "Medium" }] },
  ] };
  const options = [{ id: "thought_level", value: "medium" }];
  assert.equal(selectedEffortLabel(options, neon), "Medium");
  assert.deepEqual(workerReasoning(options), { effort: "medium", label: "medium" });
});
