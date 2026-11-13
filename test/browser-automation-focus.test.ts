import test from "node:test";
import assert from "node:assert/strict";
import { BrowserAutomationFocus } from "../desktop/browser-automation-focus.ts";

test("background tabs focus independently; only capture needs a composited surface", async () => {
  const focus: boolean[] = [],
    paint: boolean[] = [],
    other: boolean[] = [];
  const tab = new BrowserAutomationFocus(
    async (value) => {
      focus.push(value);
    },
    (value) => paint.push(value),
  );
  const second = new BrowserAutomationFocus(
    async (value) => {
      other.push(value);
    },
    () => {},
  );
  await tab.run(async () => assert.deepEqual(focus, [true]));
  assert.deepEqual(paint, []);
  await tab.run(async () => assert.deepEqual(paint, [true]), true);
  assert.deepEqual(paint, [true, false]);
  assert.deepEqual(other, []);
  await second.run(async () => {});
  tab.close();
  second.close();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(focus, [true, false]);
  assert.deepEqual(other, [true, false]);
});
test("overlapping captures and stream holds release only their own painting", async () => {
  const paint: boolean[] = [];
  const tab = new BrowserAutomationFocus(
    async () => {},
    (value) => paint.push(value),
  );
  let finish!: () => void;
  const first = tab.run(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    true,
  );
  await new Promise((resolve) => setImmediate(resolve));
  await tab.run(async () => {}, true);
  assert.deepEqual(paint, [true]);
  tab.stream("viewer", true);
  finish();
  await first;
  assert.deepEqual(paint, [true]);
  tab.stream("viewer", false);
  assert.deepEqual(paint, [true, false]);
  tab.close();
});
test("released connections remove capture holds, and late replies cannot change a new owner", async () => {
  const paint: boolean[] = [];
  const tab = new BrowserAutomationFocus(
    async () => {},
    (value) => paint.push(value),
  );
  let finish!: () => void;
  const previous = tab.run(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    true,
  );
  await new Promise((resolve) => setImmediate(resolve));
  tab.reset();
  assert.deepEqual(paint, [true, false]);
  tab.stream("new-owner", true);
  finish();
  await previous;
  assert.deepEqual(paint, [true, false, true]);
  tab.close();
  assert.deepEqual(paint, [true, false, true, false]);
  await assert.rejects(
    tab.run(async () => {}),
    /closed/,
  );
});
