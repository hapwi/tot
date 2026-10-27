import test from "node:test";
import assert from "node:assert/strict";
import { NativeOverlayBarrier } from "../web/src/lib/native-overlay-barrier.ts";

test("a dialog waits for both the browser and floating composer before appearing", () => {
  const changes: boolean[] = [];
  const barrier = new NativeOverlayBarrier((pending) => changes.push(pending));
  const browser = barrier.register(),
    composer = barrier.register();
  barrier.setOpen(true);
  assert.equal(barrier.pending, true);
  browser.ticket()();
  assert.equal(barrier.pending, true);
  composer.ticket()();
  assert.equal(barrier.pending, false);
  assert.deepEqual(changes, [true, true, false]);
});

test("late acknowledgments cannot uncover a newly opened menu", () => {
  const barrier = new NativeOverlayBarrier(() => {});
  const surface = barrier.register();
  barrier.setOpen(true);
  const old = surface.ticket();
  barrier.setOpen(false);
  barrier.setOpen(true);
  old();
  assert.equal(barrier.pending, true);
  surface.ticket()();
  assert.equal(barrier.pending, false);
});

test("nested menus do not repeat the handoff and unmounted native views release it", () => {
  const barrier = new NativeOverlayBarrier(() => {});
  const first = barrier.register();
  barrier.setOpen(true);
  first.ticket()();
  barrier.setOpen(true);
  assert.equal(barrier.pending, false);
  const next = barrier.register();
  assert.equal(barrier.pending, true);
  next.dispose();
  assert.equal(barrier.pending, false);
  first.dispose();
  barrier.setOpen(false);
  barrier.setOpen(true);
  assert.equal(barrier.pending, false, "ordinary web dialogs never wait on native surfaces");
});
