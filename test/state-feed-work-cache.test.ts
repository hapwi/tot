import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { StateProjector } from "../src/state-feed.ts";

test("live work updates reuse unchanged records and invalidate their saved dependencies", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-feed-cache-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const id of ["old", "active"])
    store.put("work", {
      id,
      project_id: "__workspace__",
      coordinator_id: "coordinator",
      request: id,
      prompt: "",
      status: "running",
      activity: "[]",
      created_at: id,
      updated_at: id,
    });
  const projector = new StateProjector({ store } as never);
  const read = () =>
    projector.read(["work"]).work as { id: string; source: unknown; result: string | null }[];
  const before = read();
  const row = store.all("work", "id=?", "active")[0];
  store.put("work", { ...row, result: "new result" });
  const after = read();
  assert.equal(
    after.find((row) => row.id === "old"),
    before.find((row) => row.id === "old"),
  );
  assert.equal(after.find((row) => row.id === "active")?.result, "new result");
  store.set("work-source:old", { backend: "tot-t3", threadId: "thread" });
  assert.deepEqual(read().find((row) => row.id === "old")?.source, {
    backend: "tot-t3",
    threadId: "thread",
  });
  store.set("chat-cursor:unused", 100);
  const stable = read();
  assert.ok(
    stable.every((row, index) => row === read()[index]),
    "cursor bookkeeping does not rebuild historical records",
  );
});

test("the latest unread reply uses the same completed message as paginated history", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-reply-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const projector = new StateProjector({ store } as never);
  for (const [index, id] of ["canonical", "work:result", "streaming", "user"].entries())
    store.put("messages", { id, role: id === "user" ? "user" : "assistant", text: "hello",
      work_id: "work", project_id: "__workspace__", created_at: String(index) });
  store.set("message-source:canonical", { itemId: "item" });
  store.set("message-source:streaming", { streaming: true });
  assert.equal(projector.latestAssistantReplyId(), "canonical");
  const latest = projector.messages(2);
  assert.deepEqual(latest.messages.map(m => m.id), ["streaming", "user"]);
  assert.deepEqual(projector.messages(2, latest.cursor).messages.map(m => m.id), ["canonical"]);
});
