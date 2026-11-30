import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  advancePreview,
  hasRetainedPreview,
  previewBoards,
  previewCatalog,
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

test("blocked handoffs and interrupted preview updates clear after reconciliation", (t) => {
  const { store, root, board, activity, lead, handoff } = fixture(t);
  assert.equal(hasRetainedPreview(store, board()), false);
  lead("assign", { id: "base", title: "Base", brief: "Write base", paths: ["base.txt"] });
  lead("assign", { id: "copy", title: "Copy", brief: "Write copy", paths: ["copy.txt"], dependsOn: ["base"] });
  handoff("copy");
  assert.equal(hasRetainedPreview(store, board()), true);
  assert.deepEqual(activity().workspacePreviewActivity, []);
  advancePreview(store, board, root);
  assert.deepEqual(activity().workspacePreviewActivity, [
    { owner: "owner", title: "Desktop fixes", state: "blocked" },
  ]);
  assert.equal(previewCatalog(store, [board()])[0]!.title, "Desktop fixes");
  const legacy = { ...board(), branch: "Project workspace" };
  assert.equal(previewCatalog(store, [legacy])[0]!.title, "Base");
  handoff("base");
  advancePreview(store, board, root);
  const preview = previewStatus(store, board())!;
  assert.deepEqual(preview.current!.ids.toSorted(), ["base", "copy"]);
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
