import test from "node:test";
import assert from "node:assert/strict";
import { personaSetupMessages } from "../../Panels/lib/persona-setup.ts";
const persona = { id: "fantasy", name: "Fantasy Manager", instructions: "Review the team." };
const create = {
  id: "create",
  type: "user_message",
  text: 'Manage my team\n<tot-act-as>{"create":true}</tot-act-as>',
};
const reply = (id: string, runId = "run") => ({
  id,
  type: "assistant_message",
  text: "A reply",
  runId,
});
const save = (output: unknown = { structuredContent: persona }) => ({
  id: "save",
  type: "dynamic_tool",
  toolName: "mcp__tot__tot_act_as",
  status: "completed",
  runId: "save-run",
  input: { action: "save", id: "fantasy" },
  output,
});

test("creation, clarification and a confirmed save update one stable setup flow", () => {
  const setup = personaSetupMessages([
    create,
    reply("question"),
    { id: "answer", type: "user_message", text: "Daily" },
    reply("question2"),
    save(),
    reply("saved", "save-run"),
    { id: "next", type: "user_message", text: "Run it" },
    reply("normal", "next-run"),
  ]);
  assert.equal(setup.size, 3);
  for (const state of setup.values()) {
    assert.equal(state.anchorId, "question");
    assert.equal(state.contentId, "saved");
    assert.equal(state.flowId, "create");
    assert.equal(state.phase, "saved");
    assert.equal(state.id, "fantasy");
    assert.equal(state.name, "Fantasy Manager");
  }
  assert.equal(setup.has("normal"), false);
});

test("unrelated routine requests and background replies never inherit setup", () => {
  const setup = personaSetupMessages([
    { ...create, runId: "setup-run" },
    reply("setup-question", "setup-run"),
    { id: "background", type: "user_message", createdBy: "agent", text: "A worker finished" },
    reply("background-reply", "background-run"),
    {
      id: "routine",
      type: "user_message",
      text: 'Set up a routine in two minutes\n<tot-act-as>{"available":[]}</tot-act-as>',
    },
    reply("routine-reply", "routine-run"),
    { id: "routine-again", type: "user_message", text: "Set up a routine in two minutes" },
    reply("second-reply", "another-run"),
  ]);
  assert.deepEqual([...setup.keys()], ["setup-question"]);
});

test("reply prose and mismatched output cannot manufacture a saved persona", () => {
  for (const output of [
    null,
    { isError: true, structuredContent: persona },
    { ...persona, id: "other" },
  ]) {
    const setup = personaSetupMessages([
      create,
      save(output),
      { ...reply("claim", "save-run"), text: "Fantasy Manager is saved." },
    ]);
    assert.notEqual(setup.get("claim")?.phase, "saved");
  }
  const failed = personaSetupMessages([
    create,
    { ...save(), status: "failed" },
    reply("failed", "save-run"),
  ]);
  assert.equal(failed.get("failed")?.phase, "failed");
});

test("ordinary chat and persona invocations do not get setup framing", () => {
  assert.equal(personaSetupMessages([reply("ordinary")]).size, 0);
  assert.equal(
    personaSetupMessages([
      create,
      { id: "invoke", type: "user_message", text: '<tot-act-as>{"invoke":"fantasy"}</tot-act-as>' },
      reply("called"),
    ]).size,
    0,
  );
});

test("natural creation requests decode serialized native save receipts", () => {
  const items = [
    {
      id: "natural",
      type: "user_message",
      text: "Can you create any persona related to coding?",
      runId: "create-run",
    },
    { ...reply("progress", "create-run"), streaming: true },
    {
      ...save(),
      runId: "create-run",
      input: JSON.stringify({ action: "save", id: persona.id }),
      output: JSON.stringify({ content: [{ type: "text", text: JSON.stringify(persona) }] }),
    },
    { ...reply("done", "create-run"), text: "Created Fantasy Manager", streaming: false },
  ];
  const state = personaSetupMessages(items).get("progress")!;
  assert.equal(state.anchorId, "progress");
  assert.equal(state.contentId, "done");
  assert.equal(state.phase, "saved");
});

test("draft review, save and immediate refinement retain the same setup identity", () => {
  const review = {
    ...reply("draft", "first"),
    streaming: false,
    text: "Review this persona draft before I save it. Confirm?",
  };
  const start = { ...create, runId: "first" };
  const initial = personaSetupMessages([start, review]).get("draft")!;
  assert.equal(initial.phase, "review");
  const items = [
    start,
    review,
    { id: "confirm", type: "user_message", text: "Yes, save it", runId: "save-run" },
    save(),
    reply("saved", "save-run"),
    { id: "refine", type: "user_message", text: "No, improve it please", runId: "refine-run" },
    { ...reply("updating", "refine-run"), streaming: true },
  ];
  const updating = personaSetupMessages(items).get("draft")!;
  assert.equal(updating.flowId, initial.flowId);
  assert.equal(updating.anchorId, initial.anchorId);
  assert.equal(updating.contentId, "updating");
  assert.equal(updating.phase, "creating");
  assert.equal(updating.updating, true);
});

test("current saved inventory verifies hidden save receipts only for the matching creation period", () => {
  const items = [
    { ...create, startedAt: "2026-11-11T10:00:00Z" },
    { ...reply("done"), streaming: false, text: "Created Fantasy Manager" },
  ];
  const recent = [{ ...persona, updatedAt: "2026-11-11T10:01:00Z" }];
  assert.equal(personaSetupMessages(items, recent).get("done")?.phase, "saved");
  assert.equal(
    personaSetupMessages(items, [{ ...recent[0]!, updatedAt: "2026-11-10T10:00:00Z" }]).get("done")
      ?.phase,
    "draft",
  );
  assert.equal(
    personaSetupMessages(items, [{ ...recent[0]!, name: "Other persona", id: "other" }]).get("done")
      ?.phase,
    "draft",
  );
  const update = [
    ...items,
    {
      id: "edit",
      type: "user_message",
      text: "Improve this persona",
      startedAt: "2026-11-11T11:00:00Z",
    },
    { ...reply("editing"), streaming: true, text: "I’ll improve Fantasy Manager." },
  ];
  assert.equal(
    personaSetupMessages(update, recent).get("editing")?.phase,
    "creating",
    "an older saved version does not mark an edit finished",
  );
});

test("independent creations and unrelated later updates cannot collapse together", () => {
  const setup = personaSetupMessages([
    create,
    reply("first"),
    save(),
    reply("first-saved", "save-run"),
    { id: "second", type: "user_message", text: "Create another persona for coding" },
    reply("second-draft"),
    { id: "weather", type: "user_message", text: "What is the weather today?" },
    reply("weather-answer"),
    { id: "unrelated-edit", type: "user_message", text: "Improve it" },
    reply("ordinary-edit"),
  ]);
  assert.equal(setup.get("first")?.flowId, "create");
  assert.equal(setup.get("second-draft")?.flowId, "second");
  assert.equal(setup.has("weather-answer"), false);
  assert.equal(setup.has("ordinary-edit"), false);
});
