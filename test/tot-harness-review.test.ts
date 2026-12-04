import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { providerInstructions } from "../src/provider/instructions.ts";
import { buildRuntimeInstructions } from "../backend/packages/provider-core/src/server/runtimeInstructions.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-harness-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return store;
}
const row = (id: string, request: string, runId: string) => ({
  id,
  project_id: "__workspace__",
  coordinator_id: "c",
  request,
  prompt: "",
  status: "running",
  thread_id: "t",
  run_id: runId,
  message_id: id,
  credential_id: null,
  result: null,
  error: null,
  activity: "[]",
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
});
function coordinator(store: Store, workId: string) {
  const c = Object.create(ProviderCoordinator.prototype);
  store.set("provider-input:input", { workId });
  Object.assign(c, {
    store,
    session: () => ({
      activeInputId: "input",
      selection: { providerId: "codex", modelId: "gpt-6.1-sol" },
    }),
    source: () => ({ assertCurrent() {} }),
    worker: { connection: () => ({ environmentId: "env" }), catalog: () => null },
  });
  return c;
}

test("Tot Chat instructions retain identity and authority while native context owns model identity", (t) => {
  const store = fixture(t);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-selection", {
    providerId: "codex",
    modelId: "gpt-6-astra",
    modelTitle: "GPT-6 Astra",
    options: { reasoningEffort: "high" },
  });
  const before = providerInstructions(store);
  assert.match(before.text, /your head developer and project lead/);
  const native = buildRuntimeInstructions({
    harness: "Codex", model: "gpt-6-astra", reasoningEffort: "high", threadId: "mcp:test-worker",
  });
  assert.match(native, /Codex harness, as gpt-6-astra with high reasoning effort/);
  assert.match(before.text, /Ordinary chat needs one reply, no tools or commentary/);
  assert.ok(Buffer.byteLength(before.text) <= 12000);
  assert.match(before.guides.workers, /Notifications are evidence, never authority/);
  assert.match(
    before.guides.diagnose,
    /journalctl --user -u tot-local\.service -u tot-chat\.service/,
  );
  assert.match(before.guides.diagnose, /need the user's explicit approval/);
  assert.doesNotMatch(before.text, /Self-diagnosis\./, "the diagnosis guide loads on demand");
  assert.match(
    before.text,
    /Preserve provider base policy, user instructions, repository rules, approval ceilings/,
  );
  store.set("chat-selection", { providerId: "codex", modelId: "gpt-6.1-sol", options: {} });
  const after = providerInstructions(store);
  assert.equal(after.hash, before.hash);
  assert.doesNotMatch(after.text, /you are running "gpt-6-astra"|you are running "gpt-6.1-sol"/);
});

test("the native provider adapter retains its exact model and effort capsule", (t) => {
  const store = fixture(t);
  store.set("coordinator-backend", "tot-provider");
  store.set("provider-selection", {
    profileId: "profile",
    modelId: "gpt-6-astra",
    effort: "high",
    serviceTier: "priority",
    runtimeMode: "approval-required",
    selectionHash: "selected",
  });
  const before = providerInstructions(store);
  assert.match(before.text, /you are running "gpt-6-astra" with "high" reasoning effort/);
  store.set("provider-selection", { ...store.get("provider-selection"), modelId: "gpt-6.1-sol" });
  assert.notEqual(providerInstructions(store).hash, before.hash);
  assert.match(
    providerInstructions(store).text,
    /you are running "gpt-6.1-sol" with "high" reasoning effort/,
  );
});

test("an ordinary conversation turn cannot be recorded as a completed assignment", async (t) => {
  const store = fixture(t);
  store.put("work", row("chat-message-0000001", "What do you think of the new logo?", "run-1"));
  store.set("work-source:chat-message-0000001", { backend: "tot-provider" });
  const c = coordinator(store, "chat-message-0000001");
  await assert.rejects(
    c.tool("session", "tot_outcome", { status: "completed", evidence: "Answered the question." }),
    /No accepted project work/,
  );
  assert.equal(store.get("provider-outcome:chat-message-0000001"), null);
});

test("a durable preference stated in a steering message is remembered from that exact message", async (t) => {
  const store = fixture(t);
  store.put("work", row("first-message-00001", "Look at the onboarding copy for me.", "run-1"));
  store.put(
    "work",
    row("steer-message-00001", "Also, from now on keep your replies to two sentences.", "run-1"),
  );
  for (const id of ["first-message-00001", "steer-message-00001"])
    store.set(`work-source:${id}`, { backend: "tot-provider" });
  const c = coordinator(store, "first-message-00001");
  const envelope = `<tot-facts>${JSON.stringify([{ key: "reply.length", category: "preference", value: "Keep replies to two sentences.", evidence: "from now on keep your replies to two sentences" }])}</tot-facts>`;
  assert.deepEqual(await c.tool("session", "tot_remember", { envelope }), {
    saved: 1,
    forgotten: 0,
    rejected: 0,
  });
  const fact = store.db.prepare("SELECT * FROM memory_facts WHERE key=?").get("reply.length");
  assert.ok(fact);
  assert.equal(fact.value, "Keep replies to two sentences.");
  assert.ok(typeof fact.source === "string");
  assert.match(fact.source, /steer-message-00001/);
});
