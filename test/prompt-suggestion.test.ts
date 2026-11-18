import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";

test("the chat thread's predicted next message is kept for its thread and re-enabled from the preference", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-prompt-suggestion-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  // The first connection on a fresh install enables suggestions.
  const requests: [string, unknown][] = [];
  let push: ((item: unknown) => void) | undefined;
  let end: (() => void) | undefined;
  const notified: unknown[] = [];
  const coordinator = {
    store,
    suggestionThread: null as string | null,
    suggestionRetryAt: 0,
    notify: (topics: unknown) => notified.push(topics),
    rpc: {
      request: (tag: string, payload: unknown, options?: { onItem?: (item: unknown) => void }) => {
        requests.push([tag, payload]);
        if (tag !== "orchestration.subscribePromptSuggestion") return Promise.resolve({});
        push = options?.onItem;
        return new Promise<void>((resolve) => (end = resolve));
      },
    },
  };
  T3ChatCoordinator.prototype.followPromptSuggestion.call(coordinator as never, "chat-thread");
  assert.deepEqual(requests, [
    ["server.updateSettings", { patch: { promptSuggestionsEnabled: true } }],
    ["orchestration.subscribePromptSuggestion", { threadId: "chat-thread" }],
  ]);
  push!({ runId: "run-1", text: "  Go ahead and implement it. " });
  assert.deepEqual(store.get("chat-prompt-suggestion"), {
    threadId: "chat-thread",
    runId: "run-1",
    text: "Go ahead and implement it.",
  });
  assert.deepEqual(notified, [["connection"]]);
  assert.equal(
    T3ChatCoordinator.prototype.promptSuggestion.call(coordinator as never, "chat-thread")?.text,
    "Go ahead and implement it.",
  );
  assert.equal(
    T3ChatCoordinator.prototype.promptSuggestion.call(coordinator as never, "other"),
    null,
  );
  push!(null);
  assert.equal(store.get("chat-prompt-suggestion"), null);

  // An ended stream waits before asking again instead of resubscribing every tick.
  end!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(coordinator.suggestionThread, null);
  assert.ok(coordinator.suggestionRetryAt > Date.now());
});
