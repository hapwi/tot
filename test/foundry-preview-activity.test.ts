import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  advancePreview,
  hasRetainedPreview,
  previewBoards,
  previewCatalog,
  previewQueue,
  previewKey,
  previewStatus,
  projectPreviewActivity,
  updatePreview,
} from "../foundry/preview.ts";
import { contributorKey, sharedProjectWork, storedBoard } from "../foundry/workspace.ts";
import { Store } from "../src/store.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-preview-activity-"));
  const store = new Store(join(dir, "data"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const root = join(dir, "source");
  const managedRoot = join(dir, "teams");
  const checkout = join(managedRoot, "a".repeat(64));
  mkdirSync(root);
  mkdirSync(checkout, { recursive: true });
  const actor = {
    root, managedRoot, checkout, environmentId: "local", projectId: "p", originId: "request",
    parentId: "tot-project-bot:p", threadId: "owner", runId: "owner-run",
  };
  const lead = (action: string, args: Record<string, unknown>) =>
    sharedProjectWork(store, actor, { action, ...args });
  lead("open", { paths: [], title: "Desktop fixes" });
  const board = () => storedBoard(store, actor.environmentId, checkout);
  const activity = () => projectPreviewActivity(store, "local", "p", ["tot-project-bot:p"]);
  const handoff = (id: string) => {
    const worker = {
      ...actor, parentId: actor.threadId, runId: id + "-run",
      threadId: "thread:delegated-task:command%3Amcp%3Acredential%3Adelegate-task%3A" +
        contributorKey(actor.threadId, checkout, id),
    };
    sharedProjectWork(store, worker, { action: "write", id, path: id + ".txt", text: id, version: null });
    sharedProjectWork(store, worker, { action: "handoff", id, evidence: "Fixture change ready." });
  };
  return { store, root, board, activity, lead, handoff, actor };
}

test("a completed workspace stays in preview navigation only for its registered bot and environment", (t) => {
  const { store, board, lead, activity } = fixture(t);
  lead("close", { revision: board().revision, evidence: "Empty fixture." });
  assert.deepEqual(activity(), { hasWorkspacePreview: true, workspacePreviewActivity: [] });
  for (const [environment, project, bots] of [
    ["local", "other", ["tot-project-bot:p"]],
    ["remote", "p", ["tot-project-bot:p"]],
    ["local", "p", ["tot-project-bot:other"]],
    ["local", "p", []],
    [undefined, "p", ["tot-project-bot:p"]],
  ] as const) {
    assert.deepEqual(projectPreviewActivity(store, environment, project, [...bots]), {
      hasWorkspacePreview: false, workspacePreviewActivity: [],
    });
  }
});

test("activity refresh observes another connection and never retains rolled-back recovery state", (t) => {
  const { store, board, activity } = fixture(t);
  const key = previewKey(board());
  const other = new Store(store.directory);
  t.after(() => other.close());
  assert.deepEqual(activity().workspacePreviewActivity, []);
  const interrupted = { pending: {}, version: 1, path: "/fixture/preview" };
  assert.throws(() => store.transaction(() => {
    store.set(key, interrupted);
    assert.equal(activity().workspacePreviewActivity[0]?.state, "needs-recovery");
    throw Error("rollback");
  }), /rollback/);
  assert.deepEqual(activity().workspacePreviewActivity, []);
  other.set(key, interrupted);
  assert.equal(activity().workspacePreviewActivity[0]?.state, "needs-recovery");
  other.delete(key);
  assert.deepEqual(activity().workspacePreviewActivity, []);
});

test("preview catalog identifies same-title workspaces independently of order and preview version", (t) => {
  const { store, root, board, actor } = fixture(t);
  const original = board();
  const [beforeInsert] = previewCatalog(store, [original]);
  const checkout = join(dirname(original.checkout), "b".repeat(64));
  mkdirSync(checkout);
  sharedProjectWork(store, { ...actor, checkout, threadId: "follow-up" }, {
    action: "open", paths: [], title: "Desktop fixes",
  });
  const boards = previewBoards(store, actor.environmentId, actor.projectId, [actor.parentId]);
  const [followUp, first] = previewCatalog(store, boards);
  assert.deepEqual([followUp!.owner, first!.owner], ["follow-up", "owner"]);
  assert.deepEqual([followUp!.title, first!.title], ["Desktop fixes", "Desktop fixes"]);
  assert.match(first!.workspaceRef, /^[0-9a-f]{8}$/);
  assert.match(followUp!.workspaceRef, /^[0-9a-f]{8}$/);
  assert.notEqual(first!.workspaceRef, followUp!.workspaceRef);
  assert.deepEqual(first, beforeInsert);
  assert.deepEqual(previewCatalog(store, [original]), [first]);
  assert.deepEqual(previewCatalog(store, boards.toReversed()), [first, followUp]);

  updatePreview(store, original, root, {
    ids: [], revision: original.revision, previewVersion: 0,
  }, "first-preview");
  const [revisited] = previewCatalog(store, [board()]);
  assert.deepEqual([revisited!.owner, revisited!.workspaceRef, revisited!.preview?.version],
    ["owner", first!.workspaceRef, 2]);
});

test("a waiting prerequisite preserves the last good preview and an interrupted update still needs recovery", (t) => {
  const { store, root, board, activity, lead, handoff } = fixture(t);
  assert.equal(hasRetainedPreview(store, board()), false);
  lead("assign", { id: "first", title: "First", brief: "Write first", paths: ["first.txt"] });
  handoff("first");
  advancePreview(store, board, root);
  const before = previewStatus(store, board())!;
  lead("assign", { id: "base", title: "Base", brief: "Write base", paths: ["base.txt"] });
  lead("assign", { id: "copy", title: "Copy", brief: "Write copy", paths: ["copy.txt"], dependsOn: ["base"] });
  handoff("copy");
  assert.equal(hasRetainedPreview(store, board()), true);
  assert.deepEqual(activity().workspacePreviewActivity, []);
  advancePreview(store, board, root);
  assert.deepEqual(activity().workspacePreviewActivity, []);
  assert.deepEqual(previewStatus(store, board()), before, "waiting does not touch the last good preview");
  const [catalog] = previewCatalog(store, [board()]);
  assert.equal(catalog!.title, "Desktop fixes");
  assert.deepEqual(catalog!.waiting.copy?.waitingOn, { id: "base", title: "Base" });
  assert.equal(catalog!.waiting.copy?.reason, undefined);
  handoff("base");
  advancePreview(store, board, root);
  const preview = previewStatus(store, board())!;
  assert.deepEqual(preview.current!.ids.toSorted(), ["base", "copy", "first"]);
  assert.equal(preview.approved, undefined);
  assert.deepEqual(activity().workspacePreviewActivity, []);
  const external = join(preview.path, "local.txt");
  writeFileSync(external, "fixture user edit");
  assert.throws(() => updatePreview(store, board(), root, {
    ids: [], revision: board().revision, previewVersion: preview.version,
  }, "refresh"), /Preview conflict/);
  assert.deepEqual(activity().workspacePreviewActivity, [
    { owner: "owner", title: "Desktop fixes", state: "needs-recovery" },
  ]);
  assert.equal(readFileSync(external, "utf8"), "fixture user edit");
  unlinkSync(external);
  updatePreview(store, board(), root, {
    action: "recover-preview", previewVersion: previewStatus(store, board())!.version,
  }, "retry");
  assert.deepEqual(activity().workspacePreviewActivity, []);
  assert.equal(hasRetainedPreview(store, board()), true);
});

test("a preview conflict keeps other handoffs queued and resumes them when the edit clears", (t) => {
  const { store, root, board, lead, handoff } = fixture(t);
  for (const id of ["first", "second", "third"])
    lead("assign", { id, title: id, brief: "Write " + id, paths: [id + ".txt"] });
  handoff("first");
  advancePreview(store, board, root);
  const preview = previewStatus(store, board())!;
  const edit = join(preview.path, "first.txt");
  writeFileSync(edit, "external change");
  handoff("second");
  handoff("third");
  advancePreview(store, board, root);
  advancePreview(store, board, root);
  assert.ok(previewStatus(store, board())?.pending);
  assert.equal(previewQueue(store, board()).third?.reason, undefined);
  assert.equal(readFileSync(edit, "utf8"), "external change");
  writeFileSync(edit, "first");
  advancePreview(store, board, root);
  assert.deepEqual(previewStatus(store, board())?.current?.ids.toSorted(), ["first", "second", "third"]);
  assert.deepEqual(previewQueue(store, board()), {});
});

test("a withdrawn preview change does not block the next independent handoff", (t) => {
  const { store, root, board, lead, handoff } = fixture(t);
  for (const id of ["old", "keep", "next"])
    lead("assign", { id, title: id, brief: "Write " + id, paths: [id + ".txt"] });
  handoff("old");
  handoff("keep");
  advancePreview(store, board, root);
  lead("withdraw", { id: "old", revision: board().revision, evidence: "Drop superseded change" });
  handoff("next");
  advancePreview(store, board, root);
  assert.deepEqual(previewStatus(store, board())?.current?.ids.toSorted(), ["keep", "next"]);
  assert.deepEqual(previewQueue(store, board()), {});
});

test("independent preview handoffs converge across all three-change orders and withdrawal subsets", async (t) => {
  const ids = ["a", "b", "c"];
  for (const first of ids) {
    for (const second of ids.filter((id) => id !== first)) {
      const third = ids.find((id) => id !== first && id !== second)!;
      for (let mask = 0; mask < 8; mask++) {
        await t.test(`${first}${second}${third} withdrawals ${mask}`, (t) => {
          const { store, root, board, lead, handoff } = fixture(t);
          for (const id of [...ids, "last"])
            lead("assign", { id, title: id, brief: "Write " + id, paths: [id + ".txt"] });
          for (const id of [first, second, third]) {
            handoff(id);
            advancePreview(store, board, root);
          }
          const expected = ["last"];
          ids.forEach((id, index) => {
            if (mask & (1 << index))
              lead("withdraw", { id, revision: board().revision, evidence: "Drop change" });
            else expected.push(id);
          });
          handoff("last");
          advancePreview(store, board, root);
          const preview = previewStatus(store, board())!;
          assert.deepEqual(preview.current?.ids.toSorted(), expected.toSorted());
          assert.deepEqual(readdirSync(preview.path).sort(), expected.map((id) => id + ".txt").sort());
          advancePreview(store, board, root);
          assert.equal(previewStatus(store, board())?.version, preview.version);
        });
      }
    }
  }
});

test("one owner and an independent worker deliver into one preview without Git branches", (t) => {
  const { store, root, board, lead, handoff, actor } = fixture(t);
  const self = { id: "layout", title: "Layout", brief: "Adjust layout", paths: ["layout.txt"], self: true };
  assert.equal("assignment" in lead("assign", self), false, "a self assignment has no dispatch receipt");
  lead("assign", { ...self, brief: "Adjust layout and keyboard focus" });
  lead("assign", { id: "copy", title: "Copy", brief: "Write copy", paths: ["copy.txt"] });
  assert.throws(() => lead("assign", { ...self, paths: ["copy.txt"] }), /overlaps assignment copy/);
  assert.throws(() => lead("write", { id: "copy", path: "copy.txt", version: null, text: "Wrong writer" }), /assigned contributor/);
  const lease = contributorKey(actor.threadId, actor.checkout, "layout");
  assert.throws(() => sharedProjectWork(store, {
    ...actor, parentId: actor.threadId, threadId: "thread:delegated-task:command%3Amcp%3Acredential%3Adelegate-task%3A" + lease,
  }, { action: "write", id: "layout", path: "layout.txt", version: null, text: "Wrong writer" }), /assigned contributor/);
  lead("write", { id: "layout", path: "layout.txt", version: null, text: "layout" });
  assert.throws(() => lead("assign", { ...self, paths: ["replace.txt"] }), /recorded work/);
  lead("handoff", { id: "layout", evidence: "Layout passes the focused check." });
  handoff("copy");
  advancePreview(store, board, root);
  const preview = previewStatus(store, board())!;
  assert.deepEqual(preview.current!.ids.toSorted(), ["copy", "layout"]);
  assert.equal(readFileSync(join(preview.path, "layout.txt"), "utf8"), "layout");
  assert.equal(readFileSync(join(preview.path, "copy.txt"), "utf8"), "copy");
  assert.equal(board().index, "");
  assert.equal(previewBoards(store, "local", "p", [actor.parentId]).length, 1);
});

test("a focused edit and its follow-up use one owner and update the same preview", (t) => {
  const { store, root, board, lead } = fixture(t);
  let previewPath: string | undefined;
  for (const [id, text] of [["initial", "Dialog"], ["followup", "Poll results"]]) {
    const claim = lead("assign", { id, title: text, brief: text, paths: ["title.txt"], self: true });
    assert.equal("assignment" in claim, false);
    const file = board().assignments.find((item) => item.id === id)!.files[0]!;
    lead("write", { id, path: file.path, version: file.base, text });
    lead("handoff", { id, evidence: "Title updated" });
    lead("integrate", { id, revision: board().revision });
    advancePreview(store, board, root);
    const preview = previewStatus(store, board())!;
    if (previewPath) assert.equal(preview.path, previewPath);
    previewPath = preview.path;
    assert.equal(readFileSync(join(preview.path, "title.txt"), "utf8"), text);
  }
  assert.ok(board().assignments.every((item) => item.self && !item.taskId));
});

test("a replacement can integrate saved edits in the managed workspace", (t) => {
  const { store, root, board, activity, lead, handoff } = fixture(t);
  lead("assign", { id: "old", title: "Original", brief: "Change a file", paths: ["old.txt"] });
  handoff("old");
  lead("withdraw", { id: "old", revision: board().revision, evidence: "Reassign saved changes" });
  lead("assign", { id: "replacement", title: "Continue", brief: "Check the saved change",
    sourceId: "old", self: true, paths: ["old.txt"] });
  lead("handoff", { id: "replacement", evidence: "Checked original edit" });
  lead("integrate", { id: "replacement", revision: board().revision, evidence: "Verified" });
  advancePreview(store, board, root);
  assert.deepEqual(activity().workspacePreviewActivity, []);
  const preview = previewStatus(store, board())!;
  assert.deepEqual(preview.current?.ids, ["replacement"]);
  assert.equal(readFileSync(join(preview.path, "old.txt"), "utf8"), "old");
});

test("the exact owner continues an unpublished review without losing its snapshot", (t) => {
  const { store, root, board, lead, handoff } = fixture(t);
  lead("assign", { id: "change", title: "Change", self: true, brief: "Add a file", paths: ["change.txt"] });
  lead("write", { id: "change", path: "change.txt", version: null, text: "one" });
  lead("handoff", { id: "change", evidence: "The change is ready." });
  lead("integrate", { id: "change", revision: board().revision, evidence: "Reviewed the proposal." });
  advancePreview(store, board, root);
  lead("finish", { revision: board().revision, evidence: "Checked the original changes." });
  const reviewed = board();
  assert.throws(() => lead("continue", { revision: reviewed.revision, snapshot: "wrong" }), /exact managed snapshot/);
  lead("continue", { revision: reviewed.revision, snapshot: reviewed.head });
  assert.equal(board().completed, undefined);
  assert.equal(board().head, reviewed.head);
  assert.equal(board().reviewHistory?.[0]?.snapshot, reviewed.head);
  lead("assign", { id: "followup", title: "Follow-up", brief: "Change copy", paths: ["followup.txt"] });
  handoff("followup");
  advancePreview(store, board, root);
  assert.deepEqual(previewStatus(store, board())?.current?.ids.toSorted(), ["change", "followup"]);
});
