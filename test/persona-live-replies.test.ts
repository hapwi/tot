import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { personaThreadsFixture } from "./fixtures/persona-threads.ts";

test("a persona's reply is checked the moment its thread changes, not on the next poll", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const advanceCheck = async () => {
    t.mock.timers.tick(100);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-live-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save({ id: "designer", name: "Designer", instructions: "Create requested images." });
  actAs.save({ id: "writer", name: "Writer", instructions: "Write documentation." });
  const reads: string[] = [];
  const relays: string[] = [];
  let monitor = false;
  let delayRead: (() => Promise<void>) | undefined;
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({}),
    nativeMcp: { bindPersonaBrowser() {} },
    rpc: {
      request: async (_tag: string, input: { threadId: string }) => {
        reads.push(input.threadId);
        await delayRead?.();
        return {
          thread: { id: input.threadId },
          runs: [],
          turnItems: [],
          messages: monitor ? [{
            id: "message:pr-watch:one",
            role: "user",
            createdBy: "agent",
            creationSource: "server",
            threadId: input.threadId,
            notification: {
              source: { kind: "monitor" },
              summary: "#7: merged, watch ended",
              detail: "https://github.com/o/r/pull/7",
            },
          }] : [],
        };
      },
    },
    command: async () => {},
    recordFact: async () => ({}),
    relayPullRequestNotice: async (_message: unknown, id: string) => { relays.push(id); },
  };
  let onItem: ((item: unknown) => void) | undefined;
  const streams = t.mock.method(
    T3ChatClient.prototype,
    "request",
    (tag: string, _input: unknown, options: { onItem?: (item: unknown) => void }) => {
      assert.equal(tag, "orchestration.subscribeShell");
      onItem = options.onItem;
      return new Promise(() => {}); // An open stream.
    },
  );
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  const threads = personaThreadsFixture(main, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const sent = await threads.send("designer", "Draw the logo", "main-request");
  assert.equal(streams.mock.callCount(), 1, "one live stream while a reply is pending");
  const other = await threads.send("writer", "Draft the notes", "other-request");
  assert.ok(sent.threadId && other.threadId);
  const before = reads.length;
  onItem!({
    kind: "thread.updated",
    sequence: 1,
    location: "active",
    thread: { id: "unrelated-thread" },
  });
  await advanceCheck();
  assert.equal(reads.length, before, "another thread's change is ignored");
  onItem!({
    kind: "thread.updated",
    sequence: 2,
    location: "active",
    thread: { id: sent.threadId },
  });
  onItem!({
    kind: "thread.updated",
    sequence: 3,
    location: "active",
    thread: { id: sent.threadId },
  });
  await advanceCheck();
  assert.equal(
    reads.length,
    before + 1,
    "the persona thread is read at once, once for a burst of updates",
  );
  assert.deepEqual(reads.slice(before), [sent.threadId]);

  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    delayRead = () =>
      new Promise<void>((done) => {
        delayRead = undefined;
        release = done;
        resolve();
      });
  });
  const updated = (id: string) => onItem!({ kind: "thread.updated", thread: { id } });
  updated(sent.threadId);
  await advanceCheck();
  await started;
  updated(other.threadId);
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  await advanceCheck();
  assert.deepEqual(reads.slice(before), [sent.threadId, sent.threadId, other.threadId]);

  store.set("act-as-pending:designer", []);
  monitor = true;
  onItem!({ kind: "thread.updated", thread: { id: sent.threadId, pullRequests: [{ number: 7 }] } });
  await advanceCheck();
  assert.deepEqual(relays, ["designer"], "a linked PR's update reaches chat after the persona's request has ended");
});
