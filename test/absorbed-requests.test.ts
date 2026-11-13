import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeMessage, nativeRun } from "./fixtures/native-projection.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { prepareDeveloperBrief } from "../src/chat/developer-brief.ts";
import { absorbedRequests } from "../src/chat/absorbed-requests.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";

const heading = "In sunrise-site, change the page heading to 'Good morning'.";
const title = "Separately, in sunrise-site, change the page title to 'Sunrise Studio'.";

function fixture(t: test.TestContext) {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "session");
  store.set("chat-native-client-since", "2026-10-20T00:00:00Z");
  store.set("chat-session:session", {
    backend: "tot-t3",
    id: "session",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "thread",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model",
      modelTitle: "Model",
      runtimeMode: "approval-required",
    },
  } as ChatProviderSession);
  store.set("connection", { environmentId: "tot", credentialId: "grant", owner: "tot" });
  store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "refreshInstructions", async () => {});
  chat.synchronized = true;
  const send = (id: string, runId: string, text: string, createdAt: string) => {
    chat.receiveRun(nativeRun(runId, "thread", "running", { userMessageId: id }));
    chat.adoptNativeMessage(
      nativeMessage(id, {
        role: "user",
        createdBy: "user",
        creationSource: "web",
        runId,
        text,
        createdAt,
      }),
    );
  };
  const brief = (sourceId: string, intendedBehavior: string) =>
    prepareDeveloperBrief(store, chat.work(sourceId)!, {
      projectId: "project",
      intendedBehavior,
      context: "Eval project.",
      acceptanceCriteria: [intendedBehavior],
    });
  return { store, chat, send, brief };
}

test("a change sent while Tot is replying gets its own task", (t) => {
  const f = fixture(t);
  f.send("A", "run-1", heading, "2026-10-20T01:00:00Z");
  f.send("B", "run-2", title, "2026-10-20T01:00:25Z");
  // The live turn's tools are now bound to the newest message.
  assert.equal(f.store.get(`provider-input:${f.chat.requireSession().activeInputId}`)?.workId, "B");
  assert.deepEqual(absorbedRequests(f.store, "B"), ["A"]);

  // Tot hands off the first change first: it belongs to the first message, not the newest.
  const first = f.brief("B", "Change the page heading to 'Good morning'.");
  assert.equal(first.assignmentWorkId, "A");
  assert.doesNotThrow(() =>
    f.chat.source({ workId: "A", sourceWorkId: "B", coordinatorRunId: "run-2" }),
  );
  f.store.set("workers:A", [
    { threadId: "worker-1", projectId: "project", environmentId: "tot", status: "running" },
  ]);

  // The second change then gets the message it came from, so both run side by side.
  const second = f.brief("B", "Change the page title to 'Sunrise Studio'.");
  assert.equal(second.assignmentWorkId, "B");
});

test("the order Tot hands changes off in does not matter", (t) => {
  const f = fixture(t);
  f.send("A", "run-1", heading, "2026-10-20T01:00:00Z");
  f.send("B", "run-2", title, "2026-10-20T01:00:25Z");
  assert.equal(f.brief("B", "Change the page title to 'Sunrise Studio'.").assignmentWorkId, "B");
  f.store.set("workers:B", [
    { threadId: "worker-1", projectId: "project", environmentId: "tot", status: "running" },
  ]);
  assert.equal(f.brief("B", "Change the page heading to 'Good morning'.").assignmentWorkId, "A");
});

test("a message from an earlier, finished turn is not taken over", (t) => {
  const f = fixture(t);
  f.send("A", "run-1", heading, "2026-10-20T01:00:00Z");
  f.chat.receiveRun(
    nativeRun("run-1", "thread", "completed", {
      userMessageId: "A",
      completedAt: "2026-10-20T01:00:20Z",
    }),
  );
  f.send("B", "run-2", title, "2026-10-20T01:00:25Z");
  assert.deepEqual(absorbedRequests(f.store, "B"), []);
  assert.equal(f.brief("B", "Change the page heading to 'Good morning'.").assignmentWorkId, "B");
  assert.throws(() => f.chat.source({ workId: "A", sourceWorkId: "B", coordinatorRunId: "run-2" }));
});

test("the first message's turn may end before Tot hands its change off", (t) => {
  const f = fixture(t);
  f.send("A", "run-1", heading, "2026-10-20T01:00:00Z");
  f.send("B", "run-2", title, "2026-10-20T01:00:25Z");
  f.chat.receiveRun(
    nativeRun("run-1", "thread", "completed", {
      userMessageId: "A",
      completedAt: "2026-10-20T01:00:31Z",
    }),
  );
  assert.deepEqual(absorbedRequests(f.store, "B"), ["A"]);
  assert.equal(f.brief("B", "Change the page heading to 'Good morning'.").assignmentWorkId, "A");
  assert.doesNotThrow(() =>
    f.chat.source({ workId: "A", sourceWorkId: "B", coordinatorRunId: "run-2" }),
  );
});

test("a stopped earlier message is never picked up", (t) => {
  const f = fixture(t);
  f.send("A", "run-1", heading, "2026-10-20T01:00:00Z");
  f.send("B", "run-2", title, "2026-10-20T01:00:25Z");
  f.store.set("stop:A", { requestedAt: "2026-10-20T01:00:30Z", runId: "run-1", completed: true });
  assert.deepEqual(absorbedRequests(f.store, "B"), []);
});
