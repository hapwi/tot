import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { Pairing, PAIRING_SCOPES } from "../src/pairing.ts";
import type { Store } from "../src/store.ts";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import { cardSpeech, speechUnits } from "../src/voice/speakable.ts";
import { VoiceSocketRegistry } from "../src/voice/socket-registry.ts";
import { VoiceKey, VOICE_KEY_ENV } from "../src/voice/voice-key.ts";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  conversationalReply,
  InputTurns,
  lookupPromise,
  progressPreamble,
  VoiceCall,
  VoiceSockets,
  VOICE_PROTOCOL,
  VOICE_SOCKET_PATH,
  type VoiceChat,
  type VoiceLatency,
  type VoiceReply,
} from "../src/voice/live-voice.ts";

// A symptom fixture shaped like the reported call, not current weather.
const weatherCard = JSON.stringify({
  type: "weather", location: "Phoenix", temperature: "55°F", condition: "cloudy",
  summary: "Mostly cloudy", alert: "Wind Advisory until 5 PM", high: "62°F",
  source: { label: "National Weather Service", url: "https://weather.gov" },
});
const weatherReply = "```tot-result\n" + weatherCard + "\n```";

test("speech units skip code, cards, tables, links and tag blocks", () => {
  const reply = [
    "## Summary",
    "The build **passed**. See [the PR](https://github.com/o/r/pull/1) for details.",
    "```tot-result",
    '{"type":"facts","title":"Secret tool output"}',
    "```",
    "| a | b |",
    "|---|---|",
    "<tot-facts>",
    "internal memory note",
    "</tot-facts>",
    '{"tool":"raw"}',
    "- Ran `npm test` at https://example.com/log",
    "1. Next step is review",
  ].join("\n");
  assert.deepEqual(speechUnits(reply, true), [
    "Summary",
    "The build passed.",
    "See the PR for details.",
    "Ran npm test at",
    "Next step is review",
  ]);
});

test("a complete weather card is spoken from its fields; other and partial cards stay silent", () => {
  assert.deepEqual(speechUnits(weatherReply, true), [
    "It’s 55°F and mostly cloudy in Phoenix.",
    "There’s an alert: Wind Advisory until 5 PM.",
  ]);
  assert.deepEqual(cardSpeech(JSON.stringify({ ...JSON.parse(weatherCard), summary: undefined, alert: undefined })),
    ["It’s 55°F and cloudy in Phoenix."]);
  assert.deepEqual(speechUnits("```tot-result\n" + weatherCard, false), [], "a streaming card says nothing");
  assert.deepEqual(speechUnits('```tot-result\n{"type":"weather","location":"<b>x</b>"}\n```', true), [],
    "an invalid card is never read");
  assert.deepEqual(speechUnits('```tot-result\n{"type":"facts","title":"t","rows":[{"label":"a","value":"b"}],"source":{"label":"s"}}\n```', true), []);
});

test("the caller's name question is answered locally from the saved profile", () => {
  const pete = { assistant: "Tot", caller: "Pete" };
  for (const asked of ["What's my name?", "What’s my name", "Tot, what is my name?", "Hey, who am I?", "Do you know my name?"])
    assert.equal(conversationalReply(asked, pete), "You’re Pete.", asked);
  assert.equal(conversationalReply("What's my name?", { assistant: "Tot", caller: null }),
    "I don’t have your name saved yet. What should I call you?");
  assert.equal(conversationalReply("What's my name on GitHub?", pete), null, "a real lookup goes to Main Tot");
  assert.equal(conversationalReply("What's my name?", { assistant: "Tot", caller: "P".repeat(41) }), null,
    "a cue the chat can't echo exactly goes to Main Tot");
});

test("a spoken identity question introduces the assistant without treating it as a lookup", () => {
  assert.equal(conversationalReply("Who are you?"), "I’m Tot, your head developer and project lead.");
  assert.equal(conversationalReply("Hey Rune, who are you?", { assistant: "Rune", caller: "Pete" }),
    "I’m Rune, your head developer and project lead.");
  assert.equal(conversationalReply("What's your name?"), "I’m Tot.");
  assert.equal(conversationalReply("Who are you working with on this project?"), null);
});

test("only a bare progress preamble is held back", () => {
  for (const unit of ["I’m checking.", "Let me check.", "Okay, let me look that up.", "One moment.", "Checking now."])
    assert.equal(progressPreamble(unit), true, unit);
  for (const unit of ["Let me check with you first: staging or production?", "I’m checking the Phoenix forecast against the alert feed.",
    "I sent that to Field Notes.", "On it.", "Which branch should I deploy?"])
    assert.equal(progressPreamble(unit), false, unit);
  assert.equal(lookupPromise("Got it—I’ll pull the latest published update for that project and then summarize it."), true);
  assert.equal(lookupPromise("The latest verified merge added offline drafts."), false);
  assert.equal(lookupPromise("I'll pull the latest shipped update."), true);
  assert.equal(lookupPromise("I'll pull"), false);
  assert.equal(lookupPromise("I'll grab a pen."), false);
  assert.equal(lookupPromise("I'll pull the key finding from my notes: the permissions differ."), false);
  assert.equal(lookupPromise("I’m checking the Phoenix forecast against the alert feed."), false);
});

test("speech units only release text that streaming can no longer change", () => {
  assert.deepEqual(speechUnits("First one. Second", false), ["First one."]);
  assert.deepEqual(speechUnits("First one. Second one.\nThird", false), [
    "First one.",
    "Second one.",
  ]);
  assert.deepEqual(speechUnits("Intro.\n```\nconst secret = 1;\n", false), ["Intro."]);
  assert.deepEqual(speechUnits("Intro.\n<details>\nhidden. text.\n", false), ["Intro."]);
});

test("input turns release transcripts in commit order exactly once", () => {
  const turns = new InputTurns();
  turns.commit("a");
  turns.commit("b");
  turns.commit("a");
  assert.deepEqual(turns.finish("b", "second"), []);
  assert.deepEqual(turns.finish("b", "second again"), []);
  assert.equal(turns.unfinished, true);
  assert.deepEqual(turns.finish("a", " first "), [{ id: "a", text: "first" }, { id: "b", text: "second" }]);
  assert.deepEqual(turns.finish("a", "first"), []);
  assert.equal(turns.unfinished, false);
  turns.commit("c");
  assert.deepEqual(turns.finish("c", "  "), []);
  assert.equal(turns.unfinished, false);
});

class FakeChat {
  submits: string[][] = [];
  records: { id: string; caller: string; tot?: string; cue?: true }[] = [];
  recordFailures = 0;
  recentCalls = 0;
  anchor: { caller: string; tot?: string }[] = [];
  failures = 0;
  recent() {
    this.recentCalls++;
    return this.anchor;
  }
  private replies = new Map<string, VoiceReply>();
  private listeners = new Set<() => void>();
  async record(exchange: typeof this.records[number]) {
    this.records.push(exchange);
    if (this.recordFailures-- > 0) throw new Error("Lost record receipt");
  }
  async submit(text: string, id: string) {
    this.submits.push([text, id]);
    if (this.failures-- > 0) throw new Error("Tot Chat is reconnecting.");
    return { id: `work-${id}` };
  }
  reply(workId: string) {
    return this.replies.get(workId) ?? { status: "running", messages: [] };
  }
  set(id: string, reply: VoiceReply) {
    this.replies.set(`work-${id}`, reply);
    for (const listener of this.listeners) listener();
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}

class Inbox {
  items: { data: RawData; binary: boolean }[] = [];
  private waiters: (() => void)[] = [];
  constructor(socket: WebSocket) {
    socket.on("message", (data, binary) => {
      this.items.push({ data, binary });
      for (const wake of this.waiters.splice(0)) wake();
    });
  }
  json() {
    return this.items.filter((item) => !item.binary).map((item) => JSON.parse(String(item.data)));
  }
  async until<T>(find: () => T | undefined, label: string): Promise<T> {
    const deadline = Date.now() + 3000;
    for (;;) {
      const found = find();
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }
  event(type: string, match: (event: Record<string, unknown>) => boolean = () => true) {
    return this.until(
      () => this.json().find((event) => event.type === type && match(event)),
      type,
    );
  }
}

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

function fixtureEnv(t: test.TestContext, name: string, value: string) {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

async function harness(options: {
  reject?: number; retryMs?: number; bargeMs?: number; acknowledgeMs?: number; now?: () => number;
  wallNow?: () => number; timeZone?: string; idleMs?: number; model?: () => string;
  context?: VoiceChat["context"]; openTasks?: VoiceChat["openTasks"];
  identity?: { assistant: string; caller: string | null }; anchor?: { caller: string; tot?: string }[];
} = {}) {
  const chat = new FakeChat();
  chat.anchor = options.anchor ?? [];
  const voiceChat = Object.assign(chat, { context: options.context, openTasks: options.openTasks });
  const openaiHttp = createServer();
  const openai = new WebSocketServer({
    server: openaiHttp,
    verifyClient: (_info, done) => (options.reject ? done(false, options.reject) : done(true)),
  });
  const upstreams: { socket: WebSocket; inbox: Inbox }[] = [];
  openai.on("connection", (socket) => upstreams.push({ socket, inbox: new Inbox(socket) }));
  const openaiPort = await listen(openaiHttp);
  const sockets = new VoiceSockets();
  const calls: VoiceCall[] = [];
  const latencies: VoiceLatency[] = [];
  const host = createServer();
  host.on("upgrade", (req, socket, head) => sockets.upgrade(req, socket, head));
  const hostPort = await listen(host);
  const ticket = () =>
    sockets.ticket((client, closed) => {
      const call = new VoiceCall(client, () => new WebSocket(`ws://127.0.0.1:${openaiPort}`), voiceChat, {
        retryMs: options.retryMs ?? 5,
        finishMs: 400,
        idleMs: options.idleMs ?? 120_000,
        model: options.model?.(),
        acknowledgeMs: options.acknowledgeMs ?? 60_000,
        ...(options.bargeMs === undefined ? {} : { bargeMs: options.bargeMs }),
        ...(options.identity ? { identity: options.identity } : {}),
        ...(options.now ? { now: options.now } : {}),
        wallNow: options.wallNow,
        timeZone: options.timeZone,
        onLatency: (latency) => latencies.push(latency),
        onClose: closed,
      });
      calls.push(call);
      return call;
    });
  const connect = (credential: string, protocols = [VOICE_PROTOCOL, `ticket.${credential}`]) =>
    new WebSocket(`ws://127.0.0.1:${hostPort}${VOICE_SOCKET_PATH}`, protocols);
  async function open() {
    const count = upstreams.length;
    const client = connect(ticket());
    const inbox = new Inbox(client);
    await once(client, "open");
    const upstream = await inbox.until(() => upstreams[count], "upstream connection");
    await upstream.inbox.event("session.update");
    upstream.socket.send(JSON.stringify({ type: "session.updated" }));
    await inbox.event("state", (event) => event.phase === "listening");
    const send = (event: { type: string; response?: { metadata?: object; [key: string]: unknown }; [key: string]: unknown }) => {
      const response = event.response;
      if (response && !response.metadata && (event.type === "response.created" || event.type === "response.done")) {
        const request = upstream.inbox.json().filter(({ type }) => type === "response.create").at(-1);
        event = { ...event, response: { ...response, metadata: request?.response.metadata } };
      }
      upstream.socket.send(JSON.stringify(event));
    };
    return { client, inbox, upstream, send };
  }
  const close = async () => {
    sockets.closeAll("test over");
    for (const socket of openai.clients) socket.terminate();
    openai.close();
    openaiHttp.close();
    host.close();
  };
  return { chat, calls, latencies, ticket, connect, open, close, upstreams };
}

test("simultaneous first voice calls share the registry used for upgrades and shutdown", async () => {
  const registry = new VoiceSocketRegistry();
  assert.equal(registry.current, undefined);
  const [first, second] = await Promise.all([registry.ensure(), registry.ensure()]);
  assert.ok(first instanceof VoiceSockets);
  assert.strictEqual(first, second);
  assert.strictEqual(first, registry.current);
  assert.strictEqual(await registry.ensure(), first);
});

test("voice sockets require a fresh single-use ticket and the voice protocol", async (t) => {
  const h = await harness();
  t.after(h.close);
  const rejected = async (socket: WebSocket) => {
    const [, response] = await once(socket, "unexpected-response");
    assert.equal(response.statusCode, 401);
  };
  await rejected(h.connect("x".repeat(43)));
  const credential = h.ticket();
  await rejected(h.connect(credential, ["tot-browser-v1", `ticket.${credential}`]));
  // A rejected attempt consumes the ticket, so it cannot be replayed with the right protocol.
  await rejected(h.connect(credential));
  const fresh = h.ticket();
  const client = h.connect(fresh);
  await once(client, "open");
  assert.equal(client.protocol, VOICE_PROTOCOL);
  await rejected(h.connect(fresh));
  client.close();
});

test("Realtime captions replace partials by speech identity on each side of the call", async (t) => {
  const h = await harness({ identity: { assistant: "Tot", caller: "Pete" } });
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  const lines = () => inbox.json().filter(({ type }) => type === "transcript-lines").at(-1)?.lines as
    { id: string; speaker: string; text: string }[] | undefined;
  const waitForText = (text: string) =>
    inbox.until(() => lines()?.at(-1)?.text === text ? lines() : undefined, `caption: ${text}`);
  for (const index of [1, 2]) {
    const item_id = `caller-${index}`;
    const response_id = `reply-${index}`;
    send({ type: "input_audio_buffer.speech_started", item_id });
    const delta = { type: "conversation.item.input_audio_transcription.delta", item_id,
      event_id: `heard-${index}`, delta: "What's my" };
    send(delta);
    send(delta);
    if (index === 1) {
      await inbox.event("state", ({ caption }) => (caption as { text?: string } | null)?.text?.endsWith("What's my") === true);
      const pong = once(upstream.socket, "pong");
      upstream.socket.ping();
      await pong;
      assert.equal(inbox.json().filter(({ type }) => type === "state").at(-1)?.caption?.text, "What's my",
        "a replayed caller delta is not appended");
    }
    const partial = await waitForText("What's my");
    send({ type: "input_audio_buffer.speech_stopped", item_id });
    send({ type: "input_audio_buffer.committed", item_id });
    const complete = { type: "conversation.item.input_audio_transcription.completed", item_id,
      event_id: `caller-final-${index}`, transcript: "What's my name?" };
    send(complete);
    send({ ...complete, event_id: `caller-final-retry-${index}` });
    send({ ...delta, event_id: `caller-late-${index}`, delta: " appended after final" });
    const finished = await waitForText("What's my name?");
    assert.equal(finished.at(-1)?.id, partial.at(-1)?.id);
    await upstream.inbox.until(() => speeches(upstream)[index - 1], "readback requested");
    send({ type: "response.created", response: { id: response_id } });
    const reply = { type: "response.output_audio_transcript.delta", response_id,
      event_id: `spoken-${index}`, delta: "You're" };
    send(reply);
    send(reply);
    const spoken = await waitForText("You're");
    const final = { type: "response.output_audio_transcript.done", response_id,
      event_id: `reply-final-${index}`, transcript: "You’re Pete." };
    send(final);
    send({ ...final, event_id: `reply-final-retry-${index}` });
    send({ ...reply, event_id: `reply-late-${index}`, delta: " appended after final" });
    const answer = await waitForText("You’re Pete.");
    assert.equal(answer.at(-1)?.id, spoken.at(-1)?.id);
    send({ type: "response.done", response: { id: response_id, status: "completed" } });
    await inbox.until(() => inbox.json().filter(({ type }) => type === "state").at(-1)?.phase === "listening"
      ? true : undefined, "readback settled");
  }
  const final = lines()!;
  assert.deepEqual(final.map(({ speaker, text }) => [speaker, text]), [
    ["you", "What's my name?"], ["tot", "You’re Pete."],
    ["you", "What's my name?"], ["tot", "You’re Pete."],
  ]);
  assert.equal(new Set(final.map(({ id }) => id)).size, 4);
  assert.equal(h.chat.records.length, 2);
});

test("a call submits spoken turns in order exactly once and speaks only new finished updates", async (t) => {
  const h = await harness();
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();

  client.send(Buffer.alloc(960), { binary: true });
  const append = await upstream.inbox.event("input_audio_buffer.append");
  assert.equal(Buffer.from(String(append.audio), "base64").length, 960);

  h.chat.failures = 1;
  send({ type: "input_audio_buffer.speech_started" });
  send({ type: "input_audio_buffer.committed", item_id: "a" });
  send({ type: "input_audio_buffer.committed", item_id: "b" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "b", transcript: "and run the tests" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "b", transcript: "and run the tests" });
  send({ type: "input_audio_buffer.speech_stopped" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "Check the build" });
  await inbox.until(() => (h.chat.submits.length >= 3 ? true : undefined), "submissions");
  await h.calls[0]!.delivered;
  const [first, retry, second] = h.chat.submits;
  assert.equal(h.chat.submits.length, 3);
  assert.equal(first![0], "Check the build");
  assert.deepEqual(retry, first, "a retry reuses the same message ID");
  assert.equal(second![0], "and run the tests");
  assert.notEqual(second![1], first![1]);
  await inbox.event("state", (event) => event.phase === "thinking");
  const lines = inbox.json().filter(({ type }) => type === "transcript-lines").at(-1)?.lines;
  assert.deepEqual(lines?.map(({ text }: { text: string }) => text), ["Check the build", "and run the tests"],
    "the display follows commit order even when finals arrive out of order");

  const a = first![1]!;
  h.chat.set(a, { status: "running", messages: [
    { text: "The build passed.", done: true },
    { text: "Two tests were provisionally marked as passing. Checking again…", done: false },
  ] });
  const firstSpeech = await upstream.inbox.event("response.create");
  assert.equal(
    JSON.parse((firstSpeech.response as { input: { content: { text: string }[] }[] }).input[0]!.content[0]!.text).update,
    "The build passed.",
  );
  send({ type: "response.created", response: { id: "r1" } });
  send({ type: "response.output_audio.delta", response_id: "r1", delta: Buffer.alloc(48000).toString("base64") });
  send({ type: "response.output_audio.delta", response_id: "stale", delta: Buffer.alloc(2).toString("base64") });
  const audio = await inbox.until(() => inbox.items.find((item) => item.binary), "reply audio");
  assert.equal((audio.data as Buffer).length, 48000);
  await inbox.event("state", (event) => event.phase === "speaking");

  h.chat.set(a, {
    status: "completed",
    messages: [
      {
        text: 'The build passed. Two tests were flaky.\n```tot-result\n{"type":"facts","title":"internal"}\n```\nDetails are in the thread.',
        done: true,
      },
    ],
  });
  send({ type: "response.done", response: { id: "r1", status: "completed" } });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(upstream.inbox.json().filter((event) => event.type === "response.create").length, 1,
    "completed generation is not the same as completed playback");
  assert.equal(inbox.json().some(({ type }) => type === "flush"), false,
    "publishing the next reply does not interrupt audio already queued");
  const secondSpeech = await upstream.inbox.until(
    () => upstream.inbox.json().filter((event) => event.type === "response.create")[1],
    "second speech",
  );
  assert.equal(
    JSON.parse((secondSpeech.response as { input: { content: { text: string }[] }[] }).input[0]!.content[0]!.text).update,
    "Two tests were flaky. Details are in the thread.",
  );
  assert.equal(
    upstream.inbox.json().filter((event) => event.type === "response.create").length,
    2,
    "the second turn waits until the first reply finishes",
  );

  // Barge-in cancels speech, flushes client playback and skips the rest of that reply.
  send({ type: "response.created", response: { id: "r2" } });
  send({ type: "input_audio_buffer.speech_started", item_id: "barge" });
  send({ type: "conversation.item.input_audio_transcription.delta", item_id: "barge", delta: "Wait, check the logs" });
  await upstream.inbox.event("response.cancel");
  await inbox.event("flush");
  await inbox.event("state", (event) => event.phase === "hearing");
  assert.equal(h.chat.submits.length, 3);
  assert.ok(
    upstream.inbox.json().some((event) => event.type === "conversation.item.delete" && event.item_id === "a"),
  );
});

test("Tot answers a greeting once, then uses the call context and exact bot name for the next result", async (t) => {
  const h = await harness();
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  const start = (item_id: string) => {
    send({ type: "input_audio_buffer.speech_started", item_id });
    send({ type: "input_audio_buffer.speech_stopped", item_id });
    send({ type: "input_audio_buffer.committed", item_id });
  };
  const calls = () => upstream.inbox.json().filter(({ type }) => type === "response.create");
  const delta = Buffer.alloc(960, 1).toString("base64");
  start("greeting");
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "greeting", transcript: "Hello, Tot!" });
  const front = await upstream.inbox.until(() => calls()[0], "greeting");
  assert.equal(front.response.input[0].content[0].text, "I’m here.");
  send({ type: "response.created", response: { id: "greeting-voice" } });
  send({ type: "response.output_audio.delta", response_id: "greeting-voice", delta });
  await inbox.until(() => inbox.items.find(({ binary }) => binary), "greeting audio");
  assert.equal((await inbox.until(() => h.chat.records[0], "durable greeting")).tot, "I’m here.");
  send({ type: "response.output_audio_transcript.done", response_id: "greeting-voice", transcript: "I’m here." });
  send({ type: "response.done", response: { id: "greeting-voice", status: "completed" } });
  await delay(100);
  start("request");
  const requestTranscript = {
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "request",
    transcript: "Ask Field Notes to check the build.",
  };
  send(requestTranscript);
  send(requestTranscript);
  const [text, id] = await inbox.until(() => h.chat.submits[0], "ordered request");
  assert.equal(text, "Ask Field Notes to check the build.");
  h.chat.set(id!, { status: "completed", messages: [{ text: "I sent that to Field Notes. Field Notes accepted it.", done: true }] });
  const recap = await upstream.inbox.until(() => calls()[1], "named handoff");
  assert.match(recap.response.instructions, /first person as Tot/);
  assert.match(recap.response.instructions, /exact names of project bots/);
  assert.deepEqual(JSON.parse(recap.response.input[0].content[0].text), {
    request: text,
    recent: [{ caller: "Hello, Tot!", tot: "I’m here." }],
    update: "I sent that to Field Notes. Field Notes accepted it.",
    moreInChat: false,
  });
  send({ type: "response.done", response: { id: "greeting-voice", status: "completed", metadata: front.response.metadata } });
  send({ type: "response.created", response: { id: "stale", metadata: front.response.metadata } });
  send({ type: "response.output_audio.delta", response_id: "stale", delta });
  send({ type: "response.created", response: { id: "request-voice" } });
  send({ type: "response.output_audio.delta", response_id: "request-voice", delta });
  await inbox.until(() => inbox.items.filter(({ binary }) => binary).length >= 2 ? true : undefined, "result audio");
  assert.equal(inbox.items.filter(({ binary }) => binary).length, 2, "no stale audio reached the client");
  send({ type: "response.done", response: { id: "request-voice", status: "completed" } });
  assert.equal(calls().length, 2, "one greeting, one grounded handoff, no duplicate reply");
  assert.equal(h.chat.submits.length, 1);
});

test("a fresh call stays quiet until the caller speaks, then picks up the last exchange for a follow-up", async (t) => {
  const anchor = [{ caller: "Check the NFL pick'em deploy.", tot: "nfl-pickem is checking production now." }];
  const h = await harness({ identity: { assistant: "Tot", caller: "Hap" }, anchor });
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const update = upstream.inbox.json().find(({ type }) => type === "session.update");
  assert.deepEqual(upstream.inbox.json().map(({ type }) => type), ["session.update"],
    "opening a call sends no history, greeting or recap");
  assert.match(update?.session.instructions, /saved name is "Hap"/);
  assert.doesNotMatch(JSON.stringify(update), /pick'em/);
  assert.equal(h.chat.recentCalls, 1, "the anchor is read locally once");
  assert.equal(h.chat.submits.length, 0);
  assert.equal(inbox.items.some(({ binary }) => binary), false);

  send({ type: "input_audio_buffer.committed", item_id: "follow-up" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "follow-up", transcript: "What happened with that?" });
  const converse = await upstream.inbox.event("response.create");
  assert.equal(converse.response.tool_choice, "auto");
  assert.deepEqual(JSON.parse(spokenText(converse)).recent, anchor);
  assert.equal(h.chat.submits.length, 0, "follow-up stays in Realtime until it requests Main");
  const askMain = {
    id: "fc-main",
    type: "function_call",
    status: "completed",
    call_id: "call-follow-up",
    name: "ask_main_tot",
    arguments: JSON.stringify({ reason: "Check NFL Pick'em deploy status in Main." }),
  };
  send({ type: "response.created", response: { id: "r-converse", metadata: converse.response.metadata } });
  send({ type: "response.output_item.done", response_id: "r-converse", item: askMain });
  send({ type: "response.done", response: { id: "r-converse", status: "completed", metadata: converse.response.metadata, output: [askMain] } });
  const [text, id] = await inbox.until(() => h.chat.submits[0], "follow-up");
  assert.equal(text, "What happened with that?", "Main Tot receives the caller's exact follow-up words");
  assert.equal(h.chat.records.length, 0);
  h.chat.set(id!, { status: "completed", messages: [{ text: "I heard you asking for the version. Production is on 0.36.0 at commit 7c146ad.", done: true }] });
  const recap = await upstream.inbox.event("response.create", (event) => event.event_id !== converse.event_id);
  assert.deepEqual(JSON.parse(recap.response.input[0].content[0].text), {
    assistantName: "Tot",
    callerName: "Hap",
    request: "What happened with that?",
    recent: anchor,
    update: "Production is on 0.36.0 at commit 7c146ad.",
    moreInChat: false,
  });
});

test("Realtime seeds session facts and answers scoped questions and fresh current reads on the call", async (t) => {
  let wallNow = Date.parse("2026-12-07T06:59:59Z");
  let tasks = "I found 1 open task in Calendar. Check calendar invites.";
  const h = await harness({
    identity: { assistant: "Atlas", caller: null }, wallNow: () => wallNow, timeZone: "America/Phoenix",
    context: {
      project: { name: "Calendar", repositoryPath: "/fixtures/calendar" },
      openTasks: { observedAt: "2026-12-07T06:59:59Z", titles: ["Fix the date picker"], total: 1 },
      standingRules: "Ask before deploying.",
    },
    async openTasks() { return tasks; },
  });
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  const { session } = await upstream.inbox.event("session.update");
  assert.match(session.instructions, /"Atlas".*head developer and project lead/);
  assert.match(session.instructions, /No name is saved/);
  assert.match(session.instructions, /"Calendar".*"\/fixtures\/calendar"/);
  assert.match(session.instructions, /Ask before deploying/);
  assert.match(session.instructions, /Fix the date picker.*not verified current/);
  assert.match(session.instructions, /Sunday, December 6, 2026.*America\/Phoenix/);
  let replyIndex = 0;
  let turnIndex = 0;
  function ask(text: string) {
    const item_id = `turn-${turnIndex++}`;
    send({ type: "input_audio_buffer.committed", item_id });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript: text });
  }
  async function reply(expected: string) {
    const response = await upstream.inbox.until(() => speeches(upstream)[replyIndex], expected);
    assert.equal(spokenText(response), expected);
    const id = `response-${replyIndex++}`;
    send({ type: "response.created", response: { id } });
    send({ type: "response.done", response: { id, status: "completed" } });
  }
  ask("Which project am I in?");
  await reply("The active project when this call started was Calendar.");
  ask("What’s my name?");
  await reply("I don’t have your name saved yet. What should I call you?");
  wallNow += 61 * 60_000;
  ask("What's the current time?");
  await reply("It’s 1:00 AM in the Tot host’s time zone, America/Phoenix.");
  ask("What are the open tasks?");
  await reply(tasks);
  tasks = "I can’t verify the current open tasks right now.";
  ask("What tasks are still open?");
  await reply(tasks);
  assert.deepEqual(h.chat.submits, []);

  ask("Did the build pass?");
  const [, id] = await inbox.until(() => h.chat.submits[0], "initial Main request");
  ask("What tasks are still open?");
  await inbox.until(() => h.chat.records.filter((entry) => entry.caller === "What tasks are still open?")[1], "fresh task answer");
  assert.equal(speeches(upstream).length, replyIndex, "a ready task answer does not cut ahead of the first answer");
  h.chat.set(id!, { status: "completed", messages: [] });
  await reply("I put the details in the chat.");
  await reply(tasks);
});

test("a greeting uses the caller's saved name and tells the chat what was already said", async (t) => {
  const h = await harness({ identity: { assistant: "Rune", caller: "Hap" } });
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  h.chat.recordFailures = 1;
  send({ type: "input_audio_buffer.committed", item_id: "hi" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "hi", transcript: "Hey Rune." });
  const cue = await upstream.inbox.event("response.create");
  assert.equal(cue.response.input[0].content[0].text, "Hey Hap, I’m here.");
  await inbox.until(() => h.chat.records[0], "greeting");
  assert.equal(h.chat.records[0].tot, "Hey Hap, I’m here.");
  assert.equal(h.chat.submits.length, 0);
  send({ type: "input_audio_buffer.committed", item_id: "real" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "real", transcript: "Hey, check the build." });
  await inbox.until(() => h.chat.submits[0], "request");
  assert.equal(h.chat.submits[0][0], "Hey, check the build.");
  assert.deepEqual(h.chat.records, [h.chat.records[0], h.chat.records[0]]);
});

test("Realtime gives brief progress for a slow lookup without losing its answer on interruption or repeating it next turn", async (t) => {
  const h = await harness({ acknowledgeMs: 180 });
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  const speech = (item_id: string, transcript: string) => {
    send({ type: "input_audio_buffer.committed", item_id });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript });
  };
  speech("slow", "What's the weather in Phoenix?");
  const [, id] = await inbox.until(() => h.chat.submits[0], "submission");
  h.chat.set(id!, { status: "running", messages: [{ text: "Let me take a look.", done: true }] });
  await settle();
  assert.equal(speeches(upstream).length, 0, "neither Main nor the host speaks a preamble while the lookup is fresh");
  const ack = await upstream.inbox.event("response.create");
  assert.equal(spokenText(ack), "I’m still waiting on that lookup.");
  send({ type: "response.created", response: { id: "acknowledgement" } });
  send({ type: "response.output_audio.delta", response_id: "acknowledgement", delta: Buffer.alloc(4800, 1).toString("base64") });
  await inbox.until(() => inbox.items.find(({ binary }) => binary), "progress audio");
  client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
  await inbox.event("flush");
  send({ type: "input_audio_buffer.speech_started", item_id: "check" });
  send({ type: "input_audio_buffer.speech_stopped", item_id: "check" });
  speech("check", "Can you hear me?");
  const cue = await upstream.inbox.event("response.create", (event) => event.event_id !== ack.event_id);
  assert.match(JSON.stringify(cue), /I can hear you/);
  send({ type: "response.done", response: { id: "audio-check", status: "completed" } });
  h.chat.set(id!, { status: "completed", messages: [{ text: "Phoenix is mostly cloudy.", done: true }] });
  const result = await upstream.inbox.event("response.create",
    (event) => event.event_id !== ack.event_id && event.event_id !== cue.event_id);
  assert.equal(JSON.parse(spokenText(result)).update, "Phoenix is mostly cloudy.");
  send({ type: "response.done", response: { id: "first-answer", status: "completed" } });

  speech("repeat", "What's the weather in Mesa?");
  const [, repeat] = await inbox.until(() => h.chat.submits[1], "second lookup");
  await delay(230);
  assert.equal(speeches(upstream).length, 3, "a neighboring slow lookup does not repeat the progress line");
  h.chat.set(repeat!, { status: "completed", messages: [{ text: "I'll take a look. Mesa is sunny.", done: true }] });
  const second = await upstream.inbox.until(() => speeches(upstream)[3], "second answer");
  assert.equal(JSON.parse(spokenText(second)).update, "Mesa is sunny.");
});

test("Realtime plays a ready answer before progress starts and drops late progress audio", async (t) => {
  const h = await harness({ acknowledgeMs: 60 });
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  send({ type: "input_audio_buffer.committed", item_id: "lookup" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "lookup", transcript: "What's the weather in Phoenix?" });
  const [, id] = await inbox.until(() => h.chat.submits[0], "submission");
  const progress = await upstream.inbox.event("response.create");
  h.chat.set(id!, { status: "completed", messages: [{ text: "Phoenix is mostly cloudy.", done: true }] });
  const answer = await upstream.inbox.event("response.create", (event) => event.event_id !== progress.event_id);
  assert.equal(JSON.parse(spokenText(answer)).update, "Phoenix is mostly cloudy.");
  send({ type: "response.created", response: { id: "progress", metadata: progress.response.metadata } });
  await upstream.inbox.event("response.cancel", (event) => event.response_id === "progress");
  send({ type: "response.created", response: { id: "answer" } });
  send({ type: "response.output_audio.delta", response_id: "progress", delta: Buffer.alloc(960, 1).toString("base64") });
  const pcm = Buffer.alloc(960, 2);
  send({ type: "response.output_audio.delta", response_id: "answer", delta: pcm.toString("base64") });
  const first = await inbox.until(() => inbox.items.find(({ binary }) => binary), "first audio before response.done");
  assert.deepEqual(first.data, pcm);
});

test("the app's speech interrupt holds the next reply for the caller, then resumes if none is heard", async (t) => {
  const h = await harness({ bargeMs: 200 });
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  const speeches = () => upstream.inbox.json().filter((event) => event.type === "response.create");
  for (const [item, words] of [["a", "Status?"], ["b", "And the tests?"]] as const) {
    send({ type: "input_audio_buffer.committed", item_id: item });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript: words });
  }
  await inbox.until(() => h.chat.submits[1], "both submissions");
  h.chat.set(h.chat.submits[0]![1]!, { status: "completed", messages: [{ text: "All green.", done: true }] });
  h.chat.set(h.chat.submits[1]![1]!, { status: "completed", messages: [{ text: "Tests pass.", done: true }] });
  await upstream.inbox.event("response.create");
  send({ type: "response.created", response: { id: "r1" } });

  client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
  await upstream.inbox.event("response.cancel");
  await inbox.event("flush");
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(speeches().length, 1, "the next reply waits for the caller's words");
  const second = await upstream.inbox.until(() => speeches()[1], "reply after the barge wait");
  assert.match(JSON.stringify(second), /Tests pass/);

  // When OpenAI hears the caller, the hold gives way to the caller's turn.
  send({ type: "response.created", response: { id: "r2" } });
  client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
  await inbox.until(() => inbox.json().filter((event) => event.type === "flush")[1], "second flush");
  send({ type: "input_audio_buffer.speech_started" });
  await inbox.event("state", (event) => event.phase === "hearing");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(speeches().length, 2, "nothing is spoken while the caller talks");
});

test("Realtime cancels the exact out-of-band reply even when barge-in beats response.created", async (t) => {
  const h = await harness({ bargeMs: 25 });
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  client.send(JSON.stringify({ type: "desktop-barge" }));
  for (const [item_id, transcript] of [["first", "Check the Calendar build."], ["next", "And the tests?"]]) {
    send({ type: "input_audio_buffer.committed", item_id });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript });
  }
  const [, secondId] = await inbox.until(() => h.chat.submits[1], "ordered work requests");
  h.chat.set(h.chat.submits[0]![1], { status: "completed", messages: [{ text: "The build is ready.", done: true }] });
  h.chat.set(secondId, { status: "completed", messages: [{ text: "Tests passed.", done: true }] });
  const first = await upstream.inbox.event("response.create");
  assert.equal(first.response.conversation, "none");
  client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
  await inbox.event("flush");
  const second = await upstream.inbox.event("response.create", (event) => event.event_id !== first.event_id);
  assert.equal(upstream.inbox.json().some((event) => event.type === "response.cancel"), false,
    "an unscoped cancel cannot cancel a response outside the default conversation");

  send({ type: "response.created", response: { id: "late-reply", metadata: first.response.metadata } });
  await upstream.inbox.event("response.cancel", (event) => event.response_id === "late-reply");
  send({ type: "response.output_audio.delta", response_id: "late-reply", delta: Buffer.alloc(960, 1).toString("base64") });
  send({ type: "response.done", response: { id: "late-reply", status: "cancelled", metadata: first.response.metadata } });
  const pcm = Buffer.alloc(960, 2);
  send({ type: "response.created", response: { id: "next-reply", metadata: second.response.metadata } });
  send({ type: "response.output_audio.delta", response_id: "next-reply", delta: pcm.toString("base64") });
  const played = await inbox.until(() => inbox.items.find(({ binary }) => binary), "new reply streams");
  assert.deepEqual(played.data, pcm);
  assert.equal(upstream.inbox.json().filter((event) => event.type === "response.cancel").length, 1);
  assert.equal(h.chat.submits.length, 2);
});

test("Desktop asks for a local speech interrupt before dropping queued audio", async (t) => {
  const h = await harness();
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  client.send(JSON.stringify({ type: "desktop-barge" }));
  send({ type: "input_audio_buffer.committed", item_id: "reply" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "reply", transcript: "What is the status?" });
  const [, id] = await inbox.until(() => h.chat.submits[0], "submission");
  h.chat.set(id!, { status: "completed", messages: [{ text: "The build is ready.", done: true }] });
  await upstream.inbox.event("response.create");
  send({ type: "response.created", response: { id: "voice" } });
  const delta = Buffer.alloc(4800, 1).toString("base64");
  send({ type: "response.output_audio.delta", response_id: "voice", delta });
  await inbox.until(() => inbox.items.find(({ binary }) => binary), "first chunk");
  send({ type: "input_audio_buffer.speech_started" });
  send({ type: "response.output_audio.delta", response_id: "voice", delta });
  await inbox.until(() => inbox.items.filter(({ binary }) => binary).length === 2 ? true : undefined, "second chunk");
  assert.equal(inbox.json().some(({ type }) => type === "flush"), false);
  client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
  await upstream.inbox.event("response.cancel");
  await inbox.event("flush");
});

for (const desktop of [false, true]) test(`${desktop ? "Desktop" : "iPhone"} Realtime keeps playing through noise and echo, then yields to actual words`, async (t) => {
  const h = await harness();
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  if (desktop) client.send(JSON.stringify({ type: "desktop-barge" }));
  const transcript = "The build is ready for the next check.";
  send({ type: "input_audio_buffer.committed", item_id: "question" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "question", transcript: "How did the build go?" });
  const [, id] = await inbox.until(() => h.chat.submits[0], "initial question");
  h.chat.set(id!, { status: "completed", messages: [{ text: transcript, done: true }] });
  await upstream.inbox.event("response.create");
  send({ type: "response.created", response: { id: "readback" } });
  const audio = () => send({ type: "response.output_audio.delta", response_id: "readback", delta: Buffer.alloc(48_000, 1).toString("base64") });
  audio();
  await inbox.until(() => inbox.items.find(({ binary }) => binary), "first reply audio");
  send({ type: "response.output_audio_transcript.delta", response_id: "readback", delta: transcript });

  for (const [item_id, words] of [["noise", "[keyboard clacking]"], ["echo", "ready for the next check"]]) {
    send({ type: "input_audio_buffer.speech_started", item_id });
    send({ type: "input_audio_buffer.speech_stopped", item_id });
    send({ type: "input_audio_buffer.committed", item_id });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript: words });
  }
  await upstream.inbox.event("conversation.item.delete", (event) => event.item_id === "echo");
  assert.deepEqual(h.chat.submits.map(([words]) => words), ["How did the build go?"]);
  assert.equal(inbox.json().filter(({ type }) => type === "flush").length, 0);
  audio();
  await inbox.until(() => inbox.items.filter(({ binary }) => binary).length === 2, "reply after the noise and echo");

  const item_id = "caller";
  send({ type: "input_audio_buffer.speech_started", item_id });
  send({ type: "conversation.item.input_audio_transcription.delta", item_id, delta: "Wait, check the logs" });
  await upstream.inbox.event("response.cancel", (event) => event.response_id === "readback");
  await inbox.event("flush");
  send({ type: "response.output_audio_transcript.delta", response_id: "readback", delta: " Late words." });
  send({ type: "response.output_audio_transcript.done", response_id: "readback", transcript: `${transcript} Late words.` });
  send({ type: "input_audio_buffer.speech_stopped", item_id });
  send({ type: "input_audio_buffer.committed", item_id });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript: "Wait, check the logs before the next build." });
  const [words] = await inbox.until(() => h.chat.submits[1], "full caller request after interrupting");
  assert.equal(words, "Wait, check the logs before the next build.");
  const lines = () => inbox.json().filter(({ type }) => type === "transcript-lines").at(-1)?.lines;
  await inbox.until(() => lines()?.at(-1)?.text === words ? true : undefined, "final interrupted caption");
  assert.deepEqual(lines().map(({ speaker, text }: { speaker: string; text: string }) => [speaker, text]), [
    ["you", "How did the build go?"], ["tot", transcript], ["you", "Wait, check the logs before the next build."],
  ]);
});

test("a conversational clarification stays in Realtime and does not claim interrupted audio was spoken", async (t) => {
  const h = await harness({
    bargeMs: 25,
    model: () => "gpt-realtime-2.1",
    identity: { assistant: "Tot", caller: "Pat" },
    context: { project: null, standingRules: "Keep voice answers brief.", openTasks: null },
  });
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  const say = (item_id: string, transcript: string) => {
    send({ type: "input_audio_buffer.committed", item_id });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript });
  };
  const started = (id: string, request: string) =>
    send({ type: "response.created", response: { id, metadata: { tot_request: request } } });
  const first = "Ask Main whether the connection itself costs anything when nobody is talking.";
  const clarification = "No, I mean, like just connected in general, like using it.";
  say("first", first);
  const [, workId] = await inbox.until(() => h.chat.submits[0], "Main verification request");
  const answer = "The connection itself and processed audio are billed differently.";
  h.chat.set(workId!, { status: "completed", messages: [{ done: true, text: answer }] });
  const initial = await upstream.inbox.event("response.create");
  assert.deepEqual(initial.response.reasoning, { effort: "minimal" });
  assert.equal(initial.response.tool_choice, "none");
  started("initial", String(initial.event_id));
  send({ type: "response.output_audio.delta", response_id: "initial", delta: Buffer.alloc(48000, 1).toString("base64") });
  send({ type: "response.output_audio_transcript.done", response_id: "initial", transcript: answer });
  send({ type: "response.done", response: { id: "initial", status: "completed" } });
  await inbox.until(() => inbox.items.find(({ binary }) => binary), "first answer queued to the client");
  client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
  await inbox.event("flush");

  say("clarification", clarification);
  const next = await upstream.inbox.event("response.create", (event) => event.event_id !== initial.event_id);
  assert.deepEqual(next.response.reasoning, { effort: "low" });
  assert.equal(next.response.tool_choice, "auto");
  assert.match(next.response.instructions, /Keep voice answers brief\./);
  assert.match(next.response.instructions, /The caller's saved name is "Pat"/);
  const context = JSON.parse(spokenText(next));
  assert.equal(context.request, clarification);
  assert.equal(context.callerName, "Pat");
  assert.equal(context.standingRules, "Keep voice answers brief.");
  assert.equal(context.recent.at(-1).tot, undefined, "completed generation is not completed playback");
  assert.equal(context.recent.at(-1).interrupted, true);
  assert.deepEqual(h.chat.submits.map(([text]) => text), [first]);
  started("clarification", String(next.event_id));
  const explained = "Just connected is different from actively processing audio.";
  send({ type: "response.output_audio.delta", response_id: "clarification", delta: Buffer.alloc(960, 2).toString("base64") });
  send({ type: "response.output_audio_transcript.done", response_id: "clarification", transcript: explained });
  send({ type: "response.done", response: { id: "clarification", status: "completed" } });
  await inbox.until(() => h.chat.records.find((entry) => entry.tot === explained), "finished call-only reply");
  assert.deepEqual(h.chat.submits.map(([text]) => text), [first]);

  say("external", "Ask Main to check the current pricing and show me the source.");
  const [text] = await inbox.until(() => h.chat.submits[1], "explicit request for current data");
  assert.match(text, /current pricing/);
});

test("Realtime holds a ready reply through the pause between commit and transcription", async (t) => {
  const h = await harness({ acknowledgeMs: 5_000 });
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  send({ type: "input_audio_buffer.committed", item_id: "first" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "first", transcript: "How did the build go?" });
  const [, id] = await inbox.until(() => h.chat.submits[0], "initial question");
  const item_id = "follow-up";
  send({ type: "input_audio_buffer.speech_started", item_id });
  await inbox.event("state", (event) => event.phase === "hearing");
  h.chat.set(id!, { status: "completed", messages: [{ text: "The build is ready.", done: true }] });
  await delay(260);
  assert.equal(speeches(upstream).length, 0, "a short pause inside a provider turn does not release the reply");
  send({ type: "input_audio_buffer.speech_stopped", item_id });
  send({ type: "input_audio_buffer.committed", item_id });
  assert.equal(await Promise.race([
    upstream.inbox.event("response.create").then(() => "spoke"),
    settle().then(() => "held"),
  ]), "held");
  send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript: "And what about the tests?" });
  await upstream.inbox.event("response.create");
  const [words] = await inbox.until(() => h.chat.submits[1], "follow-up transcribed before playback");
  assert.equal(words, "And what about the tests?");
});

const speeches = (upstream: { inbox: Inbox }) =>
  upstream.inbox.json().filter((event) => event.type === "response.create");
const spokenText = (event: { response: { input: { content: { text: string }[] }[] } }) =>
  event.response.input[0]!.content[0]!.text;
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

test("a generic wait stays quiet and only a request holding this turn asks for the chat", async (t) => {
  const h = await harness();
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  send({ type: "input_audio_buffer.committed", item_id: "a" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "Deploy it" });
  await inbox.until(() => h.chat.submits[0], "submission");
  const id = h.chat.submits[0]![1]!;
  h.chat.set(id, { status: "waiting", messages: [] });
  await settle();
  assert.equal(speeches(upstream).length, 0, "waiting on tools is not a question for the caller");
  assert.equal(inbox.json().some((event) => event.phase === "needs-input"), false);

  const approval = { kind: "permission" as const, prompt: "Run the deploy script?", voice: false };
  h.chat.set(id, { status: "waiting", messages: [], pending: [approval] });
  const ask = await upstream.inbox.event("response.create");
  assert.equal(spokenText(ask), "I need your approval in the chat before I can continue.");
  send({ type: "response.created", response: { id: "r1" } });
  send({ type: "response.done", response: { id: "r1", status: "completed" } });
  await inbox.event("state", (event) => event.phase === "needs-input");
  h.chat.set(id, { status: "waiting", messages: [], pending: [approval] });
  await settle();
  assert.equal(speeches(upstream).length, 1, "the same request is asked once");
  h.chat.set(id, {
    status: "completed",
    messages: [{ text: '```tot-result\n{"type":"work"}\n```', done: true }],
  });
  const done = await upstream.inbox.until(() => speeches(upstream)[1], "fallback speech");
  assert.match(JSON.stringify(done), /I put the details in the chat/);
  assert.doesNotMatch(JSON.stringify(upstream.inbox.json()), /"type\\":\\"work/);
});

test("a clarifying question that a spoken reply can answer is asked aloud", async (t) => {
  const h = await harness();
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  send({ type: "input_audio_buffer.committed", item_id: "a" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "Deploy it" });
  await inbox.until(() => h.chat.submits[0], "submission");
  h.chat.set(h.chat.submits[0]![1]!, { status: "waiting", messages: [],
    pending: [{ kind: "question", prompt: "Which branch should I deploy?", voice: true }] });
  const ask = await upstream.inbox.event("response.create");
  assert.equal(spokenText(ask), "Which branch should I deploy?");
});

async function verifyRealtimeLookupTiming(t: test.TestContext, desktop: boolean) {
  const h = await harness();
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  if (desktop) client.send(JSON.stringify({ type: "desktop-barge" }));
  const final = (item_id: string, transcript: string) =>
    send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript });
  send({ type: "input_audio_buffer.committed", item_id: "prior" });
  final("prior", "Did the build pass?");
  const [, prior] = await inbox.until(() => h.chat.submits[0], "initial question");

  const lookup = "What's the weather in Phoenix?";
  const followUp = "Also, how long did the build take?";
  const item_id = "lookup";
  const submit = h.chat.submit.bind(h.chat);
  let lookupSubmittedAt = 0;
  let lookupReadyAt = 0;
  let lookupTimer: ReturnType<typeof setTimeout> | undefined;
  t.after(() => clearTimeout(lookupTimer));
  h.chat.submit = async (words, id) => {
    if (words === lookup) {
      lookupSubmittedAt = performance.now();
      lookupTimer = setTimeout(() => {
        lookupReadyAt = performance.now();
        h.chat.set(id, { status: "completed", messages: [{ text: weatherReply, done: true }] });
      }, 400);
    }
    return submit(words, id);
  };

  send({ type: "input_audio_buffer.speech_started", item_id });
  await inbox.event("state", (event) => event.phase === "hearing");
  const lastFrame = Buffer.alloc(960, 1);
  const endedAt = performance.now();
  client.send(lastFrame);
  const append = await upstream.inbox.event("input_audio_buffer.append");
  const appendedAt = performance.now();
  assert.deepEqual(Buffer.from(String(append.audio), "base64"), lastFrame);
  await delay(180);
  const stoppedAt = performance.now();
  send({ type: "input_audio_buffer.speech_stopped", item_id });
  send({ type: "input_audio_buffer.committed", item_id });
  await delay(230);
  const finalAt = performance.now();
  final(item_id, lookup);
  await delay(100);
  send({ type: "input_audio_buffer.committed", item_id: "follow-up" });
  final("follow-up", followUp);

  await delay(600);
  assert.equal(speeches(upstream).length, 0, "a lookup must not cut ahead of the first answer");
  h.chat.set(prior!, { status: "completed", messages: [{ text: "The build passed.", done: true }] });
  const answer = "It’s 55°F and mostly cloudy in Phoenix. There’s an alert: Wind Advisory until 5 PM.";
  const spoken: string[] = [];
  let requestAt = 0;
  let audioSentAt = 0;
  let audioAt = 0;
  for (let index = 0; index < 3; index++) {
    const response = await upstream.inbox.until(() => speeches(upstream)[index], "speech request");
    const input = spokenText(response);
    const words = input.startsWith("{") ? JSON.parse(input).update : input;
    spoken.push(words);
    if (words === answer) requestAt = performance.now();
    const id = `response-${index}`;
    send({ type: "response.created", response: { id } });
    await delay(100);
    const pcm = Buffer.alloc(words === answer ? 960 : index === 0 ? 11_520 : 7_680, index + 2);
    if (words === answer) audioSentAt = performance.now();
    send({ type: "response.output_audio.delta", response_id: id, delta: pcm.toString("base64") });
    send({ type: "response.done", response: { id, status: "completed" } });
    const frame = await inbox.until(() => inbox.items.filter((item) => item.binary)[index], "client audio");
    assert.deepEqual(frame.data, pcm);
    if (words === answer) {
      audioAt = performance.now();
      break;
    }
  }
  assert.ok(audioAt && lookupSubmittedAt, "the lookup reached Main and returned audio to the client");
  const ms = (end: number, start: number) => Math.round(end - start);
  t.diagnostic(JSON.stringify({
    appendMs: ms(appendedAt, endedAt), vadFixtureMs: ms(stoppedAt, endedAt), transcriptFixtureMs: ms(finalAt, stoppedAt),
    finalToSubmitMs: ms(lookupSubmittedAt, finalAt), lookupFixtureMs: ms(lookupReadyAt, lookupSubmittedAt),
    readyToReadbackMs: ms(requestAt, lookupReadyAt), readbackFixtureMs: ms(audioSentAt, requestAt),
    relayMs: ms(audioAt, audioSentAt), totalToClientMs: ms(audioAt, endedAt),
  }));
  assert.deepEqual({ submissions: h.chat.submits.map(([words]) => words), spoken }, {
    submissions: ["Did the build pass?", lookup, followUp], spoken: ["The build passed.", answer],
  });
}

test("iPhone Realtime starts a transcribed lookup while the previous answer is pending",
  (t) => verifyRealtimeLookupTiming(t, false));
test("Rune Realtime starts a transcribed lookup while the previous answer is pending",
  (t) => verifyRealtimeLookupTiming(t, true));

test("a weather card finished while the run waits is spoken at once without filler", async (t) => {
  let clock = 0;
  const h = await harness({ now: () => clock });
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  clock = 1_000;
  send({ type: "input_audio_buffer.speech_started" });
  send({ type: "input_audio_buffer.speech_stopped" });
  send({ type: "input_audio_buffer.committed", item_id: "weather" });
  await settle();
  clock = 1_350;
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "weather", transcript: "What's the weather in Phoenix?" });
  const [, id] = await inbox.until(() => h.chat.submits[0], "submission");
  assert.equal(h.chat.records.length, 0, "a lookup goes to Main Tot");
  h.chat.set(id!, { status: "running", messages: [{ text: "Let me check.", done: true }] });
  await settle();
  assert.equal(speeches(upstream).length, 0, "a quick lookup skips both the host and Main preambles");
  clock = 3_350;
  h.chat.set(id!, { status: "waiting", messages: [
    { text: "Let me check.", done: true },
    { text: weatherReply, done: true },
  ] });
  const answer = await upstream.inbox.until(() => speeches(upstream)[0], "verified weather");
  const update = JSON.parse(spokenText(answer)).update;
  assert.equal(update, "It’s 55°F and mostly cloudy in Phoenix. There’s an alert: Wind Advisory until 5 PM.");
  assert.doesNotMatch(spokenText(answer), /in the chat|Let me check|tot-result|Mostly cloudy\\"|weather\.gov/);
  clock = 3_600;
  send({ type: "response.created", response: { id: "r1" } });
  send({ type: "response.output_audio.delta", response_id: "r1", delta: Buffer.alloc(960, 1).toString("base64") });
  await inbox.until(() => inbox.items.find(({ binary }) => binary), "answer audio");
  send({ type: "response.done", response: { id: "r1", status: "completed" } });
  h.chat.set(id!, { status: "waiting", messages: [
    { text: "Let me check.", done: true },
    { text: weatherReply, done: true },
  ] });
  await settle();
  assert.equal(speeches(upstream).length, 1, "nothing else is said while the run still waits");
  assert.deepEqual(h.latencies, [{ kind: "chat", transcriptMs: 350, answerMs: 2_000, audioMs: 250 }]);

  // An answered waiting turn gives way to the caller's next request.
  send({ type: "input_audio_buffer.committed", item_id: "next" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "next", transcript: "Is the build green?" });
  const [, next] = await inbox.until(() => h.chat.submits[1], "next submission");
  h.chat.set(next!, { status: "completed", messages: [{ text: "Yes, the build is green.", done: true }] });
  const second = await upstream.inbox.until(() => speeches(upstream)[1], "next answer");
  assert.equal(JSON.parse(spokenText(second)).update, "Yes, the build is green.");
});

test("the caller's name is answered at once from the saved preferred name, once", async (t) => {
  let clock = 0;
  const h = await harness({ identity: { assistant: "Tot", caller: "Pete" }, now: () => clock });
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  clock = 500;
  send({ type: "input_audio_buffer.speech_started" });
  send({ type: "input_audio_buffer.speech_stopped" });
  send({ type: "input_audio_buffer.committed", item_id: "name" });
  await settle();
  clock = 800;
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "name", transcript: "What's my name?" });
  const cue = await upstream.inbox.event("response.create");
  assert.equal(spokenText(cue), "You’re Pete.");
  const saved = await inbox.until(() => h.chat.records[0], "durable name turn");
  assert.equal(saved.caller, "What's my name?");
  assert.equal(saved.tot, "You’re Pete.");
  assert.equal(h.chat.submits.length, 0);
  clock = 1_000;
  send({ type: "response.created", response: { id: "r1" } });
  send({ type: "response.output_audio.delta", response_id: "r1", delta: Buffer.alloc(960, 1).toString("base64") });
  await inbox.until(() => inbox.items.find(({ binary }) => binary), "cue audio");
  send({ type: "response.done", response: { id: "r1", status: "completed" } });
  await settle();
  assert.equal(speeches(upstream).length, 1, "the chat's matching reply is not read back");
  assert.doesNotMatch(JSON.stringify(upstream.inbox.json()), /I’m checking|in the chat/);
  assert.deepEqual(h.latencies, [{ kind: "cue", transcriptMs: 300, answerMs: 0, audioMs: 200 }]);
});

test("without a saved name, the name question asks what to call the caller", async (t) => {
  const h = await harness({ identity: { assistant: "Tot", caller: null } });
  t.after(h.close);
  const { upstream, send } = await h.open();
  send({ type: "input_audio_buffer.committed", item_id: "name" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "name", transcript: "Who am I?" });
  const cue = await upstream.inbox.event("response.create");
  assert.equal(spokenText(cue), "I don’t have your name saved yet. What should I call you?");
});

async function verifyProjectResultReadback(t: test.TestContext, desktop: boolean, interrupt = false) {
  const h = await harness();
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  if (desktop) client.send(JSON.stringify({ type: "desktop-barge" }));
  const say = (item_id: string, transcript: string) => {
    send({ type: "input_audio_buffer.committed", item_id });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript });
  };
  const play = async (id: string, transcript: string) => {
    send({ type: "response.created", response: { id } });
    send({ type: "response.output_audio.delta", response_id: id, delta: Buffer.alloc(960, 1).toString("base64") });
    send({ type: "response.output_audio_transcript.done", response_id: id, transcript });
    send({ type: "response.done", response: { id, status: "completed" } });
    await settle();
  };
  say("ask", "What's the latest in NFL Pick'em?");
  const [, parent] = await inbox.until(() => h.chat.submits[0], "handoff request");
  const accepted = { id: "persona:handoff", bot: "nfl-pickem", result: null };
  h.chat.set(parent!, { status: "completed", messages: [{ text: "See the project thread for details.", done: true },
    { text: "I sent that to nfl-pickem.", done: true }],
    handoffs: [accepted] });
  const ack = await upstream.inbox.event("response.create");
  assert.equal(JSON.parse(spokenText(ack)).update, "I sent that to nfl-pickem.");
  await play("ack", "I sent that to nfl-pickem.");

  // The caller moves on while the project bot works; the call stays free.
  say("next", "Is the build green?");
  const [, later] = await inbox.until(() => h.chat.submits[1], "later request");
  h.chat.set(later!, { status: "completed", messages: [{ text: "Yes, the build is green.", done: true }] });
  const build = await upstream.inbox.until(() => speeches(upstream)[1], "later answer");
  assert.equal(JSON.parse(spokenText(build)).update, "Yes, the build is green.");
  send({ type: "response.created", response: { id: "build" } });
  // The verified result lands while Tot is still speaking; it waits for the next gap.
  const outcome = "The Christmas theme is built locally and not shipped. Production is on 0.36.0.";
  const update = desktop ? `The verification covered ${"the local schedule, ".repeat(65)}and found no blockers. ${outcome}` : outcome;
  h.chat.set(parent!, { status: "completed", messages: [{ text: "I sent that to nfl-pickem.", done: true }],
    handoffs: [{ ...accepted, result: `I sent that to nfl-pickem. ${update}` }] });
  await settle();
  assert.equal(speeches(upstream).length, 2, "the result does not talk over the current reply");
  send({ type: "response.output_audio.delta", response_id: "build", delta: Buffer.alloc(960, 1).toString("base64") });
  send({ type: "response.output_audio_transcript.done", response_id: "build", transcript: "Yes, the build is green." });
  send({ type: "response.done", response: { id: "build", status: "completed" } });
  const result = await upstream.inbox.until(() => speeches(upstream)[2], "project result");
  const context = JSON.parse(spokenText(result));
  assert.equal(context.from, "nfl-pickem");
  assert.equal(context.request, "What's the latest in NFL Pick'em?");
  assert.equal(context.update, update, "a long first line does not displace the actual result");
  assert.match(result.response.instructions, desktop ? /Speak the result itself/ : /Read only the value of `update` aloud/);
  assert.equal(context.alreadySaid, "I sent that to nfl-pickem.", "the handoff is context, not repeated");
  if (interrupt) {
    send({ type: "response.created", response: { id: "result" } });
    send({ type: "response.output_audio.delta", response_id: "result", delta: Buffer.alloc(960, 1).toString("base64") });
    await inbox.until(() => inbox.items.filter(({ binary }) => binary)[2], "project result audio");
    client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
    assert.equal((await upstream.inbox.event("response.cancel")).response_id, "result");
    await inbox.event("flush");
    send({ type: "response.output_audio.delta", response_id: "result", delta: Buffer.alloc(960, 2).toString("base64") });
  } else {
    await play("result", outcome);
  }
  const audio = inbox.items.filter(({ binary }) => binary);
  assert.equal(audio.length, 3, "the acknowledgment, intervening reply and project result all reach the client");
  assert.deepEqual(audio[2]!.data, Buffer.alloc(960, 1));
  h.chat.set(parent!, { status: "completed", messages: [{ text: "I sent that to nfl-pickem.", done: true }],
    handoffs: [{ ...accepted, result: update }] });
  await settle();
  assert.equal(speeches(upstream).length, 3, "the result is not requested twice, even after interruption");
  assert.equal(inbox.items.filter(({ binary }) => binary).length, 3, "late cancelled audio never reaches the client");
  assert.equal(h.chat.submits.length, 2, "the caller never re-asks and Main Tot is not woken");
}

test("iPhone Realtime speaks an accepted project handoff result once after an intervening answer",
  (t) => verifyProjectResultReadback(t, false));
test("Rune Realtime speaks an accepted project handoff result once after an intervening answer",
  (t) => verifyProjectResultReadback(t, true));
test("Rune Realtime can interrupt a project result without replaying or resubmitting it",
  (t) => verifyProjectResultReadback(t, true, true));

for (const [mode, outcome] of [
  ["played", "speaks a project result once"],
  ["failed", "keeps a failed announcement ready for Wake"],
  ["wake", "wakes on the announcement connection after playback"],
  ["revoked", "does not announce a result that became unavailable while connecting"],
] as const) {
  test(`snoozed Realtime ${outcome}`, async (t) => {
    const h = await harness({ idleMs: 300, identity: { assistant: "Tot", caller: "Pete" } });
    t.after(h.close);
    const { client, inbox, upstream, send } = await h.open();
    const command = (type: string, fields = {}) => client.send(JSON.stringify({ type, ...fields }));
    const event = (connection: typeof upstream, payload: object) => connection.socket.send(JSON.stringify(payload));
    const request = "What's the latest in NFL Pick'em?";
    const acknowledgement = "I sent that to NFL Pick'em.";
    command("snooze-capable", { announce: true });
    send({ type: "input_audio_buffer.committed", item_id: "request" });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id: "request", transcript: request });
    const [, parent] = await inbox.until(() => h.chat.submits[0], "project request");
    const handoff = { id: "persona:exact", bot: "NFL Pick'em", result: null };
    const messages = [{ text: acknowledgement, done: true }];
    h.chat.set(parent!, { status: "completed", messages, handoffs: [handoff] });
    await upstream.inbox.event("response.create");
    send({ type: "response.created", response: { id: "ack" } });
    send({ type: "response.output_audio.delta", response_id: "ack", delta: Buffer.alloc(960, 1).toString("base64") });
    send({ type: "response.output_audio_transcript.done", response_id: "ack", transcript: acknowledgement });
    send({ type: "response.done", response: { id: "ack", status: "completed" } });
    const initialClosed = once(upstream.socket, "close");
    const count = () => inbox.json().length;
    const stateAfter = (offset: number, phase: string) =>
      inbox.until(() => inbox.json().slice(offset).find((item) => item.type === "state" && item.phase === phase), phase);
    await stateAfter(0, "snoozed");
    await initialClosed;
    assert.equal((await inbox.event("mic")).on, false);
    assert.equal(h.upstreams.length, 1, "unfinished work does not reopen a provider session");

    const update = "The schedule is ready for review.";
    const beforeResult = count();
    h.chat.set(parent!, { status: "completed", messages, handoffs: [{ ...handoff, result: update }] });
    await stateAfter(beforeResult, "announcing");
    const announcement = await inbox.until(() => h.upstreams[1], "announcement connection");
    await announcement.inbox.event("session.update");
    if (mode === "revoked") {
      const closed = once(announcement.socket, "close");
      h.chat.set(parent!, { status: "completed", messages: [] });
      event(announcement, { type: "session.updated" });
      await closed;
      assert.equal(speeches(announcement).length, 0, "the stale result never reaches the voice model");
      assert.equal(h.chat.submits.length, 1);
      return;
    }
    event(announcement, { type: "session.updated" });
    const response = await announcement.inbox.event("response.create") as {
      response: { metadata: object; input: { content: { text: string }[] }[] };
    };
    assert.equal(JSON.parse(spokenText(response)).request, request);
    assert.equal(JSON.parse(spokenText(response)).update, update);
    client.send(Buffer.from([1, 2, 3, 4]));
    const response_id = "announcement";
    const responseMeta = { id: response_id, metadata: response.response.metadata };
    event(announcement, { type: "response.created", response: responseMeta });
    const played = mode !== "failed";
    if (played) {
      event(announcement, { type: "response.output_audio.delta", response_id, delta: Buffer.alloc(960, 1).toString("base64") });
      event(announcement, { type: "response.output_audio_transcript.done", response_id, transcript: update });
      await inbox.until(() => inbox.items.filter(({ binary }) => binary)[1], "announcement audio");
    }
    if (mode === "wake") {
      command("wake");
      event(announcement, { type: "response.done", response: { ...responseMeta, status: "completed" } });
      await inbox.event("mic", (item) => item.on === true);
      client.send(Buffer.from([5, 6, 7, 8]));
      const forwarded = await announcement.inbox.event("input_audio_buffer.append");
      assert.equal(forwarded.audio, "BQYHCA==", "only audio after Wake reaches the announcement connection");
      assert.equal(h.upstreams.length, 2);
      assert.equal(speeches(announcement).length, 1);
      assert.equal(h.chat.submits.length, 1);
      return;
    }
    const announcedClosed = once(announcement.socket, "close");
    event(announcement, { type: "response.done", response: { ...responseMeta, status: played ? "completed" : "failed" } });
    const snoozed = await stateAfter(beforeResult, "snoozed");
    assert.equal(snoozed.ready, !played);
    await announcedClosed;
    assert.equal(announcement.inbox.json().some(({ type }) => type === "input_audio_buffer.append"), false);

    const beforeWake = count();
    command("wake");
    const woken = await inbox.until(() => h.upstreams[2], "woken connection");
    const setup = await woken.inbox.event("session.update");
    assert.match(JSON.stringify(setup), /Pete/);
    assert.equal(inbox.json().slice(beforeWake).some((item) => item.type === "mic" && item.on), false);
    event(woken, { type: "session.updated" });
    await inbox.event("mic", (item) => item.on === true);
    if (!played) {
      const retry = await woken.inbox.event("response.create");
      assert.equal(JSON.parse(spokenText(retry)).update, update);
    } else {
      await stateAfter(beforeWake, "listening");
      client.send(Buffer.from([5, 6, 7, 8]));
      await woken.inbox.event("input_audio_buffer.append");
      assert.equal(speeches(woken).length, 0, "Wake does not repeat the played result");
    }
    const transcript = inbox.json().filter(({ type }) => type === "transcript-lines").at(-1)?.lines;
    assert.ok(transcript.some((line: { text: string }) => line.text === request));
    assert.equal(h.chat.submits.length, 1, "Wake never submits the original request again");
  });
}

test("a finished turn without an accepted handoff starts no result watch", async (t) => {
  const h = await harness();
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  send({ type: "input_audio_buffer.committed", item_id: "ask" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "ask", transcript: "Ask nfl-pickem for the latest." });
  const [, id] = await inbox.until(() => h.chat.submits[0], "request");
  h.chat.set(id!, { status: "completed", messages: [{ text: "nfl-pickem's queue is held, so I couldn't send that.", done: true }] });
  await upstream.inbox.event("response.create");
  send({ type: "response.created", response: { id: "r1" } });
  send({ type: "response.done", response: { id: "r1", status: "completed" } });
  await settle();
  h.chat.set(id!, { status: "completed", messages: [{ text: "nfl-pickem's queue is held, so I couldn't send that.", done: true }] });
  await settle();
  assert.equal(speeches(upstream).length, 1);
});

test("readback keeps sentences intact and sends excess prose to the chat", async (t) => {
  const h = await harness();
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  send({ type: "input_audio_buffer.committed", item_id: "long" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "long", transcript: "How did the build go?" });
  const [, id] = await inbox.until(() => h.chat.submits[0], "submission");
  const first = "The build passed.";
  const detail = `${"detail ".repeat(55).trim()}.`;
  const other = `${"verify ".repeat(55).trim()}.`;
  const excess = `${"extra ".repeat(40).trim()}.`;
  h.chat.set(id!, {
    status: "completed",
    messages: [{ text: [first, detail, detail, other, excess].join(" "), done: true }],
  });
  const calls = () => upstream.inbox.json().filter(({ type }) => type === "response.create");
  const request = await upstream.inbox.until(() => calls()[0], "bounded recap");
  const recap = JSON.parse(request.response.input[0].content[0].text);
  assert.equal(recap.update, [first, detail, other].join(" "));
  assert.equal(recap.moreInChat, true);
  send({ type: "response.done", response: { id: "r0", status: "completed" } });
  await inbox.event("state", (event) => event.phase === "listening" && event.caption !== null);

  send({ type: "input_audio_buffer.committed", item_id: "oversized" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "oversized", transcript: "Check the build logs." });
  const [, nextId] = await inbox.until(() => h.chat.submits[1], "second submission");
  h.chat.set(nextId!, { status: "completed", messages: [{ text: `${detail.slice(0, -1)} ${detail.slice(0, -1)} ${excess}`, done: true }] });
  const next = await upstream.inbox.until(
    () => calls()[1],
    "oversized reply fallback",
  );
  assert.equal(next.response.input[0].content[0].text, "The full reply is in the chat.");
  send({ type: "response.done", response: { id: "r4", status: "completed" } });
  await inbox.event("state", (event) =>
    event.phase === "listening" && (event.caption as { text?: string } | null)?.text === "The full reply is in the chat.");
  assert.equal(calls().length, 2);
  assert.equal(h.chat.submits.length, 2);
});

test("readback requests minimal reasoning on supported models without changing VAD", async (t) => {
  let model = "gpt-realtime-2.1";
  const h = await harness({ model: () => model });
  t.after(h.close);
  const speak = async (item_id: string) => {
    const { inbox, upstream, send } = await h.open();
    const setup = await upstream.inbox.event("session.update");
    assert.deepEqual((setup as { session?: { audio: { input: { turn_detection: unknown } } } }).session?.audio.input.turn_detection, {
      type: "semantic_vad", eagerness: "high", create_response: false, interrupt_response: false,
    });
    send({ type: "input_audio_buffer.speech_started", item_id });
    await inbox.event("state", (event) => event.phase === "hearing");
    send({ type: "input_audio_buffer.speech_stopped", item_id });
    await inbox.event("state", (event) => event.phase === "waiting");
    send({ type: "input_audio_buffer.committed", item_id });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript: "Check the build." });
    const [, id] = await inbox.until(() => h.chat.submits[item_id === "reasoning" ? 0 : 1], "submission");
    h.chat.set(id!, { status: "completed", messages: [{ text: "It's ready.", done: true }] });
    const result = await upstream.inbox.event("response.create");
    return result.response as { reasoning?: unknown; conversation: string; input: { content: { text: string }[] }[] };
  };
  const supported = await speak("reasoning");
  assert.deepEqual(supported.reasoning, { effort: "minimal" });
  assert.equal(supported.conversation, "none");
  assert.equal(JSON.parse(supported.input[0]!.content[0]!.text).update, "It's ready.");
  model = "gpt-realtime";
  const legacy = await speak("legacy");
  assert.deepEqual(legacy.input, supported.input);
  assert.equal(legacy.reasoning, undefined);
});

test("usage diagnostics emit only provider counts, including interrupted readback, once", async (t) => {
  fixtureEnv(t, "TOT_HARNESS_PERFORMANCE", "1");
  const reports: unknown[] = [];
  t.mock.method(console, "info", (line: string) => reports.push(JSON.parse(line)));
  const h = await harness();
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  const transcript = { type: "conversation.item.input_audio_transcription.completed", item_id: "private-item",
    transcript: "Check the build.", usage: { type: "duration", seconds: 1.25, key: "omit-me" } };
  send({ type: "input_audio_buffer.committed", item_id: transcript.item_id });
  send(transcript);
  send(transcript);
  const [, id] = await inbox.until(() => h.chat.submits[0], "submission");
  h.chat.set(id!, { status: "completed", messages: [{ text: "It's ready.", done: true }] });
  await upstream.inbox.event("response.create");
  send({ type: "response.created", response: { id: "private-reply" } });
  client.send(JSON.stringify({ type: "interrupt" }));
  await upstream.inbox.event("response.cancel");
  const cancellation = { type: "response.done", response: { id: "private-reply", status: "cancelled",
    usage: { input_tokens: 19, input_token_details: { audio_tokens: 0, cached_tokens: 2 },
      output_tokens: 12, output_token_details: { audio_tokens: 9, text_tokens: "omit-me" } } } };
  send(cancellation);
  send(cancellation);
  send({ ...transcript, item_id: "token-transcript", transcript: "", usage: { type: "tokens", input_tokens: 8, output_tokens: 3 } });
  await inbox.event("state", (event) => event.notice === "I didn’t catch that. Try saying it again.");
  assert.deepEqual(reports, [
    { metric: "tot.voice.usage", kind: "transcription", audioSeconds: 1.25 },
    { metric: "tot.voice.usage", kind: "readback", inputTokens: 19, cachedInputTokens: 2, inputAudioTokens: 0, outputTokens: 12, outputAudioTokens: 9 },
    { metric: "tot.voice.usage", kind: "transcription", inputTokens: 8, outputTokens: 3 },
  ]);
});

test("a request the chat keeps refusing is reported after three attempts with the same ID", async (t) => {
  const h = await harness();
  t.after(h.close);
  const { inbox, upstream, send } = await h.open();
  h.chat.failures = 3;
  send({ type: "input_audio_buffer.committed", item_id: "a" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "Ship it" });
  const speech = await upstream.inbox.event("response.create");
  assert.match(JSON.stringify(speech), /Tot Chat is reconnecting/);
  await inbox.event("state", (event) => event.notice === "Tot Chat is reconnecting.");
  assert.equal(h.chat.submits.length, 3);
  assert.equal(new Set(h.chat.submits.map(([, id]) => id)).size, 1);
});

test("ending a call waits for a pending transcript, then closes both sockets", async (t) => {
  const h = await harness();
  t.after(h.close);
  const { client, inbox, upstream, send } = await h.open();
  send({ type: "input_audio_buffer.speech_started" });
  await inbox.event("state", (event) => event.phase === "hearing");
  client.send(JSON.stringify({ type: "end" }));
  await upstream.inbox.event("input_audio_buffer.commit");
  await inbox.event("state", (event) => event.phase === "closing");
  const disconnected = Promise.all([once(client, "close"), once(upstream.socket, "close")]);
  send({ type: "input_audio_buffer.committed", item_id: "late" });
  send({ type: "conversation.item.input_audio_transcription.completed", item_id: "late", transcript: "One more thing" });
  const ended = await inbox.event("ended");
  assert.equal(ended.reason, null);
  await disconnected;
  await h.calls[0]!.delivered;
  assert.deepEqual(h.chat.submits.map(([text]) => text), ["One more thing"]);
});

test("a dropped client or OpenAI connection cleans up the other side", async (t) => {
  const h = await harness();
  t.after(h.close);
  const first = await h.open();
  first.client.terminate();
  await once(first.upstream.socket, "close");

  const second = await h.open();
  second.upstream.socket.close();
  const ended = await second.inbox.event("ended");
  assert.match(String(ended.reason), /lost its connection to OpenAI/);
  await once(second.client, "close");
});

test("an OpenAI key without voice access ends the call with a clear reason", async (t) => {
  const h = await harness({ reject: 401 });
  t.after(h.close);
  const client = h.connect(h.ticket());
  const inbox = new Inbox(client);
  const ended = await inbox.event("ended");
  assert.match(String(ended.reason), /OpenAI key can’t use voice/);
  await once(client, "close");
});

test("starting voice needs a paired device with chat access, and revoking it ends the call", async () => {
  const token = randomBytes(32).toString("base64url");
  const device = {
    deviceId: "phone-one",
    instanceId: "host-one",
    endpoint: "https://tot.test",
    origin: "https://tot.test",
    label: "Phone",
    deviceLabel: "Phone",
    scopes: PAIRING_SCOPES,
    createdAt: Date.now(),
    expiresAt: null,
    revokedAt: null as number | null,
    tokenHash: createHash("sha256").update(token).digest("hex"),
  };
  const values = new Map<string, unknown>([
    ["pairing:instanceId", "host-one"],
    ["pairing:devices", [device]],
  ]);
  const store = {
    get: (key: string, fallback = null) => values.get(key) ?? fallback,
    set: (key: string, value: unknown) => values.set(key, value),
  } as unknown as Store;
  const pairing = new Pairing(store, {
    endpoint: "https://tot.test",
    localOrigins: new Set(["http://127.0.0.1:4317"]),
  });
  pairing.requireRemoteDevices = true;
  const res = { setHeader() {} } as unknown as ServerResponse<IncomingMessage> & {
    req: IncomingMessage;
  };
  const url = new URL("/api/voice/call", "https://tot.test");
  const request = (authorization?: string) =>
    ({
      method: "POST",
      headers: {
        host: "tot.test",
        origin: "https://tot.test",
        "x-tot-instance": "host-one",
        "x-tot-request": "1",
        ...(authorization ? { authorization } : {}),
      },
    }) as unknown as IncomingMessage;
  await assert.rejects(pairing.guard(request(), res, url), /expired or was revoked/);
  const access = await pairing.guard(request(`Bearer ${token}`), res, url);
  assert.equal(access!.device!.deviceId, "phone-one");
  const dictation = new URL("/api/voice/dictation", "https://tot.test");
  const dictationStatus = { ...request(`Bearer ${token}`), method: "GET" } as IncomingMessage;
  const voiceSettings = new URL("/api/voice/settings", "https://tot.test");
  device.scopes = ["read"];
  await assert.rejects(pairing.guard(request(`Bearer ${token}`), res, url), /not been approved/);
  await pairing.guard(dictationStatus, res, voiceSettings);
  await assert.rejects(pairing.guard(request(`Bearer ${token}`), res, voiceSettings), /not been approved/);
  device.scopes = ["read", "settings:write"];
  await pairing.guard(request(`Bearer ${token}`), res, voiceSettings);
  device.scopes = ["read", "chat:write"];
  await pairing.guard(request(`Bearer ${token}`), res, url);
  await assert.rejects(pairing.guard(request(`Bearer ${token}`), res, dictation), /not been approved/);
  await assert.rejects(pairing.guard(dictationStatus, res, dictation), /not been approved/);
  await assert.rejects(
    pairing.guard(request(`Bearer ${token}`), res, new URL("/api/voice/key", "https://tot.test")),
    /not been approved/,
  );

  let ended = 0;
  pairing.stream(access!.device, { end: () => ended++, once: () => {} });
  pairing.revoke("phone-one");
  assert.equal(ended, 1);
  pairing.close();
});

test("the voice key stays on the host in an owner-only file and the environment wins", () => {
  const dir = mkdtempSync(join(tmpdir(), "tot-voice-key-"));
  try {
    const env: NodeJS.ProcessEnv = {};
    const keys = new VoiceKey(dir, env);
    assert.deepEqual(keys.status(), { configured: false, source: null });
    const secret = `sk-test-${randomBytes(24).toString("base64url")}`;
    assert.throws(() => keys.save("not-a-key"), (error: Error) => !error.message.includes("not-a-key"));
    assert.throws(() => keys.save(`sk-short`), /start with sk-/);
    assert.deepEqual(keys.save(`  ${secret}\n`), { configured: true, source: "settings" });
    assert.equal(statSync(keys.path).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "voice")).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(join(dir, "voice")), ["openai-api-key"]);
    assert.equal(JSON.stringify(keys.status()).includes(secret), false);
    // Read for each call: another reader sees the saved key without a restart.
    assert.equal(new VoiceKey(dir, env).read()?.key, secret);
    env[VOICE_KEY_ENV] = " sk-from-environment-0000000000 ";
    assert.deepEqual(keys.read(), { key: "sk-from-environment-0000000000", source: "environment" });
    delete env[VOICE_KEY_ENV];
    assert.deepEqual(keys.clear(), { configured: false, source: null });
    assert.equal(keys.read(), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
