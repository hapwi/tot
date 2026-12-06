import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { projectEvidenceCommand, workerProjectEvidence } from "../src/project-evidence.ts";

const correction = {
  action: "record-correction",
  key: "retained-follow-ups.lost-delivery",
  feature: "retained-follow-ups",
  lesson: "An unaccepted follow-up must remain pending until the exact worker accepts it.",
};

const feature = {
  action: "map-feature",
  key: "retained-follow-ups",
  title: "Retained follow-ups",
  entry: "Steer an accepted task in Main Tot or its project chat.",
  transitions: ["Follow-up pending → accepted only on exact worker receipt"],
  source: "test/chat-request-retention.test.ts",
};

test("feature state and recurring corrections survive a store reopen without leaking into another project", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-project-evidence-"));
  let store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.set("discovery", {
    projects: [
      { id: "tot", title: "Tot" },
      { id: "other", title: "Other" },
    ],
  });
  const call = (args: Record<string, unknown>, user?: { id: string; text: string }) =>
    projectEvidenceCommand(store, "tot", args, user);
  call(feature);
  const one = {
    id: "user-1",
    text: "Keep the user's correction pending when the worker doesn't accept it.",
  };
  const two = {
    id: "user-2",
    text: "The worker still hasn't accepted it and the task must stay unfinished.",
  };
  assert.deepEqual(call({ ...correction, evidence: one.text }, one), {
    key: correction.key,
    saved: true,
    recurring: false,
  });
  assert.throws(() => call({ ...correction, evidence: one.text }), /current user instruction/);
  assert.deepEqual(call({ ...correction, evidence: one.text }, one), {
    key: correction.key,
    saved: false,
    recurring: false,
  });
  store.close();
  store = new Store(dir);
  assert.deepEqual(call({ ...correction, evidence: two.text }, two), {
    key: correction.key,
    saved: true,
    recurring: true,
  });
  call({
    action: "assess-correction",
    key: correction.key,
    assessment: "check",
    source: feature.source,
    expectation:
      "After failed dispatch, assert the correction is pending until its exact receipt arrives.",
  });
  const output = JSON.stringify(call({ action: "recall", query: "retained-follow-ups" }));
  assert.match(output, /pending → accepted only on exact worker receipt/);
  assert.match(output, /"occurrences":2,"recurring":true/);
  assert.match(output, /"assessment":\{"kind":"check"/);
  assert.doesNotMatch(output, /user-1|user-2|hasn't accepted/);
  assert.equal(
    workerProjectEvidence(store, "tot", "Fix retained follow-ups").includes(feature.source),
    true,
  );
  assert.equal(workerProjectEvidence(store, "tot", "Investigate unrelated animation"), "");
  assert.equal(workerProjectEvidence(store, "other", "Fix retained follow-ups"), "");
  assert.throws(() => call({ ...feature, projectId: "other" }), /exact project/);
  assert.throws(
    () => projectEvidenceCommand(store, "__workspace__", { action: "recall" }),
    /registered project/,
  );
  assert.throws(() => call({ ...feature, source: "../foreign/file.ts" }), /repository-relative/);
  assert.throws(() => call({ ...feature, source: "..#L5" }), /repository-relative/);
  call({
    action: "assess-correction",
    key: correction.key,
    assessment: "judgment",
    reason: "The preferred wording depends on the surrounding reply.",
  });
  const judgment = JSON.stringify(call({ action: "recall", query: correction.key }));
  assert.match(judgment, /"kind":"judgment"/);
  assert.doesNotMatch(judgment, /"kind":"check"/);
  call({ ...feature, transitions: Array(5).fill("待機中→保持中。".repeat(20)) });
  const bounded = workerProjectEvidence(store, "tot", "Fix retained follow-ups");
  assert.ok(Buffer.byteLength(bounded) <= 1800);
  assert.match(bounded, /An unaccepted follow-up must remain pending/);
});
