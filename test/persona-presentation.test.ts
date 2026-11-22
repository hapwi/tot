import test from "node:test";
import assert from "node:assert/strict";
import { personaActivityThreads, personaActivityWorkers, personaStatus } from "../web/src/lib/persona-presentation.ts";

test("live persona menus hide idle history and retain active conversations and pending responses", () => {
  const persona = {
    id: "fantasy",
    name: "Fantasy Manager",
    command: "fantasy-manager",
    threads: [
      { threadId: "unused", title: "Old chat", working: false },
      { threadId: "working", title: "Review lineup", working: true },
      { threadId: "question", working: false, attention: "question" as const },
    ],
  };
  assert.deepEqual(
    personaActivityThreads(persona).map((thread) => thread.threadId),
    ["working", "question"],
  );
  assert.deepEqual(
    personaActivityThreads({ ...persona, working: true, threads: [persona.threads[0]!] }),
    [],
    "a stale aggregate working flag does not keep an idle card visible",
  );
  assert.deepEqual(personaActivityThreads({ ...persona, threads: [], threadId: "idle" }), []);
  assert.equal(
    personaActivityThreads({ ...persona, threads: [], threadId: "active", working: true })[0]
      ?.threadId,
    "active",
  );
});

test("an idle saved conversation is ready rather than still running", () => {
  assert.deepEqual(personaStatus({ working: false, threads: [{ working: false }] }), {
    state: "ready",
    label: "Ready",
    detail: null,
  });
});

test("running workers keep the activity card alive independently of the lead", () => {
  const worker = { threadId: "worker", title: "Check the calendar", status: "running" };
  const idleLead = { working: false, threads: [{ working: false }] };
  assert.deepEqual(personaActivityWorkers([worker, { ...worker, status: "completed" }]), [worker]);
  assert.equal(personaStatus({ ...idleLead, workers: [worker] }).state, "working");
  assert.equal(personaStatus({
    ...idleLead,
    workers: [{ ...worker, status: "completed" }],
  }).state, "ready");
});
test("persona status retains concurrent working threads", () => {
  assert.equal(
    personaStatus({ threads: [{ working: true }, { working: true }] }).label,
    "Working in 2 threads",
  );
  assert.equal(personaStatus({ working: true }).label, "Working");
});
test("attention is distinct from working and does not erase another active job", () => {
  assert.deepEqual(
    personaStatus({ threads: [{ working: true, attention: "question" }, { working: true }] }),
    { state: "attention", label: "Needs your response", detail: "1 other thread is working" },
  );
  assert.equal(personaStatus({ attention: "approval" }).label, "Approval needed");
});
