import test from "node:test";
import assert from "node:assert/strict";
import { NativeMcp } from "../src/chat/native-mcp.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { nativeProjection } from "./fixtures/native-projection.ts";

test("a native project worker uses its accepted request's exact browser computer and fails closed on missing authority", async t => {
  const projection = nativeProjection();
  const values = new Map<string, unknown>([
    ["workers:work", [{ threadId: projection.thread.id, projectId: projection.thread.projectId,
      environmentId: "tot-host", routingReceipt: "native-mcp:dispatch" }]],
    ["native-mcp:dispatch", { phase: "accepted", environmentId: "tot-host", source: { workId: "request" },
      native: { commandId: "command" }, accepted: { threadId: projection.thread.id } }],
    ["work-client:request", { browserClientId: "mac-browser", nativePreview: true }],
  ]);
  const chat = { store: { all: () => [{ id: "work" }], get: (key: string, fallback?: unknown) => values.get(key) ?? fallback },
    rpc: { runtime: () => ({ environmentId: "tot-host" }) } } as unknown as T3ChatCoordinator;
  const native = new NativeMcp(chat);
  t.mock.method(native, "tools", async () => [{ name: "preview_status" }] as never);
  const calls: unknown[] = [];
  native.browsers = { call: async (client: string, thread: string) => {
    calls.push({ client, thread }); return { content: [] };
  }, callHost: async () => { throw Error("Wrong computer"); } } as never;
  let checked = 0;
  const call = () => native.projectBrowserCall({}, projection, "tot_browser_status", {}, () => {}, async () => { checked++; });
  await call();
  assert.deepEqual(calls, [{ client: "mac-browser", thread: projection.thread.id }]);
  assert.equal(checked, 1);
  await assert.rejects(native.projectBrowserCall({}, projection, "tot_browser_status", {}, () => {}, async () => {
    values.set("work-client:request", { browserClientId: "linux-browser", nativePreview: true });
  }), /browser computer changed/);
  values.set("work-client:request", { browserClientId: "disconnected:mac", nativePreview: true });
  await assert.rejects(call(), /unresolved/);
  values.set("stop:request", true);
  await assert.rejects(call(), /no unambiguous accepted browser computer/);
  values.delete("stop:request");
  values.set("native-mcp:dispatch", { phase: "accepted", environmentId: "external-t3", source: { workId: "request" }, accepted: { threadId: projection.thread.id } });
  await assert.rejects(call(), /no unambiguous accepted browser computer/);
  assert.equal(calls.length, 1, "unresolved, stopped and external executions never borrow another browser");
});
