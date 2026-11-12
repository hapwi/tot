import test from "node:test";
import assert from "node:assert/strict";
import { NativeOverlayBarrier } from "../web/src/lib/native-overlay-barrier.ts";
import { createOverlayWatcherCount } from "../web/src/lib/overlay-watchers.ts";

function openBarrier() {
  const barrier = new NativeOverlayBarrier(() => {});
  const surface = barrier.register();
  const watchers = createOverlayWatcherCount(() => barrier.setOpen(false));
  return { barrier, surface, watchers };
}

test("two starts, one stop, barrier stays; second stop clears", () => {
  const { barrier, surface, watchers } = openBarrier();
  const stopFirst = watchers.start();
  const stopSecond = watchers.start();
  barrier.setOpen(true);
  assert.equal(barrier.pending, true);
  stopFirst();
  assert.equal(barrier.pending, true);
  stopFirst();
  assert.equal(barrier.pending, true);
  stopSecond();
  assert.equal(barrier.pending, false);
  surface.dispose();
});

test("the only watcher clears the barrier it opened when it leaves", () => {
  const { barrier, surface, watchers } = openBarrier();
  const stop = watchers.start();
  barrier.setOpen(true);
  assert.equal(barrier.pending, true);
  stop();
  assert.equal(barrier.pending, false);
  surface.dispose();
});
