import test from "node:test";
import assert from "node:assert/strict";
import {
  PersonaOutbox,
  type PersonaSend,
  type ReadPersonaAcceptance,
} from "../web/src/lib/chat/persona-outbox.ts";
import { ChatSession, chatMessageCommand, chatWorking } from "../web/src/lib/chat/session.ts";
import { nativeProjection, nativeThread } from "./fixtures/native-projection.ts";
import type { ChatRpc } from "../web/src/lib/chat/rpc.ts";
import { activityWorking, projectBotDeliveryActivity } from "../web/src/lib/chat/background-activity.ts";

function fixture() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const restore = (readAcceptance?: ReadPersonaAcceptance) =>
    new PersonaOutbox(storage, "receipt", "thread", readAcceptance);
  const message = (id: string): PersonaSend => ({
    command: {
      ...chatMessageCommand({ thread: nativeThread("thread"), text: id, attachments: [] }),
      messageId: id,
    },
    phase: "sending",
    recipient: { id: "reviewer", name: "Reviewer", text: id },
  });
  return { outbox: restore(), restore, message, storage, values };
}

test("persona follow-ups stage durably while an earlier acknowledgement is pending", async () => {
  const f = fixture();
  let acknowledge!: () => void;
  f.outbox.stage(f.message("first"));
  const delivery = f.outbox.deliver(
    "first",
    () =>
      new Promise<void>((resolve) => {
        acknowledge = resolve;
      }),
  );
  f.outbox.stage(f.message("follow-up"));
  assert.deepEqual(
    f.outbox.getState().map((item) => item.command.messageId),
    ["first", "follow-up"],
  );
  assert.equal(JSON.parse(f.values.get("receipt")!).length, 2);
  await Promise.resolve();
  acknowledge();
  await delivery;
  assert.equal(f.outbox.getState()[0].phase, "accepted");
  assert.deepEqual(
    f
      .restore()
      .getState()
      .map((item) => item.command.messageId),
    ["follow-up"],
  );
});

test("a main-thread echo is not a persona delivery receipt; explicit retry retains recipient, IDs and attachments", async () => {
  const f = fixture(),
    message = f.message("original");
  message.command.attachments = [
    { type: "image", id: "image", name: "test.png", mimeType: "image/png", sizeBytes: 40 },
  ];
  message.command.context = {
    version: 1,
    records: [{ kind: "reply", label: "original question" }],
  } as never;
  f.outbox.stage(message);
  f.outbox.observe(new Set(["original"]));
  assert.equal(f.outbox.getState().length, 1, "recordFact does not establish specialist delivery");
  await assert.rejects(
    f.outbox.deliver("original", async () => {
      throw new Error("lost acknowledgement");
    }),
  );
  const restored = f.restore();
  assert.equal(restored.getState()[0].phase, "unconfirmed");
  let received: PersonaSend | undefined;
  await restored.deliver("original", async (item) => {
    received = item;
  });
  assert.deepEqual(received?.command, message.command);
  assert.deepEqual(received?.recipient, message.recipient);
  restored.observe(new Set(["original"]));
  assert.deepEqual(restored.getState(), []);
  assert.equal(f.values.has("receipt"), false);
});

test("double retry shares the exact in-flight delivery and a storage failure never stages a send", async () => {
  const f = fixture();
  f.outbox.stage(f.message("first"));
  let calls = 0;
  const send = async () => {
    calls++;
  };
  const first = f.outbox.deliver("first", send);
  assert.equal(first, f.outbox.deliver("first", send));
  await first;
  assert.equal(calls, 1);
  f.storage.setItem = () => {
    throw new Error("storage full");
  };
  assert.throws(() => f.outbox.stage(f.message("second")), /storage full/);
  assert.equal(f.outbox.getState().length, 1);
});

test("an acceptance receipt reconciles a timed-out or restored persona send without resend", async () => {
  const f = fixture();
  const accepted = new Set<string>();
  const read = async (item: PersonaSend) => accepted.has(item.command.messageId);
  const outbox = f.restore(read);
  const timeout = new DOMException("signal timed out", "TimeoutError");
  outbox.stage(f.message("reached"));
  await outbox.deliver("reached", async () => {
    accepted.add("reached");
    throw timeout;
  });
  assert.equal(outbox.getState()[0].phase, "accepted");
  outbox.stage(f.message("later"));
  await assert.rejects(outbox.deliver("later", async () => { throw timeout; }), /timed out/);
  assert.equal(outbox.getState()[1].phase, "unconfirmed");
  outbox.close();
  const restored = f.restore(read);
  await restored.reconcile();
  assert.equal(restored.getState()[0].phase, "unconfirmed");
  accepted.add("later");
  await restored.reconcile();
  assert.equal(restored.getState()[0].phase, "accepted");
  restored.observe(new Set(["later"]));
  assert.deepEqual(restored.getState(), []);
});

test("the timeline shows staged persona messages immediately without occupying Tot's pending turn", () => {
  const f = fixture();
  const rpc = { close() {} } as ChatRpc;
  const session = new ChatSession("env", "thread", rpc, f.storage);
  session.thread.receive({ kind: "snapshot", snapshotSequence: 1, projection: nativeProjection() });
  session.personas.stage(f.message("first"));
  session.personas.stage(f.message("follow-up"));
  assert.equal(session.getState().optimistic.length, 2);
  assert.equal(session.getState().pending, null);
  assert.equal(chatWorking(session.getState()), false);
  session.thread.receive({ kind: "synchronized" });
  assert.equal(session.getState().personaSends.length, 2);
  session.close();
});

test("closing an old conversation cannot overwrite receipts from a replacement session", async () => {
  const f = fixture();
  let acknowledge!: () => void;
  f.outbox.stage(f.message("first"));
  const delivery = f.outbox.deliver(
    "first",
    () =>
      new Promise<void>((resolve) => {
        acknowledge = resolve;
      }),
  );
  await Promise.resolve();
  f.outbox.close();
  const restored = f.restore();
  restored.stage(f.message("new"));
  acknowledge();
  await delivery;
  assert.deepEqual(
    f
      .restore()
      .getState()
      .map((item) => item.command.messageId),
    ["first", "new"],
  );
});

test("project bot activity distinguishes sending, receipt, host queue and observed execution", async () => {
  const f = fixture();
  const bot = {
    id: "project-bot-calendar",
    name: "Calendar Studio",
    projectBot: true as const,
    projectId: "calendar",
  };
  const staged = f.message("calendar-request");
  staged.recipient = { ...staged.recipient, id: "project:calendar", name: bot.name };
  f.outbox.stage(staged);
  f.outbox.stage(f.message("other-persona"));
  let confirm!: () => void;
  const attempt = f.outbox.deliver(staged.command.messageId, () => new Promise<void>((resolve) => {
    confirm = resolve;
  }));
  const rows = (persona: typeof bot & { queued?: true } = bot) =>
    [...projectBotDeliveryActivity(f.outbox.getState(), [persona])];
  assert.deepEqual(rows(), [[bot.id, { name: bot.name, label: "Sending to Calendar Studio" }]]);
  assert.deepEqual(
    [...projectBotDeliveryActivity(f.outbox.getState(), [])],
    [["project:calendar", { name: bot.name, label: "Sending to Calendar Studio" }]],
  );

  const echoed = new Set([staged.command.messageId]);
  f.outbox.observe(echoed);
  assert.equal(rows()[0][1].label, "Sending to Calendar Studio", "an echo is not acceptance");
  await Promise.resolve();
  confirm();
  await attempt;
  f.outbox.observe(echoed);
  assert.deepEqual(rows(), [[bot.id, { name: bot.name, label: "Received by Calendar Studio" }]]);
  assert.deepEqual(f.restore().getState().map((item) => item.command.messageId), ["other-persona"]);

  const queued = { ...bot, queued: true as const, working: false };
  assert.deepEqual(rows(queued), [[bot.id, { name: bot.name, label: "Queued for Calendar Studio" }]]);
  f.outbox.activityRefreshed(echoed);
  f.outbox.observe(echoed);
  assert.deepEqual(rows(queued), [[bot.id, { name: bot.name, label: "Queued for Calendar Studio" }]]);
  assert.deepEqual(activityWorking({ foregroundWorking: false, rows: [], personas: [queued] }), {
    tot: false, personas: false,
  });
  const running = { ...bot, working: true };
  assert.deepEqual(rows(running), [], "the receipt no longer overrides the native working card");
  assert.deepEqual(activityWorking({ foregroundWorking: false, rows: [], personas: [running] }), {
    tot: false, personas: true,
  });

});

test("an unconfirmed project bot message only shows a receipt after acceptance is reconciled", async () => {
  const f = fixture();
  let accepted = false;
  const outbox = f.restore(async () => accepted);
  const message = f.message("project-reply");
  const bot = {
    id: "project-bot-calendar",
    name: "Calendar Studio",
    projectBot: true as const,
    projectId: "calendar",
  };
  message.recipient = { ...message.recipient, id: bot.id, projectBot: true };
  outbox.stage(message);
  await assert.rejects(
    outbox.deliver(message.command.messageId, async () => { throw new Error("Lost delivery response"); }),
    /Lost delivery response/,
  );
  assert.equal(outbox.getState()[0].phase, "unconfirmed");
  assert.deepEqual([...projectBotDeliveryActivity(outbox.getState(), [bot])], []);
  accepted = true;
  await outbox.reconcile();
  assert.deepEqual([...projectBotDeliveryActivity(outbox.getState(), [bot])], [
    [bot.id, { name: bot.name, label: "Received by Calendar Studio" }],
  ]);
});
