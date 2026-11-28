import test from "node:test";
import assert from "node:assert/strict";
import { personaActivityPill, personaActivityThreads, personaActivityWorkers, personaStatus } from "../web/src/lib/persona-presentation.ts";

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
test("a project lead waits while the activity pill counts workers", () => {
  const startedAt = "2026-11-22T22:00:00.000Z";
  const lead = { threadId: "lead", waitingForWorkers: true };
  const worker = { threadId: "build", title: "Build", status: "running", startedAt };
  assert.deepEqual(personaActivityThreads({ threads: [lead] }), [lead]);
  assert.deepEqual(personaActivityPill([lead], [worker]), {
    active: true, needsInput: false, waiting: true, count: 1,
  });
  assert.deepEqual(personaActivityPill([lead], [worker, { ...worker, threadId: "review" }]), {
    active: true, needsInput: false, waiting: true, count: 2,
  });
  assert.deepEqual(personaActivityPill([{ ...lead, waitingForWorkers: false, working: true }], [worker]), {
    active: true, needsInput: false, waiting: false, count: 2,
  });
  const active = { active: true, needsInput: false, waiting: false, count: 0 };
  const runningLead = { ...lead, waitingForWorkers: false, working: true, startedAt };
  assert.deepEqual(personaActivityPill([runningLead], [], true), active);
  assert.deepEqual(personaActivityPill([lead], [worker], true), {
    ...active,
    waiting: true,
    count: 1,
  });
  assert.deepEqual(personaActivityPill([runningLead], [worker], true), { ...active, count: 1 });
  assert.deepEqual(
    personaActivityPill([{ threadId: "lead" }], [{ ...worker, status: "completed" }], true),
    {
      ...active,
      active: false,
    },
  );
  assert.deepEqual(personaActivityPill([{ threadId: "lead", attention: "question" }], [], true), {
    ...active,
    needsInput: true,
  });
  assert.deepEqual(personaActivityPill([lead], [{ ...worker, attention: "approval" }], true), {
    ...active,
    needsInput: true,
    waiting: true,
    count: 1,
  });
  assert.deepEqual(
    personaActivityPill(
      [{ threadId: "lead" }],
      [{ ...worker, status: "interrupted", paused: true }],
      true,
    ),
    {
      ...active,
      count: 1,
    },
  );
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
