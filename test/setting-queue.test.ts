import test from "node:test";
import assert from "node:assert/strict";
import { SettingQueue } from "../web/src/lib/setting-queue.ts";
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

test("selections change immediately and rapid saves remain in click order", async () => {
  const queue = new SettingQueue({ effort: "high", tier: "standard" });
  const gate = deferred();
  const sent: unknown[] = [];
  const save = async (value: unknown) => {
    sent.push(value);
    if (sent.length === 1) await gate.promise;
  };
  const first = queue.write(
    { ...queue.getSnapshot().value, effort: "low" },
    save,
    (error: unknown) => assert.fail(String(error)),
  );
  assert.equal(queue.getSnapshot().value.effort, "low");
  const second = queue.write(
    { ...queue.getSnapshot().value, tier: "fast" },
    save,
    (error: unknown) => assert.fail(String(error)),
  );
  assert.deepEqual(queue.getSnapshot().value, { effort: "low", tier: "fast" });
  await Promise.resolve();
  assert.equal(sent.length, 1);
  gate.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(sent, [
    { effort: "low", tier: "standard" },
    { effort: "low", tier: "fast" },
  ]);
  assert.equal(queue.getSnapshot().pending, 0);
});

test("a rejected latest choice rolls back to the last successful save", async () => {
  const queue = new SettingQueue("high");
  const errors: unknown[] = [];
  await queue.write(
    "low",
    async () => {},
    (error) => errors.push(error),
  );
  await queue.write(
    "max",
    async () => {
      throw Error("Save failed");
    },
    (error) => errors.push(error),
  );
  assert.equal(queue.getSnapshot().value, "low");
  assert.equal(errors.length, 1);
});

test("an earlier failure and a stale feed cannot overwrite a newer choice", async () => {
  const queue = new SettingQueue("high");
  const gate = deferred();
  const first = queue.write(
    "low",
    async () => {
      await gate.promise;
      throw Error("Rejected");
    },
    () => {},
  );
  const second = queue.write(
    "max",
    async () => {},
    (error: unknown) => assert.fail(String(error)),
  );
  queue.observe("high");
  gate.resolve();
  await first;
  assert.equal(queue.getSnapshot().value, "max");
  await second;
  queue.observe("low");
  assert.equal(queue.getSnapshot().value, "max");
  queue.observe("max");
  queue.observe("medium");
  assert.equal(
    queue.getSnapshot().value,
    "medium",
    "later changes from another client still arrive",
  );
});

test("leaving a model skips queued writes for its old identity", async () => {
  const queue = new SettingQueue("high");
  let writes = 0;
  const pending = queue.write(
    "max",
    async () => {
      writes++;
    },
    (error: unknown) => assert.fail(String(error)),
  );
  queue.setActive(false);
  await pending;
  assert.equal(writes, 0);
  assert.equal(queue.getSnapshot().pending, 0);
});
