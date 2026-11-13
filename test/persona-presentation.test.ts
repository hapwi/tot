import test from "node:test";
import assert from "node:assert/strict";
import { personaStatus } from "../web/src/lib/persona-presentation.ts";

test("an idle saved conversation is ready rather than still running", () => {
  assert.deepEqual(personaStatus({ working: false, threads: [{ working: false }] }), {
    state: "ready",
    label: "Ready",
    detail: null,
  });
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
