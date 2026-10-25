import test from "node:test";
import assert from "node:assert/strict";
import { ActivityPresentation } from "../web/src/lib/chat/activity-presentation.ts";
const row = { id: "main", title: "Tot", driver: "codex", model: null, label: "Working through it", spinning: true, attention: false, detail: null };

test("brief empty updates retain the same card; repeated updates do not postpone removal", () => {
  const view = new ActivityPresentation(700);
  const visible = view.update([row], 0);
  assert.equal(view.update([], 100), visible);
  assert.equal(view.update([], 600), visible);
  assert.equal(view.nextRemoval(), 800);
  assert.equal(view.update([{ ...row }], 700), visible);
  assert.equal(view.nextRemoval(), null);
  view.update([], 900);
  assert.deepEqual(view.update([], 1600), []);
});

test("real attention updates are immediate and independent jobs retain separate cards", () => {
  const view = new ActivityPresentation();
  view.update([row], 0);
  const blocked = { ...row, label: "Needs your answer", attention: true, spinning: false };
  assert.equal(view.update([blocked, { ...row, id: "child" }], 50)[0], blocked);
  assert.equal(view.update([{ ...row, id: "child" }], 100).length, 2);
  assert.deepEqual(view.update([{ ...row, id: "child" }], 1700).map((item) => item.id), ["child"]);
});

test("a discovered project favicon updates the retained card without changing its identity", () => {
  const view = new ActivityPresentation();
  const project = { id: "tot", title: "Tot", environmentId: "worker" };
  const initial = { ...row, label: "Working in Tot", project };
  view.update([initial], 0);
  const discovered = { ...initial, project: { ...project, faviconPath: "favicon.svg" } };
  assert.equal(view.update([discovered], 100)[0], discovered);
  assert.equal(view.update([{ ...discovered, project: { ...discovered.project } }], 200)[0], discovered);
});
