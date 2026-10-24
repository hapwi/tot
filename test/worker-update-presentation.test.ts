import test from "node:test";
import assert from "node:assert/strict";
import { workerUpdate } from "../web/src/lib/chat/worker-update.ts";

const id = `tot-fact:${"a".repeat(40)}`;
const text = "**Sol's update** · Run completed · Tot: Tot test thread\n\n> This test thread is ready.\n\n_Reported by the worker._";

test("only server fact identities with the generated report format become compact cards", () => {
  assert.equal(workerUpdate("ordinary-message", text), null);
  assert.equal(workerUpdate(id, "A regular reply"), null);
  assert.deepEqual(workerUpdate(id, text), {
    title: "Tot: Tot test thread", failed: false, body: "> This test thread is ready.",
  });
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
