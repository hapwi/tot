import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultWorkerSelection,
  requestedModelSelection,
  savedProjectModel,
} from "../src/chat/requested-provider.ts";

const catalog = {
  providers: [
    {
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      enabled: true,
      models: [
        { slug: "gpt-6.2-sol" },
        { slug: "gpt-6.1-terra", name: "GPT-6.1 Terra" },
        { slug: "gpt-6-astra", isDefault: true },
      ],
    },
    {
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      displayName: "Claude",
      enabled: true,
      models: [
        { slug: "claude-opus-5-5", isDefault: true },
        { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      ],
    },
    {
      instanceId: "grok",
      driver: "grok",
      displayName: "Grok",
      enabled: true,
      models: [{ slug: "grok-4.7", isDefault: true }, { slug: "grok-4.6" }],
    },
    { instanceId: "cursor", driver: "cursor", displayName: "Cursor", enabled: false, models: [] },
  ],
};
const store = { get: (key: string) => (key === "chat-catalog" ? catalog : undefined) } as never;

test("a request naming one provider picks it, and a named model", () => {
  assert.deepEqual(
    requestedModelSelection(store, "the cards ui needs work. as claude to fix the ui please"),
    { instanceId: "claudeAgent", model: "claude-opus-5-5" },
  );
  assert.deepEqual(requestedModelSelection(store, "have grok try this with grok-4.6"), {
    instanceId: "grok",
    model: "grok-4.6",
  });
  assert.deepEqual(
    requestedModelSelection(store, "why did you stop opus from continuing this redesign"),
    {
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
    },
  );
  assert.deepEqual(requestedModelSelection(store, "keep Sonnet working on the redesign"), {
    instanceId: "claudeAgent",
    model: "claude-sonnet-5-5",
  });
  assert.deepEqual(requestedModelSelection(store, "use claude sonnet 5.5 for this"), {
    instanceId: "claudeAgent",
    model: "claude-sonnet-5-5",
  });
});

test("no pick without a clear single provider request", () => {
  assert.equal(requestedModelSelection(store, "dont use opus"), null);
  assert.deepEqual(requestedModelSelection(store, "nvm dont use opus use 6.2 sol on high"), {
    instanceId: "codex",
    model: "gpt-6.2-sol",
  });
  assert.equal(requestedModelSelection(store, "fix the login page"), null);
  assert.equal(requestedModelSelection(store, "compare how claude and codex would do it"), null);
  assert.equal(requestedModelSelection(store, "the claude api returns 500 on /chat"), null);
  assert.equal(requestedModelSelection(store, "ask cursor to do it"), null);
});

test("project launches resolve the saved default against the worker catalog", () => {
  const previous = {
    providerId: "codex",
    modelId: "gpt-6.1-sol",
    options: { reasoningEffort: "high" },
  };
  let fact: { value: string } | undefined = {
    value:
      "Use GPT-6.2 Sol as the default model for project work instead of GPT-6.1, unless the user specifies otherwise.",
  };
  const saved = {
    statement: () => ({ get: () => fact }),
    get: () => previous,
  } as unknown as Parameters<typeof savedProjectModel>[0];
  const providers = [
    {
      providerInstanceId: "codex",
      models: [
        { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
        {
          id: "gpt-6.2-sol",
          label: "GPT-6.2 Sol",
          options: [{ id: "reasoningEffort", type: "select", options: [{ id: "high" }] }],
        },
      ],
    },
  ] as Parameters<typeof savedProjectModel>[1];
  assert.deepEqual(savedProjectModel(saved, providers), {
    instanceId: "codex",
    model: "gpt-6.2-sol",
    options: [{ id: "reasoningEffort", value: "high" }],
  });
  assert.throws(() => savedProjectModel(saved, []), /saved project-work model/);
  fact = undefined;
  assert.equal(savedProjectModel(saved, providers), null);
});

test("new project workers prefer available Sol while keeping explicit choices and the unavailable fallback", () => {
  const saved = {
    get: (key: string) =>
      key === "chat-catalog" ? catalog : { providerId: "codex", modelId: "gpt-6.1-terra" },
    statement: () => ({ get: () => undefined }),
  } as unknown as Parameters<typeof defaultWorkerSelection>[0];
  const codex = {
    providerInstanceId: "codex",
    driverKind: "codex",
    canRunChildTask: true,
    models: [{ id: "gpt-6.2-sol" }, { id: "gpt-6.1-terra" }],
  };
  const providers = [codex] as Parameters<typeof defaultWorkerSelection>[2];
  assert.equal(defaultWorkerSelection(saved, "Fix the dialog.", providers)?.model, "gpt-6.2-sol");
  assert.equal(
    defaultWorkerSelection(saved, "Use GPT-6.1 Terra for this.", providers)?.model,
    "gpt-6.1-terra",
  );
  providers[0] = { ...providers[0], canRunChildTask: false };
  assert.equal(defaultWorkerSelection(saved, "Fix the dialog.", providers)?.model, "gpt-6.1-terra");
});
