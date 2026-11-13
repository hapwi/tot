import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { PersonaThreads } from "../src/chat/persona-threads.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";

test("a persona's reply is checked the moment its thread changes, not on the next poll", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-live-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save({ id: "designer", name: "Designer", instructions: "Create requested images." });
  let reads = 0;
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({}),
    nativeMcp: { bindPersonaBrowser() {} },
    rpc: {
      request: async () => {
        reads++;
        return { runs: [], turnItems: [], messages: [] };
      },
    },
    command: async () => {},
    recordFact: async () => ({}),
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
  const threads = new PersonaThreads(main as never, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const sent = await threads.send("designer", "Draw the logo", "main-request");
  assert.equal(streams.mock.callCount(), 1, "one live stream while a reply is pending");
  const before = reads;
  onItem!({
    kind: "thread.updated",
    sequence: 1,
    location: "active",
    thread: { id: "unrelated-thread" },
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(reads, before, "another thread's change is ignored");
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
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(
    reads,
    before + 1,
    "the persona thread is read at once, once for a burst of updates",
  );
});
