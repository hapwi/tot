import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { NativePush } from "../src/native-push.ts";
import type { PairedDevice } from "../src/shared/pairing.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-apple-push-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const file = join(directory, "apple.json");
  writeFileSync(
    file,
    JSON.stringify({
      keyId: "TESTKEY123",
      teamId: "TESTTEAM12",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
    }),
  );
  let clock = Date.now();
  let active = true;
  let result = 200;
  const sent: { token: string; payload: any }[] = [];
  const device = { deviceId: "phone", revokedAt: null } as PairedDevice;
  const pairing = {
    instanceId: "instance",
    devices: () => [device],
    active: (value: PairedDevice | null | undefined): value is PairedDevice =>
      active && value === device,
  };
  const push = new NativePush(
    store,
    pairing,
    { TOT_APNS_CREDENTIALS_FILE: file },
    async (token, payload) => {
      sent.push({ token, payload: JSON.parse(payload) });
      return result;
    },
    () => clock,
  );
  store.db.exec("CREATE TABLE push_events (id TEXT PRIMARY KEY, observed_at INTEGER)");
  const event = {
    id: "event",
    kind: "completed",
    environmentId: "computer",
    threadId: "worker",
    runId: "run",
    workId: "task",
  };
  const observe = (id = event.id) =>
    store.db.prepare("INSERT OR IGNORE INTO push_events VALUES (?,?)").run(id, clock);
  return {
    store,
    push,
    sent,
    event,
    observe,
    tick: () => {
      clock += 60000;
    },
    revoke: () => {
      active = false;
    },
    result: (code: number) => {
      result = code;
    },
  };
}

test("Apple push retains exact routing, uses generic text, deduplicates and refreshes device tokens", async (t) => {
  const f = fixture(t);
  assert.equal(f.push.status("phone").configured, true);
  f.push.register("phone", { token: "a".repeat(64) });
  f.observe();
  await f.push.event(f.event, "Work finished. Open Tot.");
  await f.push.event(f.event, "Work finished. Open Tot.");
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].payload.tot.workId, "task");
  assert.equal(f.sent[0].payload.tot.environmentId, "computer");
  assert.equal(f.sent[0].payload.tot.runId, "run");
  assert.equal(f.sent[0].payload.aps.alert.body, "Work finished. Open Tot.");
  assert.equal(JSON.stringify(f.push.status("phone")).includes("a".repeat(64)), false);
  f.push.register("phone", { token: "b".repeat(64) });
  f.observe("next");
  await f.push.event({ ...f.event, id: "next" }, "Another result.");
  assert.equal(f.sent[1].token, "b".repeat(64));
});

test("focused, disabled and revoked devices receive no Apple notifications", async (t) => {
  const f = fixture(t);
  assert.throws(() => f.push.register("other", { token: "a".repeat(64) }), /Pair this device/);
  f.push.register("phone", { token: "a".repeat(64), focused: true });
  f.observe();
  await f.push.event(f.event, "Finished.");
  assert.equal(f.sent.length, 0);
  f.push.focus("phone", false);
  f.revoke();
  f.observe("revoked");
  await f.push.event({ ...f.event, id: "revoked" }, "Finished.");
  assert.equal(f.sent.length, 0);
  assert.equal(f.push.status("phone").subscribed, false);
});

test("transient Apple failures retry from durable delivery state, expired tokens are removed", async (t) => {
  const f = fixture(t);
  f.push.register("phone", { token: "a".repeat(64) });
  f.result(503);
  f.observe();
  await f.push.event(f.event, "Finished.");
  assert.equal(f.sent.length, 1);
  await f.push.drain();
  assert.equal(f.sent.length, 1);
  f.tick();
  f.result(200);
  await f.push.drain();
  assert.equal(f.sent.length, 2);
  f.observe("expired");
  f.result(410);
  await f.push.event({ ...f.event, id: "expired" }, "Finished.");
  assert.equal(f.push.status("phone").subscribed, false);
});

test("native categories mute retries and route named routine alerts to the saved occurrence", async (t) => {
  const f = fixture(t);
  f.push.register("phone", { token: "a".repeat(64) });
  f.result(503);
  f.observe();
  await f.push.event(f.event, "Work finished.", "AirPlay");
  f.push.register("phone", { categories: ["routines"] });
  f.tick();
  f.result(200);
  await f.push.drain();
  assert.equal(f.sent.length, 1);
  f.observe("routine");
  await f.push.event(
    {
      ...f.event,
      id: "routine",
      kind: "routine-succeeded",
      routineId: "morning",
      routineRunId: "today",
    },
    "Routine finished.",
    "Morning briefing",
  );
  assert.deepEqual(f.sent[1].payload.aps.alert, {
    title: "Morning briefing",
    body: "Routine finished.",
  });
  assert.equal(f.sent[1].payload.tot.routineRunId, "today");
  assert.deepEqual(f.push.status("phone").categories, ["routines"]);
});

test("room mentions respect attention preferences and only deliver once", async t => {
  const f = fixture(t);
  f.push.register("phone", { token: "a".repeat(64) });
  f.push.register("phone", { categories: ["attention"] });
  const event = { id: "mention-1", kind: "room-mention", environmentId: "computer", threadId: "group-1" };
  f.observe(event.id);
  await f.push.event(event, "Open Chats to reply.", "Distribution");
  await f.push.event(event, "Open Chats to reply.", "Distribution");
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0]?.payload.tot.threadId, "group-1");
  f.push.register("phone", { categories: ["replies"] });
  f.observe("mention-2");
  await f.push.event({ ...event, id: "mention-2" }, "Open Chats to reply.");
  assert.equal(f.sent.length, 1);
});
