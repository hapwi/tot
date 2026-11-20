import test from "node:test";
import assert from "node:assert/strict";
import { withResolvedEffort, workerReasoning } from "../src/shared/reasoning-effort.ts";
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
