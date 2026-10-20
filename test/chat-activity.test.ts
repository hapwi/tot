import test from "node:test";
import assert from "node:assert/strict";
import {
  chatActivityLabel,
  chatActivityPhase,
  chatSubmissionAcknowledged,
} from "../web/src/lib/chat-activity.ts";

test("chat acknowledges sending immediately and follows native startup until running", () => {
  const work = (status: string) => ({ status, source: { backend: "tot-t3" } });
  assert.equal(chatActivityPhase(false, [{ localDelivery: "sending" }], []), "sending");
  assert.equal(
    chatActivityPhase(false, [{ localDelivery: "accepted" }], [work("completed")]),
    "starting",
  );
  assert.equal(chatActivityPhase(false, [], [work("sending")]), "starting");
  assert.equal(
    chatActivityPhase(false, [], [{ ...work("queued"), execution: { phase: "queued" } }]),
    "queued",
  );
  assert.equal(chatActivityPhase(false, [], [work("completed"), work("queued")]), null);
  assert.equal(chatActivityPhase(false, [], [work("queued")]), null);
  assert.equal(chatActivityPhase(true, [], [work("running")]), "working");
  for (const status of ["completed", "failed", "interrupted", "waiting", "unverified"])
    assert.equal(chatActivityPhase(false, [], [work(status)]), null);
  assert.equal(chatActivityPhase(false, [{ localDelivery: "unconfirmed" }], []), null);
  assert.equal(
    chatActivityPhase(false, [], [{ ...work("sending"), error: "Delivery uncertain" }]),
    null,
  );
  assert.equal(
    chatActivityPhase(false, [], [{ status: "queued", source: { backend: "legacy-t3" } }]),
    null,
  );
});

test("tool activity uses readable labels for existing and new records", () => {
  assert.equal(chatActivityLabel({ title: "tot context" }), "Look up context");
  assert.equal(chatActivityLabel({ title: "tot_route_receipt" }), "Check project handoff");
  assert.equal(chatActivityLabel({ title: "Search the web" }), "Search the web");
});

test("dispatch retires on its exact server run, independently of HTTP completion or unrelated work", () => {
  const id = "new-message";
  assert.equal(chatSubmissionAcknowledged(id, [], [{ id, localDelivery: "sending" }]), false);
  assert.equal(
    chatSubmissionAcknowledged(
      id,
      [{ id, status: "sending", run_id: null }],
      [{ id, localDelivery: "accepted" }],
    ),
    false,
  );
  assert.equal(
    chatSubmissionAcknowledged(
      id,
      [{ id: "older-message", status: "running", run_id: "existing-run" }],
      [],
    ),
    false,
  );
  // A new turn or accepted steer releases the spinner while the HTTP response is still delayed.
  assert.equal(
    chatSubmissionAcknowledged(
      id,
      [{ id, status: "running", run_id: "existing-run" }],
      [{ id, localDelivery: "sending" }],
    ),
    true,
  );
  assert.equal(
    chatSubmissionAcknowledged(id, [{ id, status: "completed", run_id: "fast-run" }], []),
    true,
  );
  assert.equal(chatSubmissionAcknowledged(id, [], [{ id, localDelivery: "unconfirmed" }]), true);
});
