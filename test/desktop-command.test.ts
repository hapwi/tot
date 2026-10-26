import test from "node:test";
import assert from "node:assert/strict";
import { desktopCommand } from "../web/src/lib/browser/desktop-command.ts";
import type { DesktopBridge, DesktopSnapshot } from "../web/src/lib/workbench-bridge.ts";

const snapshot = (id: string) => ({ nativePreview: true, platform: "darwin", activeTabId: id,
  tabs: [{ id }] }) as DesktopSnapshot;

test("a closed old tab's late error refreshes inventory without marking the working page failed or replaying", async () => {
  let current = snapshot("old");
  let calls = 0;
  const bridge = { getState: async () => snapshot("working") } as DesktopBridge;
  const error = await desktopCommand(bridge, async () => {
    calls++;
    throw Error("Error invoking remote method 'tot:desktop': Error: This preview tab has closed.");
  }, { tabId: "old", current: () => current, accept: value => { current = value; }, isCurrent: () => true });
  assert.equal(error, null);
  assert.equal(current.activeTabId, "working");
  assert.equal(calls, 1);
});

test("actual errors and an unconfirmed closed-tab error stay visible", async () => {
  for (const message of ["Navigation failed", "This preview tab has closed."]) {
    const current = snapshot("working");
    const error = await desktopCommand({ getState: async () => current } as DesktopBridge,
      async () => { throw Error(message); }, { tabId: "working", current: () => current,
        accept() {}, isCurrent: () => true });
    assert.equal(error, message);
  }
  const error = await desktopCommand({ getState: async () => { throw Error("Disconnected"); } } as unknown as DesktopBridge,
    async () => { throw Error("This preview tab has closed."); }, { tabId: "old", current: () => snapshot("working"),
      accept() {}, isCurrent: () => true });
  assert.equal(error, "This preview tab has closed.");
});

test("a superseded command cannot replace a newer command's result with an old failure", async () => {
  const error = await desktopCommand({} as DesktopBridge, async () => { throw Error("Old failure"); }, {
    tabId: "old", current: () => snapshot("working"), accept() {}, isCurrent: () => false,
  });
  assert.equal(error, undefined);
});
