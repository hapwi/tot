import type { ChatMessage, Work } from "../web/src/lib/api.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  chatActivityLabel,
  chatActivityPhase,
  chatSubmissionAcknowledged,
} from "../web/src/lib/chat-activity.ts";

const at = "2026-10-20T00:00:00Z";
const message = (overrides: Partial<ChatMessage>): ChatMessage => ({
  id: "message",
  role: "user",
  text: "Question",
  created_at: at,
  ...overrides,
});
const work = (status: string, overrides: Partial<Work> = {}): Work => ({
  id: "work",
  request: "Question",
  status,
  source: { backend: "tot-t3" },
  activity: [],
  created_at: at,
  updated_at: at,
  ...overrides,
});

test("chat acknowledges sending immediately and follows native startup until running", () => {
  assert.equal(chatActivityPhase(false, [message({ localDelivery: "sending" })], []), "sending");
  assert.equal(
    chatActivityPhase(false, [message({ localDelivery: "accepted" })], [work("completed")]),
    "starting",
  );
  assert.equal(chatActivityPhase(false, [], [work("sending")]), "starting");
  assert.equal(
    chatActivityPhase(
      false,
      [],
      [work("running", { ...work("queued"), execution: { phase: "queued", coordinator: null } })],
    ),
    "queued",
  );
  assert.equal(chatActivityPhase(false, [], [work("completed"), work("queued")]), null);
  assert.equal(chatActivityPhase(false, [], [work("queued")]), null);
  assert.equal(chatActivityPhase(true, [], [work("running")]), "working");
  for (const status of ["completed", "failed", "interrupted", "waiting", "unverified"])
    assert.equal(chatActivityPhase(false, [], [work(status)]), null);
  assert.equal(chatActivityPhase(false, [message({ localDelivery: "unconfirmed" })], []), null);
  assert.equal(
    chatActivityPhase(
      false,
      [],
      [work("running", { ...work("sending"), error: "Delivery uncertain" })],
    ),
    null,
  );
  assert.equal(
    chatActivityPhase(
      false,
      [],
      [work("running", { status: "queued", source: { backend: "legacy-t3" } })],
    ),
    null,
  );
});

test("tool activity uses readable labels for existing and new records", () => {
  assert.equal(chatActivityLabel({ title: "tot context" }), "Look up context");
  assert.equal(chatActivityLabel({ title: "tot_route_receipt" }), "Check project handoff");
  assert.equal(chatActivityLabel({ title: "Search the web" }), "Search the web");
});

test("sending ends at the exact host receipt without waiting for provider startup", () => {
  const id = "new-message";
  assert.equal(
    chatSubmissionAcknowledged(id, [], [message({ id, localDelivery: "sending" })]),
    false,
  );
  assert.equal(
    chatSubmissionAcknowledged(
      id,
      [work("running", { id, status: "sending", run_id: null })],
      [message({ id, localDelivery: "accepted" })],
    ),
    true,
  );
  assert.equal(
    chatSubmissionAcknowledged(
      id,
      [work("running", { id: "older-message", status: "running", run_id: "existing-run" })],
      [],
    ),
    false,
  );
  assert.equal(
    chatSubmissionAcknowledged(id, [], [message({ id, localDelivery: "accepted" })]),
    true,
  );
  assert.equal(chatSubmissionAcknowledged(id, [work("sending", { id, run_id: null })], []), true);
  assert.equal(
    chatActivityPhase(false, [message({ id, localDelivery: "accepted" })], []),
    "starting",
  );
  // A new turn or accepted steer also releases the spinner while the HTTP response is delayed.
  assert.equal(
    chatSubmissionAcknowledged(
      id,
      [work("running", { id, status: "running", run_id: "existing-run" })],
      [message({ id, localDelivery: "sending" })],
    ),
    true,
  );
  assert.equal(
    chatSubmissionAcknowledged(
      id,
      [work("running", { id, status: "completed", run_id: "fast-run" })],
      [],
    ),
    true,
  );
  assert.equal(
    chatSubmissionAcknowledged(id, [], [message({ id, localDelivery: "unconfirmed" })]),
    true,
  );
});
