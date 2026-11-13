import test from "node:test";
import assert from "node:assert/strict";
import { steadyStart, workStartedAt } from "../web/src/lib/chat/work-started.ts";

test("a continuing run counts from the work's original start, like T3", () => {
  const run = {
    requestedAt: "2026-11-12T10:00:05Z",
    startedAt: "2026-11-12T10:00:06Z",
    workStartedAt: "2026-11-12T09:58:00Z",
  };
  assert.equal(workStartedAt(run, "2026-11-12T10:00:04Z"), "2026-11-12T09:58:00Z");
  assert.equal(
    workStartedAt({ requestedAt: "2026-11-12T10:00:05Z", startedAt: null }, "x"),
    "2026-11-12T10:00:05Z",
  );
  assert.equal(
    workStartedAt(null, "2026-11-12T10:00:04Z"),
    "2026-11-12T10:00:04Z",
    "the send time counts until a run exists",
  );
  assert.equal(workStartedAt(undefined, "not a date"), null);
});

test("the shown start never moves later while work continues", () => {
  let shown = steadyStart(null, "2026-11-12T10:00:04Z");
  shown = steadyStart(shown, "2026-11-12T10:00:05Z"); // requested
  shown = steadyStart(shown, "2026-11-12T10:00:06Z"); // started
  assert.equal(shown, Date.parse("2026-11-12T10:00:04Z"));
  shown = steadyStart(shown, null); // a resync briefly reports nothing
  assert.equal(shown, Date.parse("2026-11-12T10:00:04Z"));
  assert.equal(steadyStart(shown, "2026-11-12T09:58:00Z"), Date.parse("2026-11-12T09:58:00Z"));
});
