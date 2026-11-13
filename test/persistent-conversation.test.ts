import assert from "node:assert/strict";
import test from "node:test";
import { persistentConversationError } from "../backend/apps/server/src/totConversationPolicy.ts";

test("browser creation is rejected at the RPC boundary", () => {
  for (const method of [
    "projects.createNew",
    "projects.ensureScratch",
    "projects.mutate",
    "sourceControl.cloneRepository",
    "agentSessions.import",
    "server.importAcpRegistrySession",
    "orchestration.launchThread",
    "orchestration.sendToThread",
  ]) {
    assert.match(persistentConversationError(method, {}) ?? "", /one persistent conversation/);
  }
  for (const type of [
    "thread.create",
    "thread.fork",
    "thread.archive",
    "thread.delete",
    "provider-session.detach",
    "project.create",
    "delegated_task.request",
  ]) {
    assert.ok(
      persistentConversationError("orchestration.dispatchCommand", {
        type,
        threadId: "tot-chat:existing",
      }),
    );
  }
});

test("the saved conversation keeps its native composer, queue and input controls", () => {
  for (const type of [
    "message.dispatch",
    "run.interrupt",
    "thread.model-selection.set",
    "thread.runtime-mode.set",
    "queued-run.cancel",
    "queued-run.edit",
    "queued-message.promote-to-steer",
    "queue.resume",
  ]) {
    assert.equal(
      persistentConversationError("orchestration.dispatchCommand", {
        type,
        threadId: "tot-chat:existing",
      }),
      null,
    );
    assert.ok(
      persistentConversationError("orchestration.dispatchCommand", {
        type,
        threadId: "another-conversation",
      }),
    );
  }
});

test("the authenticated browser can answer existing persona and worker requests without editing their conversations", () => {
  for (const threadId of ["tot-chat:existing", "tot-persona:day-planner", "project-worker"]) {
    for (const type of ["runtime-request.respond", "thread.user-input.dismiss"]) {
      assert.equal(
        persistentConversationError("orchestration.dispatchCommand", { type, threadId }),
        null,
      );
    }
    if (!threadId.startsWith("tot-chat:")) {
      assert.ok(
        persistentConversationError("orchestration.dispatchCommand", {
          type: "message.dispatch",
          threadId,
        }),
      );
      assert.ok(
        persistentConversationError("orchestration.dispatchCommand", {
          type: "thread.runtime-mode.set",
          threadId,
        }),
      );
    }
  }
  assert.ok(
    persistentConversationError("orchestration.dispatchCommand", {
      type: "runtime-request.respond",
      threadId: "",
    }),
  );
});

test("inspection, attachments, provider settings and previews remain available", () => {
  for (const method of [
    "orchestration.getThreadProjection",
    "orchestration.subscribeThread",
    "projects.readFile",
    "attachments.createUploadUrl",
    "server.updateSettings",
    "preview.open",
  ]) {
    assert.equal(persistentConversationError(method, {}), null);
  }
});

test("malformed dispatches cannot turn into an editable conversation", () => {
  for (const payload of [
    null,
    false,
    [],
    {},
    { type: "message.dispatch" },
    { type: "thread.create", threadId: "tot-chat:forged" },
  ]) {
    assert.ok(persistentConversationError("orchestration.dispatchCommand", payload));
  }
});
