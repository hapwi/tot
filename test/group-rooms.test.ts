import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GroupRooms, MAX_HOPS, mentionedMembers, TOT_MEMBER } from "../src/chat/group-rooms.ts";
import { Store } from "../src/store.ts";

const members = [
  { id: "nova", name: "Nova", description: "Writes copy" },
  { id: "nova-pro", name: "Nova Pro" },
  { id: "project-bot-pickem", name: "nfl-pickem", projectBot: true },
];

function rooms(t: test.TestContext, classify?: import("../src/chat/group-intent.ts").GroupClassifier, roster = members) {
  const directory = mkdtempSync(join(tmpdir(), "tot-group-rooms-"));
  const store = new Store(directory);
  t.after(() => {
    groups.close();
    store.close?.();
    rmSync(directory, { recursive: true, force: true });
  });
  const sent: { id: string; text: string; sourceId: string; context: string; replyThreadId?: string }[] = [];
  const replies = new Map<string, string>();
  const tot: string[] = [];
  const notifications: string[] = [];
  const alerts: string[] = [];
  const uploads: string[][] = [];
  const groups = new GroupRooms({
    store,
    ...(classify ? { classify } : {}),
    totName: () => "Tot",
    members: () => roster,
    ownerName: () => "Pete",
    onMention: (_room, message) => alerts.push(message.id),
    async send(id, text, sourceId, turn) {
      if (turn.photos) uploads.push(turn.photos.ids);
      sent.push({ id, text, sourceId, context: turn.context, replyThreadId: turn.replyThreadId });
      return { delivered: true, threadId: `thread-${id}`, messageId: `m-${sent.length}` };
    },
    async replyTo(_threadId, messageId) {
      const text = replies.get(messageId);
      return text === undefined ? { state: "working" } : { state: "done", status: "completed", text };
    },
    async submitToTot(text, id) {
      notifications.push(id);
      tot.push(text);
      return true;
    },
    changed() {},
  });
  return { groups, sent, replies, tot, store, uploads, alerts, notifications };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("mentions match the longest member name and ignore code", () => {
  assert.deepEqual(mentionedMembers("@Nova Pro can you check?", members).ids, ["nova-pro"]);
  assert.deepEqual(mentionedMembers("hey @nova, and @nfl-pickem.", members).ids, ["nova", "project-bot-pickem"]);
  assert.deepEqual(mentionedMembers("`@Nova` and email a@nova.com", members).ids, []);
  assert.equal(mentionedMembers("@everyone thoughts?", members).everyone, true);
});

test("a solo project chat sends greetings directly and tracks replies independently of user posts", async t => {
  let calls = 0;
  const { groups, sent, replies } = rooms(t, async () => {
    calls++;
    return { intent: "quiet", recipients: [] };
  });
  const room = groups.create("Cleanup", [], "project-bot-pickem");
  groups.post(room.id, "yo!", "msg-0000000000000101");
  assert.equal(groups.list()[0]?.latestReplyId, undefined);
  await settle();
  assert.deepEqual(sent.map(m => m.id), ["project-bot-pickem"]);
  replies.set("m-1", "Hey!");
  await groups.check();
  const reply = groups.messages(room.id).at(-1)!;
  assert.equal(reply.text, "Hey!");
  groups.post(room.id, "No reply needed", "msg-0000000000000102");
  groups.post(room.id, "stop", "msg-0000000000000103");
  await settle();
  assert.equal(groups.list()[0]?.latestReplyId, reply.id);
  assert.equal(sent.length, 1);
  assert.equal(calls, 0);
});

test("a user post wakes only the mentioned members, or everyone on @everyone", async (t) => {
  const fixture = rooms(t);
  const { groups, sent } = fixture;
  const room = groups.create("Launch", ["nova", "project-bot-pickem", TOT_MEMBER]);
  groups.post(room.id, "@Nova draft the tweet", "msg-0000000000000001");
  await settle();
  assert.deepEqual(sent.map((item) => item.id), ["nova"]);
  assert.match(sent[0]!.context, /Group "Launch"\. You are Nova\./);
  assert.equal(sent[0]!.text, "User · Launch\n@Nova draft the tweet");
  // An informational note is not a request to start another turn.
  groups.post(room.id, "just a note for the room", "msg-0000000000000009");
  await settle();
  assert.equal(sent.length, 1);
  assert.deepEqual(groups.list()[0]!.working, ["nova"], "only the earlier @Nova is still replying");
  const { replies } = fixture;
  replies.set("m-1", "On it, here's the draft.");
  await groups.check();
  groups.post(room.id, "@everyone what does everyone think?", "msg-0000000000000002");
  await settle();
  assert.deepEqual(sent.slice(1).map((item) => item.id), ["nova", "project-bot-pickem"]);
  assert.deepEqual(groups.list()[0]!.working.toSorted(), ["nova", "project-bot-pickem", TOT_MEMBER].toSorted());
});

test("replies land in the room and bot mentions cannot reawaken earlier participants", async (t) => {
  const { groups, sent, replies, tot, notifications } = rooms(t);
  const room = groups.create("Pair", ["nova", "nova-pro", TOT_MEMBER]);
  groups.post(room.id, "@Nova start", "msg-0000000000000003");
  await settle();
  replies.set("m-1", "@Nova Pro your turn");
  await groups.check();
  await settle();
  replies.set("m-2", "@Nova back to you");
  await groups.check();
  await settle();
  assert.deepEqual(sent.map(({ id }) => id), ["nova", "nova-pro"]);
  assert.equal(groups.read(room.id).messages.at(-1)!.text, "@Nova back to you");
  assert.equal(groups.list()[0]!.working.length, 0);

  groups.post(room.id, "@Nova anything else?", "msg-0000000000000004");
  await settle();
  replies.set(`m-${sent.length}`, "(pass)");
  await groups.check();
  assert.equal(sent.at(-1)?.replyThreadId, "thread-nova");
  replies.set(`m-${sent.length}`, "That's everything.");
  await groups.check();
  assert.equal(groups.read(room.id).messages.at(-1)!.text, "That's everything.");

  groups.post(room.id, "@Tot your view?", "msg-0000000000000005");
  await groups.check();
  assert.match(tot.at(-1)!, /Answer in the room with one tot_groups action=post/);
  groups.postAsTot(room.id, "Looks good. @Nova ship it", notifications[0]);
  await settle();
  assert.equal(groups.read(room.id).messages.at(-1)!.author.kind, "bot");
  assert.equal(sent.at(-1)!.id, "nova");
});

test("distinct bot hand-offs still pause at the hop limit", async (t) => {
  const { groups, sent, replies, tot } = rooms(t);
  const room = groups.create("Team", [...members.map(({ id }) => id), TOT_MEMBER]);
  groups.post(room.id, "@Nova start", "msg-0000000000000006");
  await settle();
  for (const reply of ["@Nova Pro please check", "@nfl-pickem confirm", "@Tot report"]) {
    replies.set(`m-${sent.length}`, reply);
    await groups.check();
    await settle();
  }
  assert.equal(sent.length, MAX_HOPS + 1);
  assert.equal(tot.length, 0);
  assert.match(groups.read(room.id).messages.at(-1)!.text, new RegExp(`Paused after ${MAX_HOPS + 1} bot replies`));
});

test("a chat about a project brings its bot in and tells every member who owns the project", async (t) => {
  const { groups, sent } = rooms(t);
  const room = groups.create("", ["nova", TOT_MEMBER], "project-bot-pickem");
  assert.equal(room.name, "nfl-pickem chat");
  assert.deepEqual(room.memberIds, ["nova", TOT_MEMBER, "project-bot-pickem"]);
  assert.deepEqual(groups.list()[0]!.project, { id: "project-bot-pickem", name: "nfl-pickem" });
  assert.throws(() => groups.create("x", ["nova"], "nova"), /project is unavailable/);

  groups.post(room.id, "@everyone How do picks lock?", "msg-0000000000000006");
  await settle();
  assert.match(sent.find((item) => item.id === "nova")!.context, /Project owner: @nfl-pickem/);
  assert.match(sent.find((item) => item.id === "project-bot-pickem")!.context, /Verify project facts/);

  // Removing the project's bot ends the project focus.
  assert.equal(groups.update(room.id, { memberIds: ["nova", TOT_MEMBER] }).projectBotId, undefined);
  assert.equal(groups.update(room.id, { projectBotId: "project-bot-pickem" }).memberIds.includes("project-bot-pickem"), true);
});

test("a member is prompted once while it answers and an echoed reply posts once", async (t) => {
  const { groups, sent, replies } = rooms(t);
  const room = groups.create("Busy", ["nova", "project-bot-pickem", TOT_MEMBER]);
  groups.post(room.id, "@Nova first", "msg-0000000000000011");
  groups.post(room.id, "@Nova second", "msg-0000000000000012");
  await settle();
  assert.deepEqual(sent.map((item) => item.id), ["nova"], "the second mention doesn't prompt Nova again");
  replies.set(`m-${sent.length}`, "Done.");
  await groups.check();
  assert.equal(sent[1]?.text, "User · Busy\n@Nova second");
  await settle();
  replies.set(`m-${sent.length}`, "Done.");
  await groups.check();
  assert.equal(groups.read(room.id).messages.filter((message) => message.text === "Done.").length, 1);
});

test("ordinary follow-ups stay with the speaker and named questions hand off once with the original limits", async t => {
  const { groups, sent, replies } = rooms(t);
  const room = groups.create("Release", ["nova", "nova-pro"], undefined, "Check readiness");
  groups.post(room.id, "Nova Pro, check hosting. Do not deploy.", "msg-0000000000000021");
  await settle();
  replies.set("m-1", "Nova, can you verify the URL?");
  await groups.check();
  assert.deepEqual(sent.map(m => m.id), ["nova-pro", "nova"]);
  assert.match(sent[1]!.context, /Do not deploy/);
  assert.match(sent[1]!.context, /Check readiness/);
  assert.equal(sent[1]!.text, "Nova Pro · Release\nNova, can you verify the URL?");
  replies.set("m-2", "@Nova Pro, can you confirm?");
  await groups.check();
  assert.equal(sent.length, 2);
  groups.post(room.id, "What about Linux?", "msg-0000000000000022");
  assert.equal(sent.at(-1)?.id, "nova");
  assert.doesNotMatch(sent.at(-1)!.context, /Do not deploy|verify the URL|can you confirm/);
});

test("parallel handoffs wake a shared peer once and do not replay old answers", async t => {
  const { groups, sent, replies } = rooms(t);
  const room = groups.create("Team", members.map(m => m.id));
  groups.post(room.id, "@Nova @Nova Pro check", "msg-0000000000000031");
  await settle();
  replies.set("m-1", "@nfl-pickem can you verify?");
  replies.set("m-2", "@nfl-pickem can you check?");
  await groups.check();
  assert.equal(sent.length, 3);
  replies.set("m-3", "large".repeat(3000));
  await groups.check();
  groups.post(room.id, "hey guys", "msg-0000000000000032");
  await settle();
  assert.equal(sent.length, 6);
  for (const input of sent.slice(3)) {
    assert.equal(input.text, "User · Team\nhey guys");
    assert.ok(input.context.length < 1200);
  }
  groups.post(room.id, "okay everyone stop", "msg-0000000000000033");
  assert.deepEqual(groups.list()[0]!.working, []);
  assert.equal(sent.length, 6);
});

test("closing keeps history, cancels queued deliveries and requires reopening before new posts", async t => {
  const { groups, sent, replies } = rooms(t);
  const room = groups.create("Release", ["nova"]);
  groups.post(room.id, "Check", "msg-0000000000000041");
  groups.post(room.id, "More", "msg-0000000000000042");
  await settle();
  groups.update(room.id, { closed: true });
  replies.set("m-1", "Late");
  await groups.check();
  assert.equal(sent.length, 1);
  assert.deepEqual(groups.read(room.id).messages.map(m => m.text), ["Check", "More"]);
  assert.throws(() => groups.post(room.id, "Test", "msg-0000000000000043"), /Reopen/);
  assert.throws(() => groups.postAsTot(room.id, "Test"), /Reopen/);
  groups.update(room.id, { closed: false, goal: "Find remaining blockers" });
  groups.post(room.id, "Test", "msg-0000000000000043");
  assert.match(sent[1]!.context, /Find remaining blockers/);
  assert.throws(() => groups.update(room.id, { goal: "x".repeat(501) }), /500/);
  groups.delete(room.id);
  assert.throws(() => groups.read(room.id), /no longer exists/);
});

test("semantic selection uses roles and room context, but only forwards the actual post", async t => {
  const inputs: string[] = [];
  const { groups, sent, replies } = rooms(t, async (_, context) => {
    inputs.push(context);
    return { intent: "answer", recipients: ["m0"] };
  });
  const room = groups.create("Launch", ["nova", "project-bot-pickem"], undefined, "Polish the launch page");
  groups.post(room.id, "@nfl-pickem verify the URL", "msg-0000000000000050");
  await settle();
  assert.equal(inputs.length, 0);
  replies.set("m-1", "Verified the URL.");
  await groups.check();
  const question = "Could the writer tighten the headline based on that?";
  groups.post(room.id, question, "msg-0000000000000051");
  assert.equal(groups.list()[0]?.routing, true);
  await settle();
  assert.equal(groups.list()[0]?.routing, false);
  assert.deepEqual(sent.map(item => item.id), ["project-bot-pickem", "nova"]);
  assert.equal(sent[1]!.text, "User · Launch\n" + question);
  const input = JSON.parse(inputs[0]!);
  assert.equal(input.goal, room.goal);
  assert.equal(input.eligible[0].description, "Writes copy");
  assert.equal(input.prior.at(-1).text, "Verified the URL.");
  assert.equal(input.latest.text, question);
  assert.equal(inputs.length, 1);
});

test("a teammate can request an untagged handoff but cannot wake the same speaker again", async t => {
  const inputs: string[] = [];
  const { groups, sent, replies } = rooms(t, async (_, context) => {
    inputs.push(context);
    return { intent: "answer", recipients: ["m0"] };
  });
  const room = groups.create("Release", ["nova", "project-bot-pickem"]);
  groups.post(room.id, "@Nova review the headline. No changes.", "msg-0000000000000060");
  await settle();
  replies.set("m-1", "I have the copy. Is the page owner able to verify the download URL?");
  await groups.check();
  await settle();
  assert.equal(sent[1]?.id, "project-bot-pickem");
  assert.match(sent[1]!.context, /No changes/);
  assert.deepEqual(JSON.parse(inputs[0]!).eligible.map((m: { name: string }) => m.name), ["nfl-pickem"]);
  replies.set("m-2", "@Nova can you check again?");
  await groups.check();
  assert.equal(sent.length, 2);
  assert.equal(inputs.length, 1);
});

test("stop, close, removal and deletion invalidate late routing decisions", async t => {
  for (const action of ["stop", "close", "remove", "delete"]) {
    const decision = Promise.withResolvers<unknown>();
    const { groups, sent } = rooms(t, () => decision.promise);
    const room = groups.create("Team", ["nova", "nova-pro"]);
    groups.post(room.id, "Can our copywriter help?", "msg-0000000000000070");
    if (action === "stop") groups.stop(room.id);
    if (action === "close") groups.update(room.id, { closed: true });
    if (action === "remove") groups.update(room.id, { memberIds: ["nova-pro"] });
    if (action === "delete") groups.delete(room.id);
    decision.resolve({ intent: "answer", recipients: ["m0"] });
    await settle();
    assert.equal(sent.length, 0, action);
  }
});

test("explicit follow-ups wait for earlier routing and quiet, clarify and stop start no turns", async t => {
  const first = Promise.withResolvers<unknown>();
  const decisions = ["quiet", "clarify", "stop"];
  const { groups, sent, replies } = rooms(t, async (_, context) =>
    JSON.parse(context).latest.text === "First?" ? first.promise : { intent: decisions.shift(), recipients: [] });
  const room = groups.create("Team", ["nova", "nova-pro"]);
  groups.post(room.id, "First?", "msg-0000000000000080");
  groups.post(room.id, "@Nova second", "msg-0000000000000081");
  assert.equal(sent.length, 0);
  first.resolve({ intent: "answer", recipients: ["m0"] });
  await settle();
  assert.equal(sent.length, 1);
  replies.set("m-1", "(pass)");
  await groups.check();
  assert.equal(sent[1]?.text, "User · Team\n@Nova second");
  for (const text of ["Just sharing this for context", "How about that?", "Let's leave it here"]) {
    groups.post(room.id, text, "msg-" + String(sent.length + decisions.length).padStart(16, "0"));
    await settle();
  }
  assert.equal(sent.length, 2);
  assert.deepEqual(groups.list()[0]?.working, []);
  assert.ok(groups.messages(room.id).some(m => m.author.kind === "system" && m.text.includes("Who should")));
});

test("untrusted selection cannot invent recipients or bypass a user exclusion", async t => {
  const { groups, sent } = rooms(t, async () => ({ intent: "answer", recipients: ["m1", "outside"] }));
  const room = groups.create("Team", ["nova", "nova-pro"]);
  groups.post(room.id, "@everyone except Nova, check this", "msg-0000000000000090");
  await settle();
  assert.equal(sent.length, 0);
  assert.equal(groups.messages(room.id).at(-1)?.author.kind, "system");
});

test("provider failure keeps explicit bot handoffs working and does not broadcast exclusions", async t => {
  const { groups, sent, replies } = rooms(t, async () => { throw new Error("unavailable"); });
  const room = groups.create("Launch", ["nova", "nova-pro"]);
  groups.post(room.id, "@Nova Check copy", "msg-0000000000000100");
  await settle();
  replies.set("m-1", "@Nova Pro please check the figures");
  await groups.check();
  await settle();
  assert.equal(sent[1]?.id, "nova-pro");
  groups.post(room.id, "@everyone except Nova, check facts", "msg-0000000000000101");
  await settle();
  assert.equal(sent.length, 2);
  assert.equal(groups.messages(room.id).at(-1)?.author.kind, "system");
});

test("a quick follow-up reaches the last speaker without routing, even across an unaddressed note and a gap", async t => {
  let calls = 0;
  const { groups, store, sent, replies } = rooms(t, async () => {
    calls++;
    return { intent: "quiet", recipients: [] };
  });
  const room = groups.create("Hosting", ["nova", "project-bot-pickem"]);
  store.set(`group-room-messages:${room.id}`, [{
    id: "old", author: { kind: "bot", id: "project-bot-pickem", name: "nfl-pickem" },
    text: "Downloads are on hold.", createdAt: new Date(Date.now() - 48 * 60_000).toISOString(),
  }]);
  groups.post(room.id, "I don't think we need a hold. Still don't do anything.", "msg-0000000000000111");
  await settle();
  groups.post(room.id, "does that make sense ?", "msg-0000000000000112");
  assert.equal(calls, 1);
  assert.equal(groups.list()[0]?.routing, false);
  assert.deepEqual(sent.map(m => m.id), ["project-bot-pickem"]);
  assert.match(sent[0]!.context, /Downloads are on hold.*Still don't do anything/);
  assert.doesNotMatch(sent[0]!.context, /pass/i);
  await settle();
  replies.set("m-1", "(pass)");
  groups.onThreadFinished("thread-project-bot-pickem");
  await settle();
  assert.equal(sent[1]?.replyThreadId, "thread-project-bot-pickem");
  assert.equal(sent[1]?.sourceId, sent[0]!.sourceId + ":answer");
  assert.doesNotMatch(sent[1]!.text, /does that make sense/);
  replies.set("m-2", "Yes. I'll leave things as they are.");
  groups.onThreadFinished("thread-project-bot-pickem");
  await settle();
  assert.equal(groups.messages(room.id).at(-1)?.text, replies.get("m-2"));
  assert.deepEqual(groups.list()[0]?.working, []);
  assert.equal(calls, 1);
});

test("a named user question cannot disappear after two empty replies", async t => {
  let calls = 0;
  const { groups, sent, replies } = rooms(t, async () => { calls++; return null; });
  const room = groups.create("Team", ["nova", "nova-pro"]);
  groups.post(room.id, "Nova Pro, what changed?", "msg-0000000000000121");
  await settle();
  replies.set("m-1", "");
  replies.set("m-2", "(pass)");
  await groups.check();
  await groups.check();
  await groups.check();
  assert.equal(calls, 0);
  assert.deepEqual(sent.map(m => m.id), ["nova-pro", "nova-pro"]);
  assert.match(groups.messages(room.id).at(-1)!.text, /couldn't reply/);
  assert.deepEqual(groups.list()[0]?.working, []);
});

test("parallel answers and optional peer handoffs do not cause extra nudges", async t => {
  const { groups, sent, replies } = rooms(t);
  const room = groups.create("Team", ["nova", "nova-pro"]);
  groups.post(room.id, "@everyone thoughts?", "msg-0000000000000131");
  await settle();
  replies.set("m-1", "Looks good.");
  replies.set("m-2", "(pass)");
  await groups.check();
  groups.post(room.id, "@Nova check this", "msg-0000000000000132");
  await settle();
  replies.set("m-3", "@Nova Pro, please confirm.");
  await groups.check();
  assert.match(sent[3]!.context, /\(pass\)/);
  replies.set("m-4", "(pass)");
  await groups.check();
  assert.equal(sent.length, 4);
  assert.deepEqual(groups.list()[0]?.working, []);
});

test("a follow-up typed during routing reuses the decision and new questions can get the same answer", async t => {
  const first = Promise.withResolvers<unknown>();
  let calls = 0;
  const { groups, sent, replies } = rooms(t, async () => {
    calls++;
    return first.promise;
  });
  const room = groups.create("Team", ["nova", "nova-pro"]);
  groups.post(room.id, "Can the specialist confirm?", "msg-0000000000000141");
  groups.post(room.id, "Are we good?", "msg-0000000000000142");
  first.resolve({ intent: "answer", recipients: ["m1"] });
  await settle();
  assert.equal(calls, 1);
  replies.set("m-1", "(pass)");
  await groups.check();
  assert.deepEqual(sent.map(m => m.id), ["nova-pro", "nova-pro"]);
  replies.set("m-2", "Yes.");
  await groups.check();
  groups.post(room.id, "Does it work?", "msg-0000000000000143");
  await settle();
  replies.set("m-3", "Yes.");
  await groups.check();
  assert.equal(groups.messages(room.id).filter(m => m.text === "Yes.").length, 2);
  assert.equal(calls, 1);
});

test("clear addresses, broadcasts and standalone silence skip inference without bypassing exclusions", async t => {
  const inferred: string[] = [];
  const { groups } = rooms(t, async (_, data) => {
    inferred.push(JSON.parse(data).latest.text);
    return { intent: "quiet", recipients: [] };
  });
  for (const [text, recipients] of [
    ["Hey Nova how would you improve this?", ["nova"]],
    ["Nova Pro check the build", ["nova-pro"]],
    ["Nova what do you think?", ["nova"]],
    ["Both of you, review it", ["nova", "nova-pro"]],
    ["Everyone, take a look", ["nova", "nova-pro"]],
    ["No reply needed.", []],
    ["@Nova, please don't respond.", []],
  ] as const) {
    const room = groups.create("Direct", ["nova", "nova-pro"]);
    groups.post(room.id, text, crypto.randomUUID());
    assert.deepEqual(groups.messages(room.id)[0]?.addressed ?? [], recipients);
  }
  const room = groups.create("Exceptions", ["nova", "nova-pro"]);
  const exceptions = ["Everyone, except Nova, review this", "Nova what did Nova Pro say?", "They said ‘no reply needed’. Any ideas?"];
  for (const text of exceptions) groups.post(room.id, text, crypto.randomUUID());
  await settle();
  assert.deepEqual(inferred, exceptions);
});

test("room photos stay bound to one post, reach named members and survive a captionless retry", async t => {
  const { groups, sent, tot, store, uploads } = rooms(t);
  const room = groups.create("Pictures", ["nova", "nova-pro", TOT_MEMBER]);
  for (const id of ["one", "two", "three"]) store.set(`photo:${id}`, {
    id, type: "image", path: id + ".png", name: id + ".png", mimeType: "image/png", sizeBytes: 37,
    uploadedAt: Date.now(), providerSessionId: "host", uploadedByDeviceId: "phone",
  });
  const upload = { ids: ["one"], sessionId: "host", deviceId: "phone" };
  const post = (deviceId: string) => groups.post(room.id, "", "photo-000000000001", { ...upload, deviceId });
  assert.throws(() => post("other"), /device/);
  assert.throws(() => groups.post(room.id, "", "photo-000000000001", { ...upload, sessionId: "other" }), /expired/);
  const first = post("phone");
  assert.deepEqual(post("phone"), first);
  assert.equal(groups.list()[0]?.latest?.text, "Photo");
  assert.equal(groups.read(room.id).messages.at(-1)?.photos?.[0]?.url, "/api/photo?id=one");
  assert.throws(() => groups.post(room.id, "", "photo-000000000002", upload), /already sent/);
  assert.throws(() => groups.post(room.id, "", "photo-000000000001", { ...upload, ids: ["two"] }), /different post/);
  await groups.check();
  await settle();
  assert.equal(tot.length, 1);
  const claim = store.get("photo:one")!.claimed!;
  assert.deepEqual(store.get(`message-photos:${claim}`), ["one"]);
  groups.post(room.id, "@Nova @Nova Pro compare", "photo-000000000003", { ...upload, ids: ["two", "three"] });
  await settle();
  assert.deepEqual(sent.map(m => m.id).sort(), ["nova", "nova-pro"]);
  assert.deepEqual(uploads, [["two", "three"], ["two", "three"]]);
});

const projects = [
  { id: "app", name: "Tot", projectBot: true },
  { id: "site", name: "Built by Pete", projectBot: true },
];

test("two projects negotiate after a broadcast, ask the owner and keep the exact reply without Main Tot", async t => {
  const { groups, sent, replies, tot, alerts } = rooms(t, async () => null, projects);
  const room = groups.create("Distribution", ["app", "site"]);
  const plan = groups.post(room.id, "@everyone Plan downloads. No publishing.", "plan-00000000000001");
  await settle();
  replies.set("m-1", "@Built by Pete Which manifest fields do you need?");
  replies.set("m-2", "I can host the downloads.");
  await groups.check();
  await groups.check();
  await settle();
  assert.deepEqual(sent.map(m => m.id), ["app", "site", "site"]);
  replies.set("m-3", "@Tot I need platform and checksum. Can you provide both?");
  await groups.check();
  await settle();
  assert.equal(sent[3]?.id, "app");
  assert.match(sent[3]!.context, /No publishing/);
  assert.match(sent[3]!.context, /I can host/);
  replies.set("m-4", "@Pete Should old releases stay private?");
  await groups.check();
  const question = groups.messages(room.id).at(-1)!;
  assert.deepEqual(alerts, [question.id]);
  assert.equal(question.requestId, plan.id);
  assert.equal(question.replyToId, groups.messages(room.id).at(-2)?.id);
  assert.deepEqual(groups.list()[0]?.working, []);
  groups.post(room.id, "Yes, keep them private.", "answer-000000000001", undefined, question.id);
  await settle();
  assert.equal(sent[4]?.id, "app");
  assert.match(sent[4]!.context, /Should old releases/);
  assert.deepEqual(groups.messages(room.id).at(-1)?.author, { kind: "user", id: "owner" });
  assert.throws(() => groups.post(room.id, "Yes, keep them private.", "answer-000000000001", undefined, plan.id));
  assert.throws(() => groups.post(room.id, "Yes", "answer-000000000002", undefined, "missing"));
  assert.deepEqual(tot, []);
});

test("project exchanges stop on repeats, owner interruptions and the request budget", async t => {
  const { groups, sent, replies } = rooms(t, undefined, projects);
  const room = groups.create("Downloads", ["app", "site"]);
  groups.post(room.id, "@Tot plan this", "plan-00000000000002");
  await settle();
  assert.equal(sent[0]?.id, "app");
  async function answer(text: string) {
    replies.set("m-" + sent.length, text);
    await groups.check();
    await settle();
  }
  await answer("@Built by Pete What format?");
  await answer("@Tot JSON. Which version?");
  await answer("@Built by Pete What format?");
  assert.equal(sent.length, 3);
  groups.post(room.id, "@Tot try again", "plan-00000000000003");
  await settle();
  await answer("@Built by Pete What fields?");
  groups.post(room.id, "No reply needed", "plan-00000000000004");
  await answer("@Tot What else?");
  assert.equal(sent.length, 5);
  groups.post(room.id, "@Tot new plan", "plan-00000000000005");
  await settle();
  for (let n = 0; n < 15 && groups.list()[0]!.working.length; n++)
    await answer((n % 2 ? "@Tot" : "@Built by Pete") + " Can you verify field " + n + "?");
  assert.deepEqual(groups.list()[0]!.working, []);
  assert.match(groups.messages(room.id).at(-1)!.text, /Paused/);
});

test("a correction drops queued peer requests and a targeted answer skips the latest speaker", async t => {
  const { groups, sent, replies } = rooms(t, async () => null, projects);
  const room = groups.create("Distribution", ["app", "site"]);
  groups.post(room.id, "@Tot @Built by Pete Plan it", crypto.randomUUID());
  await settle();
  replies.set("m-1", "@Built by Pete Which fields?");
  await groups.check();
  const question = groups.messages(room.id).at(-1)!;
  groups.post(room.id, "No reply needed", crypto.randomUUID());
  replies.set("m-2", "The site is ready.");
  await groups.check();
  await groups.check();
  assert.equal(sent.length, 2);
  groups.post(room.id, "Only version.", crypto.randomUUID(), undefined, question.id);
  assert.equal(sent[2]?.id, "app");
  assert.match(sent[2]!.context, /Which fields/);
});

test("Main Tot cannot post to a project-only chat or consume another notification after stop", async t => {
  const { groups, notifications } = rooms(t, undefined, projects);
  const room = groups.create("Projects", ["app", "site"]);
  assert.throws(() => groups.postAsTot(room.id, "Uninvited"), /not a member/);
  groups.update(room.id, { memberIds: ["app", "site", TOT_MEMBER] });
  groups.post(room.id, "@Tot First", crypto.randomUUID());
  await groups.check();
  groups.stop(room.id);
  const next = groups.post(room.id, "@Tot Second", crypto.randomUUID());
  await groups.check();
  assert.equal(notifications.length, 2);
  assert.throws(() => groups.postAsTot(room.id, "Late reply", notifications[0]), /no longer waiting/);
  groups.postAsTot(room.id, "Second answer", notifications[1]);
  assert.equal(groups.messages(room.id).at(-1)?.replyToId, next.id);
});

test("project discussion stops on agreement, courtesy and waiting even with an eager selector", async t => {
  for (const line of ["Thanks!", "Agreed.", "Sounds good!", "Waiting for the worker to finish.", "No reply needed."]) {
    const { groups, sent, replies } = rooms(t, async () => ({ intent: "answer", recipients: ["m0"] }), projects);
    const room = groups.create("Release", ["app", "site"]);
    groups.post(room.id, "@Tot Plan the release", crypto.randomUUID());
    await settle();
    replies.set("m-1", "@Built by Pete " + line);
    await groups.check();
    await settle();
    assert.equal(sent.length, 1, line);
    assert.deepEqual(groups.list()[0]!.working, []);
  }
});

test("project selector sees the owner's goal, follows useful answers and ends paraphrased loops", async t => {
  const decisions: { projectExchange: { ownerRequest: string }; eligible: unknown[]; prior: unknown[] }[] = [];
  const { groups, sent, replies } = rooms(t, async (_, context) => {
    const input = JSON.parse(context);
    decisions.push(input);
    if (decisions.length === 3) return { intent: "quiet", recipients: [] };
    return { intent: "answer", recipients: ["m0"] };
  }, projects);
  const room = groups.create("Launch", ["app", "site"]);
  groups.post(room.id, "@everyone Plan the manifest. Don't deploy.", crypto.randomUUID());
  await settle();
  replies.set("m-1", "@Built by Pete Which fields are required?");
  replies.set("m-2", "The download page reads a manifest.");
  await groups.check();
  await settle();
  await groups.check();
  await settle();
  replies.set("m-3", "Use version and SHA256 for the manifest.");
  await groups.check();
  await settle();
  replies.set("m-4", "@Built by Pete What keys must the manifest contain?");
  await groups.check();
  await settle();
  assert.deepEqual(sent.map(m => m.id), ["app", "site", "site", "app"]);
  assert.equal(decisions.length, 3);
  for (const input of decisions) {
    assert.equal(input.projectExchange.ownerRequest, "@everyone Plan the manifest. Don't deploy.");
    assert.equal(input.eligible.length, 1);
  }
  assert.match(JSON.stringify(decisions[2]!.prior), /Which fields/);
  assert.deepEqual(groups.list()[0]!.working, []);
});

test("a late project decision cannot revive an interrupted conversation", async t => {
  const decision = Promise.withResolvers<unknown>();
  const { groups, sent, replies } = rooms(t, () => decision.promise, projects);
  const room = groups.create("Launch", ["app", "site"]);
  groups.post(room.id, "@Tot Plan this", crypto.randomUUID());
  await settle();
  replies.set("m-1", "@Built by Pete Which fields do we need?");
  await groups.check();
  assert.equal(groups.list()[0]!.routing, true);
  groups.post(room.id, "Stop", crypto.randomUUID());
  decision.resolve({ intent: "answer", recipients: ["m0"] });
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(groups.list()[0]!.routing, false);
});

test("a failed selector forwards explicit project questions but stops ambiguous reports", async t => {
  const { groups, sent, replies } = rooms(t, async () => { throw Error("offline"); }, projects);
  const room = groups.create("Launch", ["app", "site"]);
  groups.post(room.id, "@Tot Plan this", crypto.randomUUID());
  await settle();
  replies.set("m-1", "@Built by Pete Which endpoint?");
  await groups.check();
  await settle();
  assert.equal(sent[1]?.id, "site");
  replies.set("m-2", "Work is still in progress.");
  await groups.check();
  await settle();
  assert.equal(sent.length, 2);
});
