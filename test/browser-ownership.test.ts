import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { NativeMcp } from "../src/chat/native-mcp.ts";
import { NO_OWNERSHIP_TRANSFER } from "../src/chat/ownership.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeProjection, nativeRun } from "./fixtures/native-projection.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";

test("a live Tot turn can use the browser after the task it answers for has finished", async (t) => {
  const { coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  let runStatus = "running";
  t.mock.method(chat, "requireSession", () => ({ threadId: "thread" }) as ChatProviderSession);
  // The task finished, so the turn no longer owns it: every task-scoped check refuses.
  t.mock.method(chat, "source", () => ({
    assertCurrent: () => {
      throw new Error(NO_OWNERSHIP_TRANSFER);
    },
    verify: async () => {
      throw new Error(NO_OWNERSHIP_TRANSFER);
    },
  }));
  t.mock.method(chat.rpc, "request", async () =>
    nativeProjection({ runs: [nativeRun("run", "thread", runStatus as never)] }),
  );
  const native = new NativeMcp(chat);
  t.mock.method(native, "client", () => ({
    rpc: async (method: string) =>
      method === "tools/list"
        ? { tools: [{ name: "preview_status" }, { name: "html_preview" }] }
        : { content: [] },
  }));
  const binding = { workId: "work", coordinatorRunId: "run" };
  const claims = { nativeAuthorizationHeader: "private" };
  // Past ownership: it reaches device routing, which this fixture does not set up.
  await assert.rejects(native.call(binding, claims, "tot_browser_status", {}), (error: Error) => {
    assert.notEqual(error.message, NO_OWNERSHIP_TRANSFER);
    assert.match(error.message, /browser is unresolved|browser router is unavailable/);
    return true;
  });
  // Task tools still need the task.
  await assert.rejects(native.call(binding, claims, "html_preview", {}), (error: Error) => {
    assert.equal(error.message, NO_OWNERSHIP_TRANSFER);
    return true;
  });
  // Once the turn has ended, the browser is refused too.
  runStatus = "completed";
  await assert.rejects(native.call(binding, claims, "tot_browser_status", {}), /no longer live/);
});
