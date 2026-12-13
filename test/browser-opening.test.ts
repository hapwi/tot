import assert from "node:assert/strict";
import test from "node:test";
import { createPendingBrowser, type PendingBrowser } from "../web/src/components/workbench/browser-opening.ts";
import type { DesktopBridge, DesktopSnapshot } from "../web/src/lib/workbench-bridge.ts";

const key = "current:environment:opening";
const identity = "current:environment";
const snapshot = (instanceId: string | null): DesktopSnapshot => ({
  platform: "linux",
  version: 2,
  nativePreview: true,
  capabilities: ["idempotentCreate"],
  activeTabId: null,
  tabs: [],
  previewHost: instanceId
    ? { instanceId, environmentId: "environment", locality: "service-host" }
    : null,
});
const pending = (): PendingBrowser => ({
  surfaceId: "surface",
  projectId: "project",
  manual: true,
  cancelled: false,
  navigation: null,
  bound: false,
  address: "",
  intent: null,
});
function bridge(...states: DesktopSnapshot[]) {
  const requests: Parameters<DesktopBridge["createPreview"]>[0][] = [];
  const api = {
    getState: async () => states.shift() ?? snapshot("current"),
    createPreview: async (input: Parameters<DesktopBridge["createPreview"]>[0]) => {
      requests.push(input);
      return {
        ...snapshot("current"),
        tabs: [{ id: "tab", creationKey: key }],
      };
    },
    command: async () => assert.fail("No tab should be closed during a same-host reconnect"),
  } as unknown as DesktopBridge;
  return { api, requests };
}

test("opening after update waits for the selected host and ignores a stale desktop snapshot", async () => {
  const { api, requests } = bridge(snapshot(null), snapshot("current"));
  assert.equal(await createPendingBrowser(key, pending(), api, snapshot("old"), identity), "tab");
  assert.deepEqual(requests, [{
    url: "about:blank", projectId: "project", activate: false, creationKey: key, expectedHost: identity,
  }]);
});

test("a pending opening can retry after reconnect, but never creates a tab on another host", async () => {
  const { api, requests } = bridge(snapshot(null), snapshot(null), snapshot("different"), snapshot("current"));
  const opening = pending();
  await assert.rejects(createPendingBrowser(key, opening, api, snapshot("old"), identity), /reconnecting/);
  await assert.rejects(createPendingBrowser(key, opening, api, snapshot("old"), identity), /connection changed/);
  assert.equal(requests.length, 0);
  assert.equal(await createPendingBrowser(key, opening, api, snapshot("old"), identity), "tab");
  assert.equal(requests.length, 1);
});
