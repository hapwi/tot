import test from "node:test";
import assert from "node:assert/strict";
import { workerFiles, workerUpdate } from "../web/src/lib/chat/worker-update.ts";

const id = `tot-fact:${"a".repeat(40)}`;
const text = "**Sol's update** · Run completed · Tot: Tot test thread\n\n> This test thread is ready.\n\n_Reported by the worker._";

test("only server fact identities with the generated report format become compact cards", () => {
  assert.equal(workerUpdate("ordinary-message", text), null);
  assert.equal(workerUpdate(id, "A regular reply"), null);
  assert.deepEqual(workerUpdate(id, text), {
    title: "Tot: Tot test thread", failed: false, summary: "This test thread is ready.", body: "> This test thread is ready.",
  });
});

test("a completed worker's short change summary is visible without expanding its evidence", () => {
  const update = workerUpdate(id, text.replace('This test thread is ready.', 'Kept **Bookings** and **Recent bookings** on the same drawer.\n>\n> Checks and repository details remain in the report.'))!;
  assert.equal(update.summary, 'Kept Bookings and Recent bookings on the same drawer.');
  assert.match(update.body, /Checks and repository details/);
  assert.equal(update.failed, false);
});

test("a saved handoff summary leads instead of terminal report packaging", () => {
  const update = workerUpdate(id, text.replace("\n\n_Reported", "\n\n**Handoff**\n> Unified the four booking drawers.\n- Checks: focused checks passed\n\n_Reported"))!;
  assert.equal(update.summary, "Unified the four booking drawers.");
  assert.match(update.body, /focused checks passed/);
});

test("failed reports, handoffs and truncation limitations survive compact presentation", () => {
  const update = workerUpdate(id, text.replace("Run completed", "Run failed")
    .replace("\n\n_Reported", "\n\n**Handoff**\n- Unfinished: review\n\n_Reported")
    .replace("worker._", "worker. Report truncated._"));
  assert.equal(update?.failed, true);
  assert.match(update!.body, /Unfinished: review/);
  assert.match(update!.body, /Report truncated/);
  assert.doesNotMatch(update!.body, /Reported by the worker/);
});

test("generated file reports drop packaging while retaining useful captions and PR links", () => {
  const files = [{ name: "handoff.md", sizeBytes: 7000 }];
  const text = "**Proof** · Nicolette: Payments\n\nLocal payment check results\n\n- handoff.md (7 KB)\n\nPull request: https://github.com/example/app/pull/1";
  assert.equal(workerFiles(`tot-proof:${"b".repeat(40)}`, text, files), "Local payment check results\n\nPull request: https://github.com/example/app/pull/1");
  assert.deepEqual(files, [{ name: "handoff.md", sizeBytes: 7000 }], "the actual attachment remains accessible");
  assert.equal(workerFiles("ordinary-message", text, files), null);
  assert.equal(workerFiles(`tot-proof:${"b".repeat(40)}`, "A requested document", files), null);
  assert.equal(workerFiles(`tot-proof:${"b".repeat(40)}`, text, []), null);
});
