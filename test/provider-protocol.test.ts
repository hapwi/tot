import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { CodexTransport, isProviderRejection } from "../src/provider/codex-transport.ts";
import { codexNotification, codexServerRequest } from "../src/provider/protocol.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";

test("stdio preserves omitted optional wire fields and distinguishes rejection from uncertain acceptance", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-protocol-"));
  const executable = join(directory, "provider.mjs");
  writeFileSync(
    executable,
    `#!${process.execPath}
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.method === 'turn/interrupt') return process.exit(0);
  const reply = message.method === 'thread/read'
    ? { error: { code: -32000, message: 'rejected Bearer private-token\\nprivate detail', data: 'secret' } }
    : { result: { turn: { id: JSON.stringify(message.params) } } };
  process.stdout.write(JSON.stringify({ id: message.id, ...reply }) + '\\n');
});
`,
    { mode: 0o700 },
  );
  const client = new CodexTransport({ executable, home: directory, cwd: directory });
  t.after(() => {
    client.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const params = {
    threadId: "native",
    input: [{ type: "text" as const, text: "Hello" }],
    toolOutput: { name: "worker", output: "result" },
  };
  const response = await client.request("turn/start", params);
  assert.deepEqual(JSON.parse(response.turn.id), params);
  await assert.rejects(
    client.request("thread/read", { threadId: "native", includeTurns: true }),
    (error: unknown) => {
      assert.ok(isProviderRejection(error));
      assert.equal(error.rpcCode, -32000);
      assert.equal(error.message, "rejected [redacted]");
      assert.equal("data" in error, false);
      return true;
    },
  );
  await assert.rejects(
    client.request("turn/interrupt", { threadId: "native", turnId: "turn" }),
    (error: unknown) => {
      assert.equal(isProviderRejection(error), false);
      assert.match(String(error), /Reconcile accepted input/);
      return true;
    },
  );
});

test("public native replies retain exact session ownership and streamed text across store restart", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-native-reply-"));
  let store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const at = new Date().toISOString();
  store.set("provider-current-session", "session");
  store.set("provider-session:session", {
    id: "session",
    backend: "tot-provider",
    epoch: "epoch",
    state: "running",
    nativeThreadId: "native",
    activeInputId: "input",
    activeTurnId: "turn",
    createdAt: at,
    updatedAt: at,
    selection: {
      profileId: "profile",
      modelId: "exact-model",
      effort: "high",
      serviceTier: "priority",
      runtimeMode: "approval-required",
      selectionHash: "selection",
    },
  });
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot-provider:session",
    request: "Continue",
    prompt: "",
    status: "running",
    thread_id: null,
    run_id: "run",
    message_id: "user",
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: at,
    updated_at: at,
  });
  store.set("provider-input:input", {
    id: "input",
    workId: "work",
    sessionId: "session",
    kind: "user",
    phase: "accepted",
    nativeTurnId: "turn",
    createdAt: at,
  });
  const coordinator = new ProviderCoordinator(
    store,
    new T3(store),
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  coordinator.closed = true;
  coordinator.notification("session", {
    method: "item/agentMessage/delta",
    params: { threadId: "other", turnId: "turn", itemId: "reply", delta: "Wrong thread" },
  });
  assert.equal(store.all("messages").length, 0);
  coordinator.notification("session", {
    method: "item/agentMessage/delta",
    params: { threadId: "native", turnId: "turn", itemId: "reply", delta: "Saved " },
  });
  coordinator.notification("session", {
    method: "item/agentMessage/delta",
    params: { threadId: "native", turnId: "turn", itemId: "reply", delta: "reply" },
  });
  assert.equal(store.get("message-source:provider-message:session:reply")?.streaming, true);
  const completion = {
    method: "item/completed",
    params: {
      threadId: "native",
      turnId: "turn",
      item: { type: "agentMessage", id: "reply", text: "Saved reply", phase: "final_answer" },
    },
  };
  coordinator.notification("session", completion);
  coordinator.notification("session", completion);
  assert.equal(store.all("messages").length, 1);
  coordinator.close();
  store.close();
  store = new Store(directory);
  assert.equal(store.all("messages")[0].text, "Saved reply");
  assert.equal(store.get("message-source:provider-message:session:reply")?.streaming, false);
  assert.equal(store.get("message-source:provider-message:session:reply")?.sessionId, "session");
  assert.equal(store.get("provider-session:session")?.nativeThreadId, "native");
});

test("streamed provider text hides split fact envelopes and drops its buffer on completion", (t) => {
  const { store, coordinator } = coordinatorFixture(t, ProviderCoordinator);
  coordinator.closed = true;
  const at = "2026-11-02T00:00:00.000Z";
  store.set("provider-current-session", "session");
  store.set("provider-session:session", {
    id: "session",
    backend: "tot-provider",
    epoch: "epoch",
    state: "running",
    nativeThreadId: "native",
    activeInputId: "input",
    activeTurnId: "turn",
    createdAt: at,
    updatedAt: at,
    selection: {
      profileId: "profile",
      modelId: "exact-model",
      effort: "high",
      serviceTier: "priority",
      runtimeMode: "approval-required",
      selectionHash: "selection",
    },
  });
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot-provider:session",
    request: "Continue",
    prompt: "",
    status: "running",
    thread_id: null,
    run_id: "run",
    message_id: "user",
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: at,
    updated_at: at,
  });
  store.set("provider-input:input", {
    id: "input",
    workId: "work",
    sessionId: "session",
    kind: "user",
    phase: "accepted",
    nativeTurnId: "turn",
    createdAt: at,
  });
  const textKey = "provider-text:session:reply" as const;
  const delta = (text: string) =>
    coordinator.notification("session", {
      method: "item/agentMessage/delta",
      params: { threadId: "native", turnId: "turn", itemId: "reply", delta: text },
    });
  delta("Saved ");
  assert.equal(store.all("messages", "id=?", "provider-message:session:reply")[0]?.text, "Saved ");
  delta("reply\n<tot-facts>[");
  assert.equal(store.all("messages")[0]?.text, "Saved reply");
  delta("]</tot-facts>\n");
  assert.equal(store.all("messages")[0]?.text, "Saved reply", "a split fact envelope never shows");
  assert.equal(store.get(textKey), "Saved reply\n<tot-facts>[]</tot-facts>\n");
  coordinator.notification("session", {
    method: "item/completed",
    params: {
      threadId: "native",
      turnId: "turn",
      item: { type: "agentMessage", id: "reply", text: "Saved reply\n<tot-facts>[]</tot-facts>\n" },
    },
  });
  assert.equal(store.all("messages")[0]?.text, "Saved reply");
  assert.equal(store.get(textKey), null, "completion drops the streaming buffer");
  assert.equal(
    (
      store.db
        .prepare("SELECT COUNT(*) AS n FROM coordinator_events WHERE type='assistant'")
        .get() as { n: number }
    ).n,
    1,
  );
});

test("unsupported provider messages cannot become a supported permission request", () => {
  assert.equal(codexNotification({ method: "future/event", params: {} }), null);
  assert.throws(() => codexNotification({ method: "turn/started", params: {} }), /envelope/);
  assert.equal(
    codexServerRequest({
      id: 1,
      method: "item/tool/call",
      params: { threadId: "native", turnId: "turn" },
    }),
    null,
  );
  assert.equal(
    codexServerRequest({
      id: 1,
      method: "item/fileChange/requestApproval",
      params: { threadId: "native" },
    }),
    null,
  );
});
