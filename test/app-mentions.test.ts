import test from "node:test";
import assert from "node:assert/strict";
import {
  appMentionRecord,
  appMentionRecords,
  asAppMentionRecord,
  messageAppMentions,
  stripAppMentionLinks,
  withAppMentionLinks,
} from "../native-viewers/src/lib/chat/app-mentions.ts";
import {
  messageReply,
  replyRecord,
  stripReplyLink,
  withReplyLink,
} from "../native-viewers/src/lib/chat/reply-context.ts";

const calendar = {
  instanceId: "codex",
  profileKey: "personal",
  kind: "app" as const,
  id: "calendar-opaque-id",
  name: "Google Calendar",
};

test("native app mentions retain exact identities in sent and restored context", () => {
  const record = appMentionRecord(calendar);
  const otherProfile = appMentionRecord({ ...calendar, profileKey: "work" });
  assert.notEqual(record.contextId, otherProfile.contextId);
  const text = withAppMentionLinks("Plan tomorrow", [record, record, otherProfile]);
  // Exercise the JSON wire/allocation boundary; structuredClone preserves values the wire drops.
  // react-doctor-disable-next-line react-doctor/no-json-parse-stringify-clone
  const context = JSON.parse(
    JSON.stringify({ version: 1, records: [record, record, otherProfile] }),
  );
  assert.deepEqual(
    messageAppMentions(text, context).map((item) => item.payload),
    [calendar, { ...calendar, profileKey: "work" }],
  );
  assert.equal(stripAppMentionLinks(text), "Plan tomorrow");
  assert.equal(withAppMentionLinks(text, [record]).match(/t3-context:/g)?.length, 1);
  assert.deepEqual(messageAppMentions("@Google Calendar", context), []);
});

test("app preferences coexist with exact reply references without exposing metadata", () => {
  const app = appMentionRecord(calendar);
  const reply = replyRecord({
    environmentId: "dev",
    threadId: "main",
    messageId: "previous",
    runId: "run",
    text: "Your existing plan",
  });
  const text = withReplyLink(withAppMentionLinks("Move that to tomorrow", [app, reply]), [
    app,
    reply,
  ]);
  const context = { version: 1, records: [reply, app] };
  assert.equal(messageReply(text, context)?.payload.messageId, "previous");
  assert.equal(messageAppMentions(text, context)[0]?.payload.id, calendar.id);
  assert.equal(stripAppMentionLinks(stripReplyLink(text)), "Move that to tomorrow");
  assert.deepEqual(
    appMentionRecords([
      null,
      { ...app, contextId: "wrong" },
      { ...app, payload: { ...calendar, token: "no" } },
    ]),
    [],
  );
  assert.equal(asAppMentionRecord({ ...app, payload: { ...calendar, profileKey: "work" } }), null);
});
