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

function rooms(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-group-rooms-"));
  const store = new Store(directory);
  t.after(() => {
    groups.close();
    store.close?.();
    rmSync(directory, { recursive: true, force: true });
  });
  const sent: { id: string; text: string; sourceId: string }[] = [];
  const replies = new Map<string, string>();
  const tot: string[] = [];
  const groups = new GroupRooms({
    store,
    totName: () => "Tot",
    members: () => members,
    async send(id, text, sourceId) {
      sent.push({ id, text, sourceId });
      return { delivered: true, threadId: `thread-${id}`, messageId: `m-${sent.length}` };
    },
    async replyTo(_threadId, messageId) {
      const text = replies.get(messageId);
      return text === undefined ? { state: "working" } : { state: "done", status: "completed", text };
    },
    async submitToTot(text) {
      tot.push(text);
      return true;
    },
    changed() {},
  });
  return { groups, sent, replies, tot };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("mentions match the longest member name and ignore code", () => {
  assert.deepEqual(mentionedMembers("@Nova Pro can you check?", members).ids, ["nova-pro"]);
  assert.deepEqual(mentionedMembers("hey @nova, and @nfl-pickem.", members).ids, ["nova", "project-bot-pickem"]);
  assert.deepEqual(mentionedMembers("`@Nova` and email a@nova.com", members).ids, []);
  assert.equal(mentionedMembers("@everyone thoughts?", members).everyone, true);
});

test("a user post wakes only the mentioned members, or everyone on @everyone", async (t) => {
  const fixture = rooms(t);
  const { groups, sent } = fixture;
  const room = groups.create("Launch", ["nova", "project-bot-pickem", TOT_MEMBER]);
  groups.post(room.id, "@Nova draft the tweet", "msg-0000000000000001");
  await settle();
  assert.deepEqual(sent.map((item) => item.id), ["nova"]);
  assert.match(sent[0]!.text, /Group chat "Launch"\. You are Nova\./);
  assert.match(sent[0]!.text, /wrote to you:\n@Nova draft the tweet/);
  // No mention in a chat of several: it's posted for everyone to read, and nobody is woken.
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

test("replies land in the room, pass stays quiet and bot mentions cannot reawaken earlier participants", async (t) => {
  const { groups, sent, replies, tot } = rooms(t);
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
  assert.equal(groups.read(room.id).messages.at(-1)!.text, "@Nova anything else?");

  groups.post(room.id, "@Tot your view?", "msg-0000000000000005");
  await groups.check();
  assert.match(tot.at(-1)!, /Answer in the room with one tot_groups action=post/);
  groups.postAsTot(room.id, "Looks good. @Nova ship it");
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
  assert.match(sent.find((item) => item.id === "nova")!.text, /about the project nfl-pickem\. @nfl-pickem is its project bot/);
  assert.match(sent.find((item) => item.id === "project-bot-pickem")!.text, /about your project, nfl-pickem/);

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
  groups.post(room.id, "@Nova again", "msg-0000000000000013");
  await settle();
  replies.set(`m-${sent.length}`, "Done.");
  await groups.check();
  assert.equal(groups.read(room.id).messages.filter((message) => message.text === "Done.").length, 1);
});
