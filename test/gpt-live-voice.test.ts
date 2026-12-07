import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { VoiceCallThreads } from "../src/voice/call-thread.ts";
import { mainVoiceChat } from "../src/voice/main-chat.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { WorkRow } from "../src/shared/records.ts";
import { rememberFact } from "../src/personal-memory.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeThread } from "./fixtures/native-projection.ts";
import { ProjectWorkFeed, type ProjectWorkSnapshot } from "../src/chat/project-work-feed.ts";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import { backchannel } from "../src/voice/spoken-input.ts";
import {
  GPT_LIVE_MODEL,
  GPT_LIVE_VOICE,
  gptLiveModel,
  LiveTranscript,
  LiveVoiceCall,
  liveWorkQuestion,
  liveWorkProject,
  liveSessionStart,
  voiceEngine,
} from "../src/voice/gpt-live.ts";
import { VoiceSockets, VOICE_PROTOCOL, VOICE_SOCKET_PATH, type VoiceChat, type VoiceExchange, type VoiceIdentity, type VoiceReply } from "../src/voice/live-voice.ts";

// A symptom fixture shaped like the reported call, not current weather.
const weatherReply = "```tot-result\n" + JSON.stringify({
  type: "weather", location: "Phoenix", temperature: "55°F", condition: "cloudy",
  summary: "Mostly cloudy", alert: "Wind Advisory until 5 PM", high: "62°F",
  source: { label: "National Weather Service", url: "https://weather.gov" },
}) + "\n```";

test("GPT-Live is the default engine; Realtime is only an explicit rollback", () => {
  assert.equal(voiceEngine({}), "gpt-live");
  assert.equal(voiceEngine({ TOT_OPENAI_VOICE_ENGINE: "realtime" }), "realtime");
  assert.throws(() => voiceEngine({ TOT_OPENAI_VOICE_ENGINE: "both" }));
  assert.equal(gptLiveModel({}), "gpt-live-1.1");
  assert.throws(() => gptLiveModel({ TOT_OPENAI_VOICE_MODEL: "gpt-realtime-2.1" }), /TOT_OPENAI_VOICE_ENGINE=realtime/,
    "a Realtime model never silently runs on GPT-Live");
});

test("session.start keeps the marin voice, stores nothing and feeds only bounded saved context", () => {
  const start = liveSessionStart({
    model: GPT_LIVE_MODEL,
    identity: { assistant: "Tot", caller: "Pete" },
    recent: [{ caller: "old" }, { caller: "x".repeat(900), tot: "y".repeat(900) }, { caller: "b" }, { caller: "c" }],
    safetyIdentifier: "f".repeat(64),
  });
  assert.equal(start.type, "session.start");
  assert.equal(start.session.model, "gpt-live-1.1");
  assert.deepEqual(start.session.audio, { format: { type: "audio/pcm", rate: 24_000 }, output: { voice: "marin" } });
  assert.equal(GPT_LIVE_VOICE, "marin");
  assert.equal(start.session.store, false);
  assert.deepEqual(start.session.delegation, { type: "client", acknowledgement_delay_ms: 800 });
  assert.equal(start.session.safety_identifier, "f".repeat(64));
  assert.match(start.session.input[0]!.content[0]!.text, /saved name is "Pete"/);
  assert.match(start.session.instructions, /who you are, answer directly on the call without delegating/);
  assert.match(start.session.instructions, /stable general knowledge.*Don't delegate these/);
  assert.match(start.session.instructions, /host date and time questions directly, with no preface/);
  assert.doesNotMatch(start.session.instructions, /Delegate questions about the current date or time/);
  assert.match(start.session.instructions, /Stay silent while the caller speaks.*No 'mm-hmm'/);
  assert.match(start.session.instructions, /I’m Tot, your head developer and project lead\./);
  assert.equal(start.session.instructions.includes("x".repeat(321)), false, "context is bounded");
  assert.equal(start.session.instructions.includes('"caller":"old"'), false, "only the last three exchanges");
  assert.equal(start.session.instructions.includes('"caller":"c"'), true);
  const unnamed = liveSessionStart({ model: GPT_LIVE_MODEL, identity: { assistant: "Tot", caller: null } });
  assert.match(unnamed.session.input[0]!.content[0]!.text, /No name is saved/);
  assert.equal(unnamed.session.instructions.includes("Recent exchanges"), false);
});

test("backchannels are acknowledgements, not answers", () => {
  for (const text of ["Mm-hmm.", "mm.", "Okay.", "Sure", "Got it.", "Go on.", "Yeah"]) assert.equal(backchannel(text), true, text);
  for (const text of ["You're Pete.", "It's 55 degrees.", "Okay, here's what I found."]) assert.equal(backchannel(text), false, text);
});

test("transcript fragments become one bubble across a pause, a late fragment and duplicates", () => {
  const groups = new LiveTranscript({ settleMs: 50, totIdleMs: 1_000 });
  let now = 1_000;
  groups.addCaller("Can you check", 0, 400, "c1", now);
  // A thinking pause: nothing for 2.5 seconds of audio, and silence alone closes nothing.
  now += 2_500;
  assert.deepEqual(groups.take(now), []);
  // GPT-Live's brief acknowledgement mid-thought.
  groups.addTot("Mm-hmm.", 2_600, 2_900, "t1", now);
  groups.addCaller(" in Phoenix", 3_600, 4_000, "c3", now);
  // The slow fragment from before the pause arrives after a later one.
  groups.addCaller(" the weather", 500, 900, "c2", now + 5);
  // Replays by event ID and by identical timing are ignored.
  groups.addCaller(" the weather", 500, 900, "c2", now + 6);
  groups.addCaller(" in Phoenix", 3_600, 4_000, undefined, now + 6);
  assert.equal(groups.open, "Can you check the weather in Phoenix");
  groups.delegate("del_1", 4_100, now + 10);
  assert.deepEqual(groups.take(now + 20), [], "a delegation settles before its words are sent");
  groups.addCaller(" please", 4_000, 4_090, "c4", now + 30);
  assert.deepEqual(groups.take(now + 80), [
    { kind: "delegated", caller: "Can you check the weather in Phoenix please", tot: "", delegation: "del_1" },
  ]);
  assert.deepEqual(groups.take(now + 1_000), [], "each bubble is taken once");
});

test("lookup filler and punctuation at a handoff do not split one spoken project question", () => {
  const groups = new LiveTranscript({ settleMs: 50, totIdleMs: 500 });
  groups.addCaller("What's being worked on in the NFL Pick'em project right now", 200, 1_000, "c1", 1);
  groups.addTot("I'll take a look.", 1_050, 1_150, "t1", 10);
  assert.deepEqual(groups.take(800), [], "a preamble isn't an answer");
  groups.delegate("d1", 1_200, 810);
  groups.addCaller("? Like what we have been working on?", 1_230, 1_600, "c2", 820);
  assert.deepEqual(groups.take(900), [{
    kind: "delegated", caller: "What's being worked on in the NFL Pick'em project right now? Like what we have been working on?",
    tot: "", delegation: "d1",
  }]);
  assert.deepEqual(groups.take(1_000, true), []);
  assert.equal(liveWorkProject("All right, I'm just testing you out. So can you tell me what's being worked on in the NFL Pick'em project right now? Like what we have been working on?"), "nfl pick'em");
  assert.equal(liveWorkProject("What's being worked on in NFL Pick’em right now?"), "nfl pick'em");
  assert.equal(liveWorkProject("Restart the preview in NFL Pick'em."), undefined);
});

test("a real answer ends the caller's turn; a follow-up is its own bubble; overlapping speech stays apart", () => {
  const groups = new LiveTranscript({ settleMs: 10, totIdleMs: 500 });
  groups.addCaller("What's my", 0, 300, "c1", 0);
  groups.addCaller(" name?", 300, 600, "c2", 0);
  groups.addTot("You're", 900, 1_100, "t1", 10);
  groups.addTot(" Pete.", 1_100, 1_300, "t2", 10);
  // The caller talks over the end of Tot's answer.
  groups.addCaller("And what time", 1_200, 1_600, "c3", 20);
  groups.addTot(" Anything else?", 1_300, 1_700, "t3", 20);
  assert.deepEqual(groups.take(40), [{ kind: "native", caller: "What's my name?", tot: "You're Pete." }]);
  groups.addCaller(" is it?", 1_600, 1_900, "c4", 50);
  // No answer yet and the caller stops talking: the bubble stays open until the call ends.
  assert.deepEqual(groups.take(5_000), []);
  assert.deepEqual(groups.take(5_000, true), [{ kind: "unanswered", caller: "And what time is it?", tot: "" }]);
});

test("output captions arriving first still seal earlier turns before a project delegation", () => {
  const groups = new LiveTranscript({ settleMs: 10, totIdleMs: 500 });
  groups.addTot("Hi Pete.", 1_000, 1_400, "t1", 10);
  groups.addCaller("Hello.", 0, 500, "c1", 20);
  groups.addTot("I’m Tot.", 2_500, 2_800, "t2", 30);
  groups.addCaller("Who are you?", 1_800, 2_200, "c2", 40);
  groups.addCaller("What’s new in the project?", 3_500, 4_100, "c3", 50);
  groups.delegate("del_project", 4_200, 60);
  assert.deepEqual(groups.take(100), [
    { kind: "native", caller: "Hello.", tot: "Hi Pete." },
    { kind: "native", caller: "Who are you?", tot: "I’m Tot." },
    { kind: "delegated", caller: "What’s new in the project?", tot: "", delegation: "del_project" },
  ]);
  assert.equal(groups.addCaller("Hello.", 0, 520, "late", 150), false);
});

test("a native answer followed by a delegation of the same words is one request", () => {
  const groups = new LiveTranscript({ settleMs: 50, totIdleMs: 1_000 });
  groups.addCaller("Start the deploy for Field Notes.", 0, 900, "c1", 0);
  groups.addTot("Sure, I'll send that over.", 1_000, 1_800, "t1", 10);
  groups.delegate("del_1", 1_900, 20);
  assert.deepEqual(groups.take(100), [
    { kind: "delegated", caller: "Start the deploy for Field Notes.", tot: "", delegation: "del_1" },
  ]);
});

test("a delegation waits for delayed caller captions before closing its transcript range", () => {
  const groups = new LiveTranscript({ settleMs: 600, totIdleMs: 3_000 });
  groups.delegate("d1", 2_000, 0);
  assert.deepEqual(groups.take(700), [], "the provider can delegate before sending the words");
  assert.equal(groups.addCaller("Check", 1_000, 1_300, "late", 900), true);
  assert.deepEqual(groups.take(1_000), [], "do not dispatch the first late fragment on its own");
  assert.equal(groups.addCaller(" the preview.", 1_300, 1_800, "late_tail", 1_100), true);
  assert.deepEqual(groups.take(1_700), [
    { kind: "delegated", caller: "Check the preview.", tot: "", delegation: "d1" },
  ]);
  assert.deepEqual(groups.take(3_000), []);
  groups.delegate("d2", 4_000, 3_000);
  assert.deepEqual(groups.take(6_000), [{ kind: "delegated", caller: "", tot: "", delegation: "d2" }]);
});

class FakeChat {
  submits: [string, string][] = [];
  records: { id: string; caller: string; tot?: string }[] = [];
  recentCalls = 0;
  replyReads = 0;
  runningWork?: (project?: string) => Promise<string>;
  exchanges: VoiceExchange[] = [{ caller: "What did Field Notes say?", tot: "The build passed.", at: Date.now() }];
  projectRequest?: VoiceChat["projectRequest"];
  lastLiveStart?: VoiceChat["lastLiveStart"];
  private replies = new Map<string, VoiceReply>();
  private listeners = new Set<() => void>();
  recent() {
    this.recentCalls++;
    return this.exchanges;
  }
  async submit(text: string, id: string) {
    this.submits.push([text, id]);
    return { id: `work-${id}` };
  }
  async record(exchange: { id: string; caller: string; tot?: string }) {
    this.records.push(exchange);
  }
  reply(workId: string) {
    this.replyReads++;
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
  constructor(socket: WebSocket) {
    socket.on("message", (data, binary) => this.items.push({ data, binary }));
  }
  json() {
    return this.items.filter((item) => !item.binary).map((item) => JSON.parse(String(item.data)));
  }
  of(type: string) {
    return this.json().filter((event) => event.type === type);
  }
  binaries() {
    return this.items.filter((item) => item.binary).length;
  }
}

async function until<T>(find: () => T | undefined | false | 0 | null, label: string, ms = 3_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = find();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

async function harness(t: test.TestContext, options: { resultStartMs?: number; snooze?: { announce: boolean }; manualClock?: boolean; startTime?: number; timeZone?: string; identity?: VoiceIdentity; setup?: (chat: FakeChat, startTime: number) => void; wrapChat?: (chat: FakeChat, socket: WebSocket) => VoiceChat } = {}) {
  const startTime = options.startTime ?? Date.now();
  let offset = 0;
  const chat = new FakeChat();
  chat.exchanges[0]!.at = startTime - 100;
  options.setup?.(chat, startTime);
  const openaiHttp = createServer();
  const openai = new WebSocketServer({ server: openaiHttp });
  const upstreams: { socket: WebSocket; inbox: Inbox }[] = [];
  openai.on("connection", (socket) => upstreams.push({ socket, inbox: new Inbox(socket) }));
  const openaiPort = await listen(openaiHttp);
  const sockets = new VoiceSockets();
  const host = createServer();
  host.on("upgrade", (req, socket, head) => sockets.upgrade(req, socket, head));
  const hostPort = await listen(host);
  const calls: LiveVoiceCall[] = [];
  t.after(() => {
    sockets.closeAll("test over");
    for (const socket of openai.clients) socket.terminate();
    openai.close();
    openaiHttp.close();
    host.close();
  });
  const ticket = sockets.ticket((client, closed) => {
    const call = new LiveVoiceCall(client, () => new WebSocket(`ws://127.0.0.1:${openaiPort}`), options.wrapChat?.(chat, client) ?? chat, {
      identity: options.identity ?? { assistant: "Tot", caller: "Pete" },
      safetyIdentifier: "a".repeat(64),
      retryMs: 5, finishMs: 400, settleMs: 30, totIdleMs: 150, gapMs: 40, yieldMs: 80, tickMs: 10,
      resultStartMs: options.resultStartMs ?? 10_000,
      announceQuietMs: 60, announceStartMs: 300,
      now: () => (options.manualClock ? startTime : Date.now()) + offset,
      timeZone: options.timeZone,
      onClose: closed,
    });
    calls.push(call);
    return call;
  });
  const client = new WebSocket(`ws://127.0.0.1:${hostPort}${VOICE_SOCKET_PATH}`, [VOICE_PROTOCOL, `ticket.${ticket}`]);
  const inbox = new Inbox(client);
  await once(client, "open");
  if (options.snooze) client.send(JSON.stringify({ type: "snooze-capable", announce: options.snooze.announce }));
  const upstream = await until(() => upstreams[0], "upstream");
  const start = await until(() => upstream.inbox.of("session.start")[0], "session.start");
  let seq = 0;
  const send = (event: Record<string, unknown>) =>
    upstream.socket.send(JSON.stringify({ event_id: `evt_${++seq}`, ...event }));
  send({ type: "session.started", session: { id: "sess_1", status: "active" } });
  await until(() => inbox.of("state").some((state) => state.phase === "listening"), "listening");
  const caller = (delta: string, start_ms: number, end_ms = start_ms + 200) =>
    send({ type: "session.input_transcript.delta", delta, start_ms, end_ms });
  const tot = (delta: string, start_ms: number, end_ms = start_ms + 200) =>
    send({ type: "session.output_transcript.delta", delta, start_ms, end_ms });
  /** `ms` of 24 kHz PCM16 audio from GPT-Live. */
  const audio = (ms: number) =>
    send({ type: "session.output_audio.delta", delta: Buffer.alloc(48 * ms, 1).toString("base64") });
  /** Sends to the newest GPT-Live connection, which may be a woken or announcing session. */
  const latest = (event: Record<string, unknown>) =>
    upstreams.at(-1)!.socket.send(JSON.stringify({ event_id: `evt_${++seq}`, ...event }));
  const advance = (ms: number) => {
    offset += ms;
  };
  return { chat, client, inbox, upstream, upstreams, start, send, latest, caller, tot, audio, calls, advance };
}

test("Live Voice asks Main for the same saved weather location even without provider delegation", async (t) => {
  const { store, coordinator, session, main } = mainVoiceFixture(t);
  rememberFact(store, {
    key: "weather.location", category: "preference", value: "Boise",
    source: { kind: "user", reference: "fixture-preference" },
  });
  const threads = new VoiceCallThreads(store, () => coordinator.session(), async () => undefined);
  const h = await harness(t, { wrapChat: (_, client) => mainVoiceChat(coordinator, threads,
    (turns) => client.send(JSON.stringify({ type: "transcript", turns })), () => true)! });
  h.caller("What’s my saved weather location?", 1_000);
  h.tot("What city are you in?", 1_300);
  const work = await until(() => main[0], "saved location request reached Main");
  assert.equal(work.request, "What’s my saved weather location?");
  store.put("work", { ...work, run_id: "recall-run", status: "running" });
  store.set(`provider-input:${work.id}`, { id: work.id, workId: work.id, phase: "accepted", kind: "user" });
  coordinator.saveSession({ ...session, activeInputId: work.id, activeRunId: "recall-run", state: "running" });
  t.mock.method(coordinator, "source", () => ({ assertCurrent() {}, verify: async () => ({}) }));
  const { profile } = await coordinator.tool(session.id, "tot_context", {
    kind: "memory", query: "weather.location",
  }) as { profile: { facts: { value: string }[] } };
  assert.equal(profile.facts[0]?.value, "Boise");
  store.put("messages", {
    id: "recall-answer", project_id: work.project_id, work_id: work.id, role: "assistant",
    text: `Your saved weather location is ${profile.facts[0]!.value}.`, created_at: new Date().toISOString(),
  });
  store.put("work", { ...work, status: "completed" });
  await until(() => h.upstream.inbox.of("session.commentary.append").some(({ content }) =>
    /saved weather location is Boise/.test(content)), "saved location read back");
  assert.equal(main.length, 1);
});

test("Live Voice uses the current host date and explicit UTC, not stale model speech", async (t) => {
  const h = await harness(t, {
    manualClock: true, startTime: Date.parse("2026-12-07T06:59:59Z"), timeZone: "America/Phoenix",
  });
  const commentary = () => h.upstream.inbox.of("session.commentary.append");
  h.caller("Hey, what's today's date?", 1_000);
  await until(() => h.inbox.of("state").at(-1)?.caption?.text?.includes("today"), "date question");
  h.tot("Today's Tuesday, September 30th, 2025.", 1_250);
  h.audio(20);
  const pong = once(h.upstream.socket, "pong");
  h.upstream.socket.ping();
  await pong;
  h.advance(300);
  await until(() => commentary().some(({ content }) => /Sunday, December 6, 2026.*America\/Phoenix/.test(content)),
    "host-local date commentary");
  assert.equal(h.inbox.binaries(), 0, "unverified date speech was suppressed");
  assert.equal(commentary()[0].delegation_id, null, "the host did not invent a provider delegation ID");
  assert.doesNotMatch(commentary()[0].content, /check|delegate|route/i, "clock answers have no lookup preface");
  assert.match(JSON.stringify(h.start.session.input), /Sunday, December 6, 2026.*America\/Phoenix/);
  h.audio(20);
  await until(() => h.inbox.binaries() === 1, "verified date audio forwarded");
  h.advance(1_000);
  h.caller("What is today's date in UTC?", 3_000);
  h.send({ type: "session.delegation.created", offset_ms: 3_420, delegation: { id: "utc-date", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append").some((event) => event.delegation_id === "utc-date"),
    "acknowledgement suppressed for the real delegation");
  h.advance(300);
  await until(() => commentary().some(({ content, delegation_id }) =>
    delegation_id === "utc-date" && /Monday, December 7, 2026.*UTC/.test(content)), "UTC date commentary");
  h.audio(20);
  await until(() => h.inbox.binaries() === 2, "UTC date audio forwarded");
  h.advance(100);
  h.caller("What is the current date?", 5_000);
  await until(() => h.inbox.of("state").at(-1)?.caption?.text?.includes("current date"), "next host-local question");
  h.advance(300);
  await until(() => commentary().some(({ content }) => /Monday, December 7, 2026.*America\/Phoenix/.test(content)),
    "host date refreshed after midnight");
  h.audio(20);
  await until(() => h.inbox.binaries() === 3, "refreshed date audio forwarded");
  h.advance(61 * 60_000);
  h.client.send(Buffer.alloc(960));
  const frames = await until(() => h.upstream.inbox.of("session.input_audio.append").length &&
    h.upstream.inbox.json(), "audio after an hour");
  const clock = frames.findIndex((event) => event.type === "session.thinking.append" && event.delegation_id === null);
  assert.match(frames[clock]?.content, /Monday, December 7, 2026 at 1:01:01 AM.*America\/Phoenix/);
  assert.equal(frames[clock + 1]?.type, "session.input_audio.append", "new clock context precedes audio");
  h.caller("What time is it in America/New_York?", 7_000);
  await until(() => h.inbox.of("state").at(-1)?.caption?.text?.includes("New_York"), "explicit IANA zone question");
  h.advance(300);
  await until(() => commentary().some(({ content }) => /3:01 AM.*America\/New_York/.test(content)), "explicit IANA zone time");
  assert.deepEqual(h.chat.submits, [], "clock reads do not wake Main or a provider tool");
});

test("one call overview is posted after a provider reconnect, repeated End and a lost receipt", async (t) => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  t.after(() => db.close());
  const binding = { id: "main", epoch: "epoch", environmentId: "host", threadId: "tot-chat:fixture" };
  const posts: { id: string; text: string }[] = [];
  const facts = new Map<string, string>();
  let receiptLost = true;
  let overviewClock = 0;
  const store = {
    db,
    set: (key: string, value: unknown) => db.prepare("INSERT OR REPLACE INTO settings VALUES (?, ?)").run(key, JSON.stringify(value)),
    delete: (key: string) => db.prepare("DELETE FROM settings WHERE key = ?").run(key),
  };
  const synthesis: unknown[] = [];
  const makeThreads = () => new VoiceCallThreads(store, () => binding, async (_binding, id, text) => {
    posts.push({ id, text });
    facts.set(id, text);
    if (receiptLost) throw new Error("Fixture lost the receipt after commit");
    return { id };
  }, async (_id, target, transcript, assertGrant) => {
    assertGrant();
    assert.deepEqual(target, binding);
    synthesis.push(JSON.parse(transcript));
    return {
      summary: "The release discussion settled the deployment scope, but not its timing.",
      decisions: ["Use staging for the release candidate."],
      takeaways: ["Production is outside the rollout scope."],
      openItems: ["Confirm the rollout window."],
    };
  });
  const threads = makeThreads();
  const h = await harness(t, {
    snooze: { announce: false },
    wrapChat: (chat) => {
      const call = threads.open(binding, () => {}, () => overviewClock, undefined, true);
      return {
        submit: chat.submit.bind(chat), reply: chat.reply.bind(chat), subscribe: chat.subscribe.bind(chat),
        observe: call.put, end: call.end,
      };
    },
  });
  h.caller("Should we use the staging target?", 100, 300);
  h.tot("Yes. Staging is our agreed target.", 450, 700);
  h.audio(20);
  await until(() => h.inbox.binaries() === 1, "first audio");
  h.upstream.socket.close();
  await until(() => phases(h).at(-1) === "snoozed", "provider disconnected");
  assert.equal(posts.length, 0, "provider reconnect does not finalize the call");
  h.client.send(JSON.stringify({ type: "wake" }));
  await until(() => h.upstreams.length === 2, "Wake started another provider connection");
  h.latest({ type: "session.started", session: { id: "resumed" } });
  await until(() => phases(h).at(-1) === "listening", "call resumed");
  h.latest({ type: "session.input_transcript.delta", delta: "Keep production unchanged. When should the rollout happen?", start_ms: 0, end_ms: 200 });
  await until(() => h.inbox.of("state").at(-1)?.caption?.text.startsWith("Keep production unchanged."), "final words");
  overviewClock = 75_000;
  h.client.send(JSON.stringify({ type: "end" }));
  h.client.send(JSON.stringify({ type: "end" }));
  await until(() => h.inbox.of("ended").length === 1, "call ended once");
  assert.equal(posts.length, 1);
  assert.deepEqual(h.chat.submits, [], "words before End are not sent as a new lookup");
  assert.deepEqual(h.inbox.of("summarizing"), [{ type: "summarizing" }]);
  assert.match(h.inbox.of("ended")[0]!.reason, /retry posting the overview/);
  assert.equal(synthesis.length, 1);
  assert.match(JSON.stringify(synthesis), /"ownerKnown":true/);
  assert.doesNotMatch(JSON.stringify(synthesis), /Pete/, "the recap does not need the owner’s name");
  assert.match(JSON.stringify(synthesis), /Staging is our agreed target.*Keep production unchanged.*When should the rollout happen/);
  assert.equal(posts[0]!.text, [
    "**Voice call overview** · 1m 15s",
    "The release discussion settled the deployment scope, but not its timing.",
    "**Decisions**\n- Use staging for the release candidate.",
    "**Takeaways**\n- Production is outside the rollout scope.",
    "**Open items**\n- Confirm the rollout window.",
  ].join("\n\n"));
  assert.doesNotMatch(posts[0]!.text, /Staging is our agreed target|Keep production unchanged/);
  receiptLost = false;
  const restored = makeThreads();
  await Promise.all([restored.flush(), restored.flush()]);
  await restored.flush();
  assert.equal(synthesis.length, 1, "delivery retry never sends the transcript again");
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.equal(facts.size, 1);
});

test("an interrupted call reports unavailable synthesis without posting or retrying its transcript", async (t) => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  t.after(() => db.close());
  const store = {
    db,
    set: (key: string, value: unknown) => db.prepare("INSERT OR REPLACE INTO settings VALUES (?, ?)").run(key, JSON.stringify(value)),
    delete: (key: string) => db.prepare("DELETE FROM settings WHERE key = ?").run(key),
  };
  const binding = { id: "main", epoch: "epoch", environmentId: "host", threadId: "tot-chat:fixture" };
  const facts: string[] = [];
  const transcripts: string[] = [];
  const model = Promise.withResolvers<never>();
  let canPost = false;
  const makeThreads = () => new VoiceCallThreads(store, () => binding, async (_binding, _id, text) => {
    if (!canPost) return null;
    facts.push(text);
    return true;
  }, async (_id, _binding, transcript) => {
    transcripts.push(transcript);
    return model.promise;
  });
  const threads = makeThreads();
  const visible: unknown[] = [];
  let now = 0;
  const call = threads.open(binding, (turns) => visible.push(turns), () => now);
  call.put({ id: "private", caller: "My password is secret-call-fixture.", tot: "I heard secret-call-fixture." });
  call.put({ id: "safe", caller: "Could we move the rehearsal to Friday?" });
  now = 31_000;
  const ended = call.end(true);
  assert.equal(call.end(false), ended);
  assert.match(JSON.stringify(visible), /secret-call-fixture/);
  assert.equal(transcripts.length, 1);
  assert.match(transcripts[0]!, /move the rehearsal to Friday/);
  assert.doesNotMatch(transcripts[0]!, /secret-call-fixture/);
  assert.doesNotMatch(JSON.stringify(db.prepare("SELECT value FROM settings").all()), /rehearsal|secret-call-fixture/);
  model.reject(new Error("Provider unavailable. Private diagnostics must not appear in Main."));
  assert.equal(await ended, "failed");
  assert.deepEqual(facts, []);
  canPost = true;
  const restored = makeThreads();
  await restored.flush();
  await restored.flush();
  assert.equal(transcripts.length, 1);
  assert.deepEqual(facts, [
    "**Voice call overview** · Call interrupted · 31s\n\nThe overview could not be generated.",
  ]);
});

function mainVoiceFixture(t: test.TestContext) {
  const { store, coordinator } = coordinatorFixture(t, T3ChatCoordinator);
  const session: ChatProviderSession = {
    id: "fixture", backend: "tot-t3", epoch: "epoch", environmentId: "host", threadId: "tot-chat:fixture",
    projectId: "scratch", state: "idle", activeInputId: null, activeRunId: null,
    createdAt: "2026-12-06", updatedAt: "2026-12-06",
    selection: { providerId: "fixture", providerTitle: "Fixture", modelId: "fixture", modelTitle: "Fixture" },
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", session.id);
  store.set(`chat-session:${session.id}`, session);
  store.set("chat-t3-runtime", { environmentId: "host" });
  coordinator.synchronized = true;
  const main: WorkRow[] = [];
  t.mock.method(coordinator, "dispatch", async (work: WorkRow) => { main.push(work); });
  return { store, coordinator, session, main };
}

test("GPT-Live seeds scoped facts before speaking and checks changing open tasks through the authorized host", async (t) => {
  const { store, coordinator, session, main } = mainVoiceFixture(t);
  const project = { id: "calendar", title: "Calendar", workspaceRoot: "/fixtures/calendar" };
  const outside = { id: "outside", title: "Outside", workspaceRoot: "/fixtures/outside" };
  const feed = coordinator.projectWorkFeed = new ProjectWorkFeed();
  const source = {};
  const task = (title: string, projectId: string) => ({
    ...nativeThread(title, { title, projectId, status: "running" }),
    activeRunId: title, activityRunStatus: "running",
  }) satisfies ProjectWorkSnapshot["threads"][number];
  function update(title: string) {
    feed.update(source, "host", { kind: "snapshot", snapshot: {
      projects: [project, outside], threads: [task(title, project.id), task("Unregistered work", outside.id)],
    } });
  }
  update("Fix the date picker");
  store.set("connection", { environmentId: "host", owner: "tot" });
  store.set("discovery", { environmentId: "host", projects: [project] });
  store.set("preferences", { customInstructions: "Ask before deploying." });
  const threads = new VoiceCallThreads(store, () => coordinator.session(), async () => undefined);
  const h = await harness(t, {
    identity: { assistant: "Atlas", caller: "Pete" },
    wrapChat: (_, client) => mainVoiceChat(coordinator, threads,
      (turns) => client.send(JSON.stringify({ type: "transcript", turns })), () => true, undefined,
      { projectId: project.id })!,
  });
  const initial = h.start.session.input[0].content[0].text;
  assert.match(initial, /Assistant name: "Atlas"\. Assistant role: the user's head developer and project lead/);
  assert.match(initial, /caller's saved name is "Pete"/);
  assert.match(initial, /"Calendar".*"\/fixtures\/calendar"/);
  assert.match(initial, /Ask before deploying/);
  assert.match(initial, /Fix the date picker/);
  assert.doesNotMatch(initial, /Unregistered work|\/fixtures\/outside/);

  const commentary = () => h.upstream.inbox.of("session.commentary.append");
  h.caller("What's the repository path?", 100);
  const path = await until(() => commentary()[0], "direct repository answer");
  assert.equal(path.content, "The registered repository path is /fixtures/calendar.");
  h.audio(20);
  await until(() => h.inbox.binaries() === 1, "first reply audio");
  update("Check calendar invites");

  t.mock.method(coordinator.rpc, "shellSnapshot", async () => { throw new Error("Fixture connection down"); });
  const read = t.mock.method(coordinator, "readProjectWork", coordinator.readProjectWork.bind(coordinator));
  async function askTasks(offset: number, replyIndex: number, answer: string) {
    h.caller("What are our open tasks?", offset);
    const ack = await until(() => commentary()[replyIndex], "lookup acknowledgement");
    assert.match(ack.content, /say only "Let me check\."/);
    h.tot("Let me check.", offset + 300);
    h.audio(20);
    await until(() => commentary()[replyIndex + 1], "current task answer");
    assert.equal(commentary()[replyIndex + 1].content, answer);
    h.audio(20);
    await until(() => h.inbox.binaries() === replyIndex + 2, "task answer audio");
  }
  await askTasks(1_000, 1, "I found 1 open task in Calendar. Check calendar invites.");
  feed.disconnect(source);
  await askTasks(2_000, 3, "I can’t verify the current open tasks right now.");
  update("Restricted after the project was removed");
  store.set("discovery", { environmentId: "host", projects: [] });
  await askTasks(3_000, 5, "I can’t verify the current open tasks right now.");
  assert.equal(read.mock.callCount(), 2);
  assert.equal(main.length, 0, "neither scoped facts nor the host task read start a Main model turn");
  assert.equal(coordinator.session()?.id, session.id);
});

test("GPT-Live supplies explicit unknown caller and project context without guessing", async (t) => {
  const h = await harness(t, { identity: { assistant: "Atlas", caller: null } });
  assert.match(h.start.session.input[0].content[0].text, /No name is saved.*Do not guess their identity/);
  assert.match(h.start.session.input[0].content[0].text, /Active project and repository path are unknown/);
  h.caller("Which project am I in?", 100);
  const answer = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "unknown project answer");
  assert.match(answer.content, /don’t have a verified active project/);
  assert.deepEqual(h.chat.submits, []);
});

test("Live Voice hands work to Main, speaks progress and results, and posts requested content once", async (t) => {
  const { store, coordinator, session, main } = mainVoiceFixture(t);
  const facts = new Map<string, string>();
  const displayAttempts: string[] = [];
  t.mock.method(coordinator, "recordFact", async ({ messageId, text }, guard, targetThreadId) => {
    guard?.();
    assert.equal(targetThreadId, session.threadId);
    facts.set(messageId, text);
    if (messageId.startsWith("voice-display:")) {
      displayAttempts.push(messageId);
      if (displayAttempts.length === 1) throw new Error("Fixture lost the saved display receipt");
    }
    return { messageId };
  });
  const threads = new VoiceCallThreads(store, () => coordinator.session(),
    (binding, id, text) => coordinator.recordFact({ messageId: id, text, attempt: 1 }, undefined, binding.threadId),
    async () => ({
      summary: "The caller asked about composer cards and a Phoenix forecast.",
      decisions: [],
      takeaways: ["The iOS audit confirmed the composer supports blur."],
      openItems: [],
    }));
  const h = await harness(t, { wrapChat: (_, client) => mainVoiceChat(coordinator, threads,
    (turns) => client.send(JSON.stringify({ type: "transcript", turns })), () => true)! });

  const callRequest = (text: string, id: string, start: number) => {
    h.caller(text, start);
    h.send({ type: "session.delegation.created", offset_ms: start + 420, delegation: { id, target: "client" } });
  };
  callRequest("In the iOS project, can the composer cards use the platform blur? Just check its current code.", "main", 1_000);
  const work = await until(() => main[0], "Main work admitted");
  const report = (work: WorkRow, id: string, text: string, status: WorkRow["status"]) => {
    store.put("work", { ...work, status });
    store.put("messages", { id, work_id: work.id, project_id: "__workspace__", role: "assistant", text,
      created_at: new Date().toISOString() });
  };
  report(work, "main-progress", "The iOS project accepted the read-only audit.", "running");
  const commentary = () => h.upstream.inbox.of("session.commentary.append");
  await until(() => commentary().some((event) => /accepted the read-only audit/.test(event.content)), "spoken progress");
  h.audio(20);
  await until(() => h.inbox.binaries() === 1, "progress audio forwarded");
  report(work, "main-final", "The composer card supports the platform blur without changing its layout.", "completed");
  await until(() => commentary().some((event) => /supports the platform blur/.test(event.content)), "spoken Main result");
  h.audio(20);
  await until(() => h.inbox.binaries() === 2, "result audio forwarded");
  assert.equal(facts.size, 0, "no automatic posting of the call or its transcript");

  callRequest("Check the weather in Phoenix.", "weather", 3_000);
  const weather = await until(() => main[1], "weather admitted to the same Main intake");
  const ack = await until(() => commentary().find((event) => /"Let me check\."/.test(event.content)), "weather acknowledgement");
  assert.equal(ack.delegation_id, "weather");
  h.audio(20);
  await until(() => h.inbox.binaries() === 3, "acknowledgement audio forwarded");
  report(weather, "weather-card", weatherReply, "completed");
  await until(() => commentary().some((event) => /55°F.*Phoenix/.test(event.content)), "spoken weather card");
  h.audio(20);
  await until(() => h.inbox.binaries() === 4, "weather audio forwarded");
  assert.equal(weather.thread_id, session.threadId);
  callRequest("Can you put that weather in Main chat?", "show-weather", 5_000);
  await until(() => commentary().some((event) => /results are in Main chat/.test(event.content)), "already displayed");
  assert.equal(facts.size, 0, "a result already in Main is not reposted");
  h.audio(20);
  await until(() => h.inbox.binaries() === 5, "display status audio forwarded");

  h.caller("Which approach would keep the chat tidy?", 7_000);
  h.tot("Keep the full details in a separate note.", 7_350);
  await until(() => h.inbox.of("transcript").at(-1)?.turns.at(-1)?.tot === "Keep the full details in a separate note.",
    "call-only exchange saved");
  callRequest("Can you put that answer in Main chat?", "display", 9_000);
  h.send({ type: "session.delegation.created", offset_ms: 9_450, delegation: { id: "display", target: "client" } });
  await until(() => commentary().some((event) => /I put that in Main chat/.test(event.content)), "confirmed display");
  assert.deepEqual([...facts.values()], ["Keep the full details in a separate note."]);
  assert.equal(displayAttempts.length, 2);
  assert.equal(displayAttempts[0], displayAttempts[1]);
  assert.equal(main.length, 2, "a passive share never starts or repeats Main work");
  assert.deepEqual(store.all("messages", "role='user'").map(({ text }) => text).sort(),
    [weather.request, work.request].sort(), "only delegated requests enter Main, not the call transcript");

  h.client.send(JSON.stringify({ type: "end" }));
  await until(() => h.inbox.of("ended").length === 1, "call ended");
  assert.deepEqual(h.inbox.of("ended"), [{ type: "ended", reason: null }]);
  assert.equal(h.inbox.of("summarizing").length, 1);
  const summary = [...facts.entries()].find(([id]) => id.startsWith("voice-call-overview:"))?.[1];
  assert.match(summary ?? "", /Voice call overview\*\* · \d+s.*Phoenix forecast.*Takeaways.*confirmed the composer supports blur/s);
  assert.doesNotMatch(summary ?? "", /Check the weather in Phoenix|```tot-result/);
  assert.equal(main.length, 2, "posting never wakes Main");
  assert.equal(h.upstreams.length, 1, "display retry and end summary don't reconnect the provider");
});

test("voice captions show both speakers before settlement and preserve a separate repeated reply", async (t) => {
  const h = await harness(t, { manualClock: true });
  const words = "Wait, my thought about the location request is not finished yet. ".repeat(10).trim();
  h.caller(words, 200, 850);
  h.tot("You’re Pete.", 790, 940);
  const state = () => h.inbox.of("state").at(-1);
  await until(() => state()?.captions?.length === 2, "simultaneous live captions without advancing the clock");
  assert.deepEqual(state().captions, [{ speaker: "you", text: words }, { speaker: "tot", text: "You’re Pete." }]);
  assert.equal(h.chat.records.length, 0, "live captions don't wait for final transcript settlement");
  h.tot("You’re Pete.", 790, 940);
  h.advance(200);
  await until(() => h.chat.records.length === 1, "first settled reply");
  assert.equal(h.chat.records[0]!.tot, "You’re Pete.");
  assert.deepEqual(state().captions, [], "settled words don't remain in the live caption rows");

  h.caller("What did you say my name was?", 2_000, 2_500);
  h.tot("You’re Pete.", 2_700, 3_000);
  await until(() => state()?.captions?.some((caption) => caption.text === "You’re Pete."), "a distinct repeated reply is visible");
  h.advance(200);
  await until(() => h.chat.records.length === 2, "second settled reply");
  assert.deepEqual(h.chat.records.map((record) => record.tot), ["You’re Pete.", "You’re Pete."]);
});

test("a GPT-Live call starts with marin and its own instructions, and relays audio both ways", async (t) => {
  const h = await harness(t);
  assert.equal(h.start.session.model, "gpt-live-1.1");
  assert.deepEqual(h.start.session.audio.output, { voice: "marin" });
  assert.equal(h.start.session.store, false);
  assert.match(h.start.session.instructions, /The build passed/);
  assert.deepEqual(h.inbox.of("turns"), [{ type: "turns", owner: "live" }]);
  h.client.send(Buffer.alloc(960, 2));
  const append = await until(() => h.upstream.inbox.of("session.input_audio.append")[0], "audio append");
  assert.equal(Buffer.from(append.audio, "base64").length, 960);
  h.audio(100);
  await until(() => h.inbox.binaries() === 1, "played audio");
  assert.equal(h.upstream.inbox.of("response.create").length, 0, "no Realtime events");
});

test("GPT-Live listens through pauses and shows speaking only for audible reply audio", async (t) => {
  const h = await harness(t, { manualClock: true });
  h.caller("Can you hear me?", 0, 200);
  await until(() => phases(h).at(-1) === "hearing", "caller heard");
  h.advance(700);
  await until(() => phases(h).at(-1) !== "hearing", "after caller pause");
  assert.equal(phases(h).at(-1), "listening", "a caller pause does not promise a reply");

  h.tot("Yes.", 900, 950);
  await until(() => h.inbox.of("state").at(-1)?.caption?.text === "Yes.", "reply transcript");
  h.send({ type: "session.output_audio.delta", delta: Buffer.alloc(960).toString("base64") });
  assert.equal(phases(h).at(-1), "listening", "text and zero PCM are not audible speech");
  h.audio(20);
  await until(() => phases(h).at(-1) === "speaking", "audible reply");
  assert.equal(h.inbox.binaries(), 1);
  h.advance(100);
  await until(() => phases(h).at(-1) === "listening", "ready for another turn");

  h.caller("Are you still there?", 1_100, 1_300);
  await until(() => phases(h).at(-1) === "hearing", "new caller words");
  h.advance(700);
  await until(() => phases(h).at(-1) === "listening", "still listening after a second pause");
  h.advance(10_000);
  await until(() => phases(h).at(-1) === "listening", "provider never spoke, no permanent waiting state");
});

test("a verified host readback does not wait for the chat save to complete", async (t) => {
  const h = await harness(t);
  const saved = Promise.withResolvers<void>();
  let saving = false;
  h.chat.runningWork = async () => "One project thread is running in Tot.";
  const record = h.chat.record.bind(h.chat);
  h.chat.record = async (exchange) => {
    saving = true;
    await saved.promise;
    await record(exchange);
  };
  t.after(() => saved.resolve());
  h.caller("What are we working on right now?", 100, 400);
  await until(() => saving, "chat save started");
  const reply = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "readback before chat save", 300);
  assert.match(reply.content, /One project thread is running/);
  assert.equal(h.chat.records.length, 0, "fixture still has the write blocked");
  h.audio(20);
  await until(() => h.inbox.binaries() === 1, "first audio forwarded while save is blocked");
  saved.resolve();
  await until(() => h.chat.records.length === 1, "chat saved");
  assert.deepEqual(h.chat.submits, []);
});

test("a stale call gets one warm opening without old chat, and a quick reconnect doesn't greet again", async (t) => {
  const stale = await harness(t, { setup: (chat, now) => {
    chat.exchanges[0]!.at = now - 45 * 60_000;
  } });
  assert.match(stale.start.session.input[1].content[0].text, /Hey Pete, what are we working on\?/);
  assert.doesNotMatch(stale.start.session.instructions, /The build passed/);
  const resumed = await harness(t, { setup: (chat, now) => {
    chat.exchanges = [];
    chat.lastLiveStart = () => now - 1_000;
  } });
  assert.equal(resumed.start.session.input.length, 1);
  assert.match(resumed.start.session.input[0].content[0].text, /Tot host clock/);
  assert.doesNotMatch(resumed.start.session.instructions, /Recent exchanges/);
  assert.equal(stale.chat.submits.length + resumed.chat.submits.length, 0);
});

test("a recent call has grounded context and no forced greeting", async (t) => {
  const recent = await harness(t);
  assert.equal(recent.start.session.input.length, 1);
  assert.match(recent.start.session.input[0].content[0].text, /Tot host clock/);
  assert.match(recent.start.session.instructions, /The build passed/);
  assert.match(recent.start.session.instructions, /Never assume it's still active/);
});

test("an inventory question is answered by the host even without a model delegation", async (t) => {
  const h = await harness(t, { setup: (chat) => {
    chat.projectRequest = async () => ({ answer: "The registered projects are Field Notes and Calendar." });
  } });
  h.caller("What projects do I have?", 10);
  h.tot("You have the imaginary Blue Sky project.", 300);
  h.audio(20);
  const item = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "project inventory");
  assert.match(item.content, /Field Notes and Calendar/);
  assert.equal(item.delegation_id, null);
  assert.equal(h.inbox.binaries(), 0);
  assert.equal(h.chat.submits.length, 0);
});

test("GPT-Live answers the caller's name and small talk natively without waking Main Tot", async (t) => {
  const h = await harness(t);
  h.caller("What's", 0);
  h.caller(" my name?", 200);
  h.tot("You're", 700);
  h.tot(" Pete.", 900);
  h.audio(120);
  h.caller("Thanks", 2_000);
  h.tot("Anytime.", 2_400);
  await until(() => h.chat.records.length === 1, "saved exchange");
  assert.deepEqual(h.chat.records.map(({ caller, tot }) => ({ caller, tot })),
    [{ caller: "What's my name?", tot: "You're Pete." }]);
  await until(() => h.chat.records.length >= 2, "second saved exchange");
  assert.equal(h.chat.records.length, 2, "Tot's answer is saved once its speech goes quiet");
  assert.deepEqual(h.chat.submits, [], "Main Tot never ran");
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 0, "no second reply is inserted");
});

test("one spoken thought with a pause, an acknowledgement, a late fragment and replays dispatches once", async (t) => {
  const h = await harness(t);
  h.caller("Can you check", 0);
  await wait(120);
  h.tot("mm.", 2_600);
  h.caller(" if I need a jacket", 3_600);
  h.send({ type: "session.delegation.created", offset_ms: 4_000, delegation: { id: "del_1", type: "delegation", target: "client" } });
  // The slow fragment from before the pause arrives after the delegation; a replay follows.
  h.caller(" the weather in Phoenix", 400);
  h.send({ type: "session.delegation.created", offset_ms: 4_000, delegation: { id: "del_1", type: "delegation", target: "client" } });
  const suppress = await until(() => h.upstream.inbox.of("session.thinking.append")[0], "acknowledgement cancel");
  assert.equal(suppress.delegation_id, "del_1");
  assert.ok(suppress.event_id);
  assert.match(suppress.content, /Wait for the verified answer/);
  const [[text, id]] = await until(() => h.chat.submits.length && h.chat.submits, "dispatch");
  assert.equal(text, "Can you check the weather in Phoenix if I need a jacket");
  await wait(80);
  assert.equal(h.chat.submits.length, 1, "exactly one Main Tot dispatch");
  assert.equal(h.upstream.inbox.of("session.thinking.append").length, 1);
  assert.deepEqual(h.chat.records, [], "the dispatched bubble isn't saved twice");
  const ack = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "weather acknowledgement");
  assert.match(ack.content, /"Let me check\."/);
  h.audio(20);
  await until(() => h.inbox.binaries() === 1, "acknowledgement audio");

  h.chat.set(id!, { status: "running", messages: [{ text: "Let me check.", done: true }] });
  h.chat.set(id!, { status: "completed", messages: [{ text: "Let me check.", done: true }, { text: weatherReply, done: true }] });
  const result = await until(() => h.upstream.inbox.of("session.commentary.append")[1], "result");
  assert.equal(result.delegation_id, "del_1");
  assert.match(result.content, /It’s 55°F and mostly cloudy in Phoenix\. There’s an alert: Wind Advisory until 5 PM\./);
  assert.equal(result.content.includes("Let me check"), false, "no filler");
  h.chat.set(id!, { status: "completed", messages: [{ text: "Let me check.", done: true }, { text: weatherReply, done: true }] });
  await wait(80);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 2, "acknowledgement and one result");
});

test("a second delegation of the same words reuses the dispatch; a genuine follow-up is a new one", async (t) => {
  const h = await harness(t);
  h.caller("What's the build status?", 0);
  h.send({ type: "session.delegation.created", offset_ms: 400, delegation: { id: "del_1", target: "client" } });
  await until(() => h.chat.submits.length === 1, "first dispatch");
  h.send({ type: "session.delegation.created", offset_ms: 450, delegation: { id: "del_2", target: "client" } });
  await wait(100);
  assert.equal(h.chat.submits.length, 1);
  const [, id] = h.chat.submits[0]!;
  h.chat.set(id, { status: "completed", messages: [{ text: "The build passed.", done: true }] });
  await wait(100);
  assert.deepEqual(h.upstream.inbox.of("session.commentary.append"), [], "wait instead of using the older delegation ID");
  h.advance(3_000);
  const [result] = await until(() => h.upstream.inbox.of("session.commentary.append").length && h.upstream.inbox.of("session.commentary.append"), "result");
  assert.equal(result.delegation_id, "del_2", "the result goes to the delegation GPT-Live is waiting on");
  h.tot("The build passed.", 2_000);
  h.caller("And did the deploy start?", 3_000);
  h.send({ type: "session.delegation.created", offset_ms: 3_400, delegation: { id: "del_3", target: "client" } });
  await until(() => h.chat.submits.length === 2, "follow-up dispatch");
  assert.equal(h.chat.submits[1]![0], "And did the deploy start?");
  assert.notEqual(h.chat.submits[1]![1], id);
});

test("Main Tot intake stays quiet until the project bot accepts the request", async (t) => {
  const h = await harness(t);
  const id = await pendingRequest(h, "Ask Field Notes to fix the login bug.");
  await wait(180);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 0, "Main Tot intake isn't a spoken handoff");
  h.chat.set(id, { status: "running", messages: [], handoffs: [{ id: "receipt", bot: "Field Notes", result: null }] });
  const accepted = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "accepted project receipt");
  assert.match(accepted.content, /accepted.*Field Notes.*doesn't mean a worker started or finished/);
});

test("a slow direct send speaks one neutral acknowledgement before its actual blocker", async (t) => {
  const gate = Promise.withResolvers<{ answer: string }>();
  const h = await harness(t, { manualClock: true, setup: (chat) => { chat.projectRequest = () => gate.promise; } });
  h.caller("Ask Calendar to fix the date picker.", 0);
  await until(() => phases(h).at(-1) === "hearing", "caller caption reaches the client");
  h.send({ type: "session.delegation.created", offset_ms: 900, delegation: { id: "del_project", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append")[0], "delegation received");
  h.advance(100);
  await until(() => phases(h).at(-1) === "thinking", "host is routing");
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 0);
  h.advance(1_200);
  const ack = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "acknowledgement before project delivery");
  assert.match(ack.content, /"Let me take a look\."/);
  h.tot("Let me take a look.", 1_400);
  h.audio(40);
  await until(() => h.inbox.binaries() === 1, "acknowledgement PCM reaches the client");
  h.advance(100);
  gate.resolve({ answer: "The project bot’s queue is held." });
  const blocked = await until(() => h.upstream.inbox.of("session.commentary.append")[1], "actual blocker");
  assert.match(blocked.content, /The project bot’s queue is held/);
  h.tot("The project bot’s queue is held.", 1_650);
  h.audio(40);
  await until(() => h.inbox.binaries() === 2, "blocker PCM reaches the client");
  assert.equal(h.chat.submits.length, 0);
});

test("slow lookup sends captions, acknowledgement, meaningful progress and result audio in order", async (t) => {
  const h = await harness(t, { manualClock: true });
  const commentary = () => h.upstream.inbox.of("session.commentary.append");
  h.caller("Look up the preview status.", 0, 200);
  await until(() => h.inbox.of("state").at(-1)?.caption?.text === "Look up the preview status.", "partial caption");
  assert.equal(h.chat.submits.length, 0, "caption alone cannot dispatch");
  h.send({ type: "session.delegation.created", offset_ms: 300, delegation: { id: "slow-lookup", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append")[0], "provider delegation");
  h.advance(100);
  const [[, id]] = await until(() => h.chat.submits.length && h.chat.submits, "lookup dispatched");
  h.advance(1_199);
  await wait(30);
  assert.equal(commentary().length, 0, "a quick result has time to bypass an acknowledgement");
  h.advance(1);
  const ack = await until(() => commentary()[0], "acknowledgement at fixture clock +1300ms");
  assert.match(ack.content, /"Let me take a look\."/);
  h.audio(40);
  await until(() => h.inbox.binaries() === 1, "acknowledgement audio");
  h.advance(100);
  h.chat.set(id, { status: "running", messages: [{ text: "The build passed. I’m checking the deploy now.", done: true }] });
  const progress = await until(() => commentary()[1], "meaningful progress");
  assert.match(progress.content, /The build passed/);
  h.audio(40);
  await until(() => h.inbox.binaries() === 2, "progress audio");
  h.advance(100);
  h.chat.set(id, { status: "completed", messages: [{ text: "The preview is live.", done: true }] });
  const result = await until(() => commentary()[2], "final result");
  assert.equal(result.content, "The preview is live.");
  h.audio(40);
  await until(() => h.inbox.binaries() === 3, "result audio");
  assert.equal(h.chat.submits.length, 1);
});

test("background overview keeps the receipt channel open beyond the old two-second cutoff", async (t) => {
  const overview = Promise.withResolvers<"posted" | "failed">();
  const h = await harness(t, { wrapChat: (chat) => Object.assign(chat, { end: () => overview.promise }) });
  h.client.send(JSON.stringify({ type: "end", backgroundOverview: true }));
  await until(() => h.inbox.of("summarizing")[0], "background summary starts");
  await until(() => h.upstream.inbox.of("session.close")[0], "provider billing session closes");
  await wait(2_050);
  assert.equal(h.inbox.of("ended").length, 0, "a slow overview is not a failed call");
  assert.equal(h.client.readyState, WebSocket.OPEN);
  overview.resolve("failed");
  const ended = await until(() => h.inbox.of("ended")[0], "actual overview error reaches the client");
  assert.match(ended.reason, /couldn’t generate an overview/);

  const queued = await harness(t, { wrapChat: (chat) => Object.assign(chat, { end: async () => "queued" as const }) });
  queued.client.send(JSON.stringify({ type: "end", backgroundOverview: true }));
  assert.deepEqual(await until(() => queued.inbox.of("ended")[0], "durable overview delivery pending"),
    { type: "ended", reason: null, overviewPending: true });
});

async function verifyLiveProjectReadback(t: test.TestContext, desktop: boolean) {
  const h = await harness(t, { manualClock: true, snooze: { announce: true } });
  if (desktop) h.client.send(JSON.stringify({ type: "desktop-barge" }));
  h.caller("Ask Field Notes to fix the login bug.", 0);
  h.send({ type: "session.delegation.created", offset_ms: 900, delegation: { id: "del_1", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append").length === 1, "delegation heard");
  h.advance(100);
  const [[, id]] = await until(() => h.chat.submits.length && h.chat.submits, "dispatch");
  const handoff = { id: "persona-msg", bot: "Field Notes", result: null as string | null };
  h.chat.set(id!, { status: "completed", messages: [{ text: "I sent that to Field Notes.", done: true }], handoffs: [handoff] });
  await until(() => h.upstream.inbox.of("session.commentary.append").length === 1, "handoff confirmation");
  h.tot("I sent that to Field Notes.", 1_200);
  h.audio(120);
  await until(() => h.inbox.binaries() === 1, "acknowledgment played");
  // Ordinary talk continues; the caller is mid-sentence when the bot's result lands.
  h.caller("By the way, how's", 3_000);
  await until(() => h.inbox.of("state").some((state) => state.caption?.text === "By the way, how's"), "caller heard");
  h.chat.set(id!, { status: "completed", messages: [{ text: "I sent that to Field Notes.", done: true }],
    handoffs: [{ ...handoff, result: "Fixed the login bug and opened PR 12." }] });
  await wait(20);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 1, "nothing is inserted while the caller talks");
  h.advance(100);
  await wait(30);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 1, "the next short pause isn't a turn boundary");
  h.advance(100);
  const results = await until(() => h.upstream.inbox.of("session.commentary.append").length === 2 &&
    h.upstream.inbox.of("session.commentary.append"), "project result");
  assert.equal(results[1].delegation_id, "del_1");
  assert.match(results[1].content, /Field Notes reports:/);
  assert.match(results[1].content, /Fixed the login bug and opened PR 12\./);
  h.tot("Field Notes fixed the login bug.", 3_900);
  h.audio(120);
  await until(() => h.inbox.binaries() === 2, "project answer audio forwarded");
  h.chat.set(id!, { status: "completed", messages: [{ text: "I sent that to Field Notes.", done: true }],
    handoffs: [{ ...handoff, result: "Fixed the login bug and opened PR 12." }] });
  await wait(100);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 2, "once");
  assert.deepEqual(h.chat.submits.length, 1, "Main Tot isn't woken for the bot's result");
}

test("iPhone GPT-Live speaks the project result once at a gap while ordinary conversation continues",
  (t) => verifyLiveProjectReadback(t, false));
test("Rune GPT-Live speaks the project result once at a gap while ordinary conversation continues",
  (t) => verifyLiveProjectReadback(t, true));

test("a final reply keeps wording from an update that never played", async (t) => {
  const h = await harness(t);
  const id = await pendingRequest(h, "Verify the Calendar build.");
  const verified = "Calendar is on build 7426.";
  h.chat.set(id, { status: "running", messages: [{ text: verified, done: true }] });
  await until(() => h.upstream.inbox.of("session.commentary.append")[0], "unplayed progress");
  const caveat = "The build was not deployed.";
  const reply: VoiceReply = { status: "completed", messages: [{ text: `${verified} ${caveat}`, done: true }] };
  h.chat.set(id, reply);
  const final = await until(() => h.upstream.inbox.of("session.commentary.append")[1], "complete result");
  assert.equal(final.content, `${verified} ${caveat}`);
  h.tot(final.content, 3_000);
  h.audio(120);
  await until(() => h.inbox.binaries() === 1, "the completed reply's PCM reaches the client");
  h.chat.set(id, reply);
  await wait(180);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 2);
  assert.equal(h.chat.submits.length, 1);
});

test("a final reply does not replay the update that just finished playing", async (t) => {
  const h = await harness(t);
  const id = await pendingRequest(h, "Verify the Calendar build.");
  const text = "Calendar is on build 7426.";
  h.chat.set(id, { status: "running", messages: [{ text, done: true }] });
  await until(() => h.upstream.inbox.of("session.commentary.append")[0], "progress readback");
  h.tot(text, 3_000);
  h.audio(120);
  await until(() => h.inbox.binaries() === 1, "progress audio");
  h.chat.set(id, { status: "completed", messages: [{ text, done: true }] });
  await wait(220);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 1);
  assert.equal(h.chat.submits.length, 1);
});

test("approvals stay in the chat without an unsupported spoken progress claim", async (t) => {
  const h = await harness(t);
  h.caller("Deploy to production.", 0);
  h.send({ type: "session.delegation.created", offset_ms: 900, delegation: { id: "del_1", target: "client" } });
  const [[, id]] = await until(() => h.chat.submits.length && h.chat.submits, "dispatch");
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 0);
  h.chat.set(id!, { status: "waiting", messages: [],
    pending: [{ kind: "permission", prompt: "Allow: run deploy.sh --prod [Approve] [Deny]", voice: false }] });
  const asks = await until(() => h.upstream.inbox.of("session.commentary.append").length === 1 &&
    h.upstream.inbox.of("session.commentary.append"), "approval notice");
  assert.match(asks[0].content, /approval in the chat/);
  assert.equal(asks[0].content.includes("deploy.sh"), false, "the request's controls are never read");
  assert.equal(h.inbox.of("state").at(-1)!.phase, "needs-input");
});

for (const client of ["iPhone", "Rune desktop"]) {
  test(`${client} can interrupt ongoing GPT-Live audio and still send the new speech`, async (t) => {
    const h = await harness(t, { manualClock: true });
    const instructions = () => h.upstream.inbox.of("session.instructions.append");
    if (client === "Rune desktop") h.client.send(JSON.stringify({ type: "desktop-barge" }));
    h.advance(300);
    h.tot("The deploy finished and every check passed on the first try.", 300, 680);
    h.audio(800);
    await until(() => h.inbox.binaries() === 1, "queued speech");
    h.advance(450);
    h.audio(400);
    await until(() => h.inbox.binaries() === 2, "Tot is still speaking as the caller starts");
    if (client === "Rune desktop") h.client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
    const firstWords = Buffer.alloc(960, 3);
    h.client.send(firstWords);
    await until(() => h.upstream.inbox.of("session.input_audio.append").some(({ audio }) =>
      audio === firstWords.toString("base64")), "the caller's first audio reaches GPT-Live");
    h.caller("Could", 390, 530);
    await until(() => h.inbox.of("state").at(-1)?.caption?.text === "Could", "partial caller caption");
    assert.equal(h.inbox.of("flush").length, 0, "one incomplete word is not enough to stop playback");
    h.caller(" we switch topics?", 530, 710);
    h.audio(30);
    await until(() => h.inbox.of("state").at(-1)?.caption?.text === "Could we switch topics?", "new request caption");
    assert.equal(h.inbox.of("flush").length, 1, "confirmed caller speech clears the playing reply");
    const stop = await until(() => instructions()[0], "stop instruction");
    assert.equal(stop.delegation_id, null);

    const continuedSpeech = Buffer.alloc(960, 4);
    h.client.send(continuedSpeech);
    await until(() => h.upstream.inbox.of("session.input_audio.append").some(({ audio }) =>
      audio === continuedSpeech.toString("base64")), "microphone stays open after the flush");
    h.caller(" About tomorrow.", 720, 750);
    h.advance(220);
    h.tot("Sure, let's talk about tomorrow.", 950, 970);
    h.audio(50);
    await until(() => h.inbox.binaries() >= 3, "next reply plays");
    const played = h.inbox.items.filter(({ binary }) => binary).map(({ data }) => Buffer.byteLength(data as Buffer));
    assert.deepEqual(played, [48 * 800, 48 * 400, 48 * 50], "the interrupted reply's in-flight tail never plays");
    assert.equal(h.inbox.of("flush").length, 1);
    assert.equal(instructions().length, 1, "one interruption requests one stop");
    assert.equal(h.upstream.inbox.of("response.create").length, 0, "GPT-Live owns the next reply");
    assert.deepEqual(h.chat.submits, [], "ordinary conversation doesn't start a Main reply");
  });
}

test("an acoustic cue, short and long echoes, and a backchannel leave GPT-Live playback intact", async (t) => {
  const h = await harness(t, { manualClock: true });
  h.advance(100);
  h.tot("Here is the long status update for today.", 100);
  h.audio(2_000);
  await until(() => h.inbox.binaries() === 1, "playback");
  h.advance(900);
  h.client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
  h.caller("the long status update", 320, 490);
  h.caller("status update", 500);
  h.caller("[cough]", 740, 780);
  h.caller("mhm", 800, 920);
  await until(() => h.inbox.of("state").at(-1)?.caption?.text === "mhm", "the caller's backchannel");
  assert.equal(h.inbox.of("flush").length, 0);
  assert.equal(h.upstream.inbox.of("session.instructions.append").length, 0);
  h.audio(20);
  await until(() => h.inbox.binaries() === 2, "Tot keeps speaking");
});

test("late caller captions and a packet gap do not flush a reply already playing", async (t) => {
  const h = await harness(t, { manualClock: true });
  h.advance(1_300);
  h.tot("One way to approach it is", 1_300, 1_800);
  h.audio(1_000);
  await until(() => h.inbox.binaries() === 1, "first reply audio");
  h.caller("How would you do it?", 600, 1_000);
  await until(() => h.inbox.of("state").at(-1)?.caption?.speaker === "you", "late caller caption");
  h.advance(150);
  // A zero PCM frame drives the same event loop that processes gapped speech.
  h.send({ type: "session.output_audio.delta", delta: Buffer.alloc(960).toString("base64") });
  h.tot(" to start with the smallest piece.", 1_950, 2_300);
  h.audio(400);
  await until(() => h.inbox.binaries() === 2, "second reply audio");
  assert.equal(h.inbox.of("flush").length, 0, "the caller spoke before the reply; keep its queued tail");
});

test("background sound annotations don't become messages or interrupt Tot", async (t) => {
  const h = await harness(t, { manualClock: true });
  h.advance(100);
  h.tot("Here is your update.", 100);
  h.audio(1_000);
  await until(() => h.inbox.binaries() === 1, "first reply audio");
  h.advance(650);
  h.caller("[cough]", 500);
  h.caller(" [background noise]", 720);
  h.caller("[keyboard clacking]", 740);
  h.audio(120);
  await until(() => h.inbox.binaries() === 2 || h.inbox.of("flush").length === 1, "noise processed");
  assert.equal(h.inbox.of("flush").length, 0);
  h.client.send(JSON.stringify({ type: "end" }));
  await until(() => h.inbox.of("ended")[0], "ended");
  assert.deepEqual(h.chat.records, []);
  assert.deepEqual(h.chat.submits, []);
});

test("a delayed speaker echo across a playback gap is not a new caller turn", async (t) => {
  const h = await harness(t, { manualClock: true });
  h.advance(200);
  h.tot("The second step is to save the report.", 200, 600);
  h.audio(500);
  await until(() => h.inbox.binaries() === 1, "first reply audio");
  h.advance(700);
  // The caption arrives after the queue drained, but its audio was recorded over the reply.
  h.caller("save the report", 550, 680);
  h.tot("Then share it with the team.", 900, 1_400);
  h.audio(500);
  await until(() => h.inbox.binaries() === 2, "reply resumes after the gap");
  assert.deepEqual(h.chat.records, []);
  assert.equal(h.inbox.of("transcript-lines").flatMap(({ lines }) => lines)
    .some((line) => line.speaker === "you"), false);
  h.advance(900);
  h.caller("Save the report", 1_600, 1_800);
  await until(() => h.inbox.of("state").at(-1)?.caption?.text === "Save the report",
    "the caller can repeat those words once playback is over");
});

test("a voice status question checks live work even if GPT-Live first tries to answer from chat", async (t) => {
  const h = await harness(t);
  const ask = "Okay, is there anything running right now?";
  assert.equal(liveWorkQuestion(ask), true);
  assert.equal(liveWorkQuestion("Is there a dev server running right now?"), false);
  let reads = 0;
  h.chat.runningWork = async () => {
    reads++;
    return "One project thread is running in NFL Pick'em.";
  };
  h.caller(ask, 100, 360);
  h.tot("I don't think anything is running.", 550, 800);
  h.audio(40);
  const reply = await until(() => h.chat.records[0], "saved live work status");
  assert.equal(reply.caller, ask);
  assert.equal(reply.tot, "One project thread is running in NFL Pick'em.");
  const [update] = await until(() => {
    const values = h.upstream.inbox.of("session.commentary.append");
    return values.length && values;
  }, "live work spoken");
  assert.match(update.content, /One project thread is running/);
  assert.equal(h.inbox.binaries(), 0, "unverified status audio must not reach the phone or desktop");
  assert.equal(reads, 1);
  assert.deepEqual(h.chat.submits, []);
});

test("a quiet status question is answered even when GPT-Live never delegates or speaks", async (t) => {
  const h = await harness(t);
  h.chat.runningWork = async () => "One project thread is running in Tot.";
  h.caller("What are we working on right now?", 100, 400);
  const saved = await until(() => h.chat.records[0], "answer from the host feed");
  assert.equal(saved.tot, "One project thread is running in Tot.");
  assert.deepEqual(h.chat.submits, []);
});

test("a slow status lookup does not mute the next conversational turn", async (t) => {
  const h = await harness(t);
  const lookup = Promise.withResolvers<string>();
  let reading = false;
  h.chat.runningWork = () => {
    reading = true;
    return lookup.promise;
  };
  t.after(() => lookup.resolve("The preview is the only active thread."));
  h.caller("What are we working on right now?", 100, 400);
  await until(() => reading, "host status lookup started");
  h.tot("Nothing is running.", 550, 800);
  h.audio(40);
  h.caller("By the way, what is a linked list?", 1_000, 1_400);
  h.tot("A linked list connects items with pointers.", 1_600, 2_000);
  h.audio(100);
  await until(() => h.inbox.binaries() > 0, "ordinary reply while status lookup is still pending", 500);
  assert.equal(h.inbox.binaries(), 1, "the unverified status audio was suppressed, but the new answer played");
  lookup.resolve("The preview is the only active thread.");
  const result = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "verified status still queued");
  assert.match(result.content, /only active thread/);
});

test("asking what Tot is working on uses live status without swallowing a follow-up action", async (t) => {
  const ask = "Tot, what are you working on right now?";
  assert.equal(liveWorkQuestion(ask), true, "second-person status should take the same read-only route as 'we'");
  assert.equal(liveWorkQuestion("What are you working on, and restart the preview?"), false);
  assert.equal(liveWorkQuestion("What were you working on yesterday?"), false);
  const h = await harness(t);
  let reads = 0;
  h.chat.runningWork = async () => {
    reads++;
    throw new Error("fixture: disconnected");
  };
  h.caller(ask, 100, 400);
  h.tot("Nothing is running.", 550, 800);
  h.audio(40);
  const saved = await until(() => h.chat.records[0], "status from a disconnected host");
  assert.match(saved.tot, /reconnecting/);
  assert.equal(reads, 1);
  assert.deepEqual(h.chat.submits, []);
  assert.equal(h.inbox.binaries(), 0, "the stale spoken answer never reaches the caller");
});

test("a named project status question reads the host directly, without a project bot turn", async (t) => {
  const h = await harness(t);
  const names: Array<string | undefined> = [];
  h.chat.runningWork = async (name) => {
    names.push(name);
    return "The latest recorded worker run completed.";
  };
  h.caller("What's being worked on in NFL Pick'em right now", 100, 600);
  h.send({ type: "session.delegation.created", offset_ms: 710,
    delegation: { id: "named", type: "delegation", target: "client" } });
  h.caller("? Like what was being worked on?", 720, 1_000);
  const saved = await until(() => h.chat.records[0], "named project status");
  assert.deepEqual(names, ["nfl pick'em"]);
  assert.equal(saved.caller, "What's being worked on in NFL Pick'em right now? Like what was being worked on?");
  assert.equal(saved.tot, "The latest recorded worker run completed.");
  assert.deepEqual(h.chat.submits, []);
});

test("a late empty delegation does not redo a spoken conversational answer in Main", async (t) => {
  const h = await harness(t, { manualClock: true });
  h.caller("What is the difference between a mutex and a semaphore?", 100, 600);
  h.tot("A mutex grants one owner. A semaphore can allow several.", 650, 950);
  h.audio(60);
  await until(() => h.inbox.binaries() === 1, "native answer audio");
  h.advance(500);
  await until(() => h.chat.records[0], "native exchange settled");
  h.send({ type: "session.delegation.created", offset_ms: 1_100, delegation: { id: "late", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append").some((entry) => entry.delegation_id === "late"), "late delegation");
  h.advance(3_000);
  await wait(40);
  assert.deepEqual(h.chat.submits, [], "the empty delegation cannot start a second answer");

  h.caller("Ask Main to check the current Calendar build.", 4_000, 4_500);
  h.send({ type: "session.delegation.created", offset_ms: 4_600, delegation: { id: "new", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append").some((entry) => entry.delegation_id === "new"), "new request");
  h.advance(100);
  const [text] = await until(() => h.chat.submits[0], "new Main request");
  assert.equal(text, "Ask Main to check the current Calendar build.");
});

test("interrupting a verified readback clears playback without duplicate commentary", async (t) => {
  const h = await harness(t, { manualClock: true });
  h.caller("What's the project status?", 100, 400);
  h.send({ type: "session.delegation.created", delegation: { id: "status" }, offset_ms: 500 });
  await until(() => h.upstream.inbox.of("session.thinking.append")[0], "delegation heard");
  h.advance(600);
  const [, id] = await until(() => h.chat.submits[0], "status request");
  h.chat.set(id!, { status: "completed", messages: [
    { text: "The Christmas preview is ready and has not shipped.", done: true },
  ] });
  await until(() => h.upstream.inbox.of("session.commentary.append")[0], "first result");
  h.tot("The Christmas preview", 700, 900);
  h.audio(1_500);
  await until(() => h.inbox.binaries() === 1, "result audio");
  h.advance(820);
  h.caller("Wait", 1_000, 1_200);
  await until(() => h.inbox.of("flush").length === 1, "the verified readback stops");
  h.caller(" which project?", 1_220, 1_400);
  await until(() => h.inbox.of("state").at(-1)?.caption?.text === "Wait which project?", "the follow-up stays in one turn");
  h.advance(200);
  h.tot("NFL Pick'em.", 1_625, 1_800);
  h.audio(60);
  await until(() => h.inbox.binaries() === 2, "answer to the interruption");
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 1);
  assert.deepEqual(h.chat.submits, [["What's the project status?", id]]);
});

test("an explicit stop clears audio and asks GPT-Live to stop; mute frames still flow", async (t) => {
  const h = await harness(t);
  h.audio(1_000);
  await until(() => h.inbox.binaries() === 1, "playback");
  h.client.send(JSON.stringify({ type: "interrupt" }));
  await until(() => h.inbox.of("flush").length === 1, "flush");
  const stop = await until(() => h.upstream.inbox.of("session.instructions.append")[0], "stop instruction");
  assert.equal(stop.delegation_id, null);
  h.audio(20);
  await wait(30);
  assert.equal(h.inbox.binaries(), 1, "the rest of that speech is dropped");
  await wait(250);
  h.audio(20);
  await until(() => h.inbox.binaries() === 2, "the next speech plays");
  // Muted clients send silence; it still reaches GPT-Live so the session keeps time.
  const before = h.upstream.inbox.of("session.input_audio.append").length;
  h.client.send(Buffer.alloc(960));
  await until(() => h.upstream.inbox.of("session.input_audio.append").length === before + 1, "silence");
});

test("End does not turn a still-settling delegation into a send", async (t) => {
  const h = await harness(t, { manualClock: true });
  h.caller("Ask Calendar to fix the date picker.", 0);
  h.send({ type: "session.delegation.created", offset_ms: 900, delegation: { id: "del_ending", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append")[0], "delegation heard");
  h.client.send(JSON.stringify({ type: "end" }));
  await until(() => h.chat.records[0], "ending transcript");
  assert.equal(h.chat.records[0]!.caller, "Ask Calendar to fix the date picker.");
  assert.equal(h.chat.submits.length, 0);
});

test("a provider disconnect preserves a delegation that the caller didn't end", async (t) => {
  const h = await harness(t, { manualClock: true, snooze: { announce: false } });
  h.caller("Ask Calendar to fix the date picker.", 0);
  h.send({ type: "session.delegation.created", offset_ms: 900, delegation: { id: "del_disconnect", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append")[0], "delegation heard");
  h.upstream.socket.terminate();
  assert.equal((await until(() => h.chat.submits[0], "pending delegation"))[0], "Ask Calendar to fix the date picker.");
  await until(() => phases(h).at(-1) === "snoozed", "snoozed");
});

test("ending saves the caller's last unanswered words without a dispatch, then closes GPT-Live", async (t) => {
  const h = await harness(t);
  h.caller("One more thing,", 0);
  h.client.send(JSON.stringify({ type: "end" }));
  h.caller(" remind me tomorrow", 300);
  await until(() => h.chat.records.length === 1, "saved");
  assert.deepEqual(h.chat.records[0]!.caller, "One more thing, remind me tomorrow");
  assert.equal(h.chat.records[0]!.tot, undefined);
  await until(() => h.upstream.inbox.of("session.close").length === 1, "session.close");
  await until(() => h.inbox.of("ended")[0], "ended");
  assert.deepEqual(h.chat.submits, []);
});

test("call duration usage is logged once from the final cumulative snapshot", async (t) => {
  const previous = process.env.TOT_HARNESS_PERFORMANCE;
  process.env.TOT_HARNESS_PERFORMANCE = "1";
  const logged: string[] = [];
  t.mock.method(console, "info", (line: string) => logged.push(line));
  t.after(() => {
    if (previous === undefined) delete process.env.TOT_HARNESS_PERFORMANCE;
    else process.env.TOT_HARNESS_PERFORMANCE = previous;
  });
  const h = await harness(t);
  h.send({ type: "session.usage.updated", usage: { seconds: 12, active_seconds: 12 } });
  h.send({ type: "session.usage.updated", usage: { seconds: 31, active_seconds: 31 } });
  h.send({ type: "session.closed", reason: "close_requested", usage: { seconds: 32, active_seconds: 32 } });
  await until(() => h.inbox.of("ended")[0], "ended");
  const usage = logged.filter((line) => line.includes("tot.voice.usage")).map((line) => JSON.parse(line));
  assert.deepEqual(usage, [{ metric: "tot.voice.usage", kind: "duration", seconds: 32, activeSeconds: 32 }]);
});

const phases = (h: { inbox: Inbox }) => h.inbox.of("state").map((state) => state.phase);
const mics = (h: { inbox: Inbox }) => h.inbox.of("mic").map((event) => event.on);

/** A dispatched request that Main Tot is still working on. */
async function pendingRequest(h: Awaited<ReturnType<typeof harness>>, words = "Ask Field Notes to run the tests.") {
  h.caller(words, 0);
  h.send({ type: "session.delegation.created", offset_ms: 900, delegation: { id: "del_1", target: "client" } });
  const [[, id]] = await until(() => h.chat.submits.length && h.chat.submits, "dispatch");
  return id!;
}

test("a burst of audio and store events does not repeatedly read Main Tot replies", async (t) => {
  const h = await harness(t, { manualClock: true });
  h.caller("Check Field Notes.", 0);
  h.send({ type: "session.delegation.created", offset_ms: 900, delegation: { id: "del_1", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append").length, "delegation received");
  h.advance(100);
  const [[, id]] = await until(() => h.chat.submits.length && h.chat.submits, "dispatch");
  await until(() => h.chat.replyReads > 0, "accepted work read");
  const before = h.chat.replyReads;

  for (let i = 0; i < 64; i++) {
    h.chat.set(id!, { status: "running", messages: [] });
    h.audio(1);
  }
  await until(() => h.inbox.binaries() === 64, "all audio played");
  assert.ok(h.chat.replyReads - before <= 1, "only the coalesced tick may read replies");

  h.chat.set(id!, { status: "completed", messages: [{ text: "The tests passed.", done: true }] });
  h.advance(300);
  const [result] = await until(() => h.upstream.inbox.of("session.commentary.append").length &&
    h.upstream.inbox.of("session.commentary.append"), "result still speaks after the burst");
  assert.match(result.content, /The tests passed/);
});

test("two quiet minutes snooze the call with work pending, but never mid-utterance or mid-speech", async (t) => {
  const previous = process.env.TOT_HARNESS_PERFORMANCE;
  process.env.TOT_HARNESS_PERFORMANCE = "1";
  const logged: string[] = [];
  t.mock.method(console, "info", (line: string) => logged.push(line));
  t.after(() => {
    if (previous === undefined) delete process.env.TOT_HARNESS_PERFORMANCE;
    else process.env.TOT_HARNESS_PERFORMANCE = previous;
  });
  const h = await harness(t, { snooze: { announce: false } });
  const id = await pendingRequest(h);
  // Background progress doesn't count as conversation, and doesn't keep the call awake.
  h.chat.set(id, { status: "running", messages: [{ text: "Let me check.", done: true }] });
  h.advance(110_000);
  h.caller("Also, about the", 200_000);
  await until(() => h.inbox.of("state").some((state) => state.caption?.text === "Also, about the"), "caller words");
  h.advance(60_000);
  await wait(60);
  assert.equal(phases(h).includes("snoozed"), false, "a real utterance resets the clock");
  h.advance(59_000);
  h.tot("Sure.", 200_500);
  h.audio(50);
  await until(() => h.inbox.binaries() === 1, "Tot speaking");
  h.advance(30_000);
  await wait(60);
  assert.equal(phases(h).includes("snoozed"), false, "Tot's speech resets the clock");
  h.chat.set(id, { status: "running", messages: [{ text: "Let me check.", done: true }, { text: "Still going.", done: false }] });
  h.advance(121_000);
  await until(() => phases(h).at(-1) === "snoozed", "snoozed");
  assert.deepEqual(mics(h), [false], "the client is told to stop its microphone");
  await until(() => h.upstream.inbox.of("session.close").length === 1, "graceful close");
  h.send({ type: "session.closed", reason: "close_requested", usage: { seconds: 301, active_seconds: 301 } });
  await until(() => h.upstream.socket.readyState === WebSocket.CLOSED, "provider socket closed");
  const usage = logged.filter((line) => line.includes("tot.voice.usage")).map((line) => JSON.parse(line));
  assert.deepEqual(usage, [{ metric: "tot.voice.usage", kind: "duration", seconds: 301, activeSeconds: 301 }]);
  // The unanswered words before the snooze are saved once, without a dispatch.
  await until(() => h.chat.records.length === 1, "saved bubble");
  assert.equal(h.chat.records[0]!.caller, "Also, about the");
  // Snoozed: audio goes nowhere, progress changes nothing, and nothing reconnects.
  h.client.send(Buffer.alloc(960));
  h.chat.set(id, { status: "running", messages: [{ text: "Let me check.", done: true }, { text: "Still going, more", done: false }] });
  await wait(80);
  assert.equal(h.upstreams.length, 1);
  assert.equal(h.inbox.of("state").at(-1)!.ready, undefined);
  h.chat.set(id, { status: "completed", messages: [{ text: "Let me check.", done: true }, { text: "All 214 tests passed.", done: true }] });
  await until(() => h.inbox.of("state").at(-1)!.ready === true, "result ready");
  await wait(80);
  assert.equal(h.upstreams.length, 1, "a result never reopens voice when announcements are off");
  assert.equal(h.chat.submits.length, 1);
});

test("continuous idle PCM does not make Tot speak or prevent two-minute snoozing", async (t) => {
  const h = await harness(t, { snooze: { announce: false } });
  for (let i = 0; i < 12; i++) {
    h.advance(10_000);
    h.send({ type: "session.output_audio.delta", delta: Buffer.alloc(960).toString("base64") });
    await wait(12);
  }
  await until(() => phases(h).at(-1) === "snoozed", "snoozed despite idle provider audio");
  assert.equal(h.inbox.binaries(), 0);
  assert.equal(phases(h).includes("speaking"), false);
  assert.deepEqual(mics(h), [false]);
});

test("Wake starts one fresh session with call context and speaks the ready result once", async (t) => {
  const h = await harness(t, { snooze: { announce: false } });
  const id = await pendingRequest(h);
  h.advance(121_000);
  await until(() => phases(h).at(-1) === "snoozed", "snoozed");
  h.send({ type: "session.closed", reason: "close_requested", usage: { seconds: 125 } });
  h.chat.set(id, { status: "completed", messages: [{ text: "All 214 tests passed.", done: true }] });
  await until(() => h.inbox.of("state").at(-1)!.ready === true, "result ready");
  h.chat.exchanges.push(
    { caller: h.chat.submits[0]![0], tot: "All 214 tests passed.", at: Date.now() },
    { caller: "Which branch did we pick?", tot: "The preview branch.", at: Date.now() },
  );
  h.client.send(JSON.stringify({ type: "wake" }));
  h.client.send(JSON.stringify({ type: "wake" }));
  const woken = await until(() => h.upstreams[1], "fresh session");
  const start = await until(() => woken.inbox.of("session.start")[0], "session.start");
  assert.equal(start.session.audio.output.voice, "marin");
  assert.match(start.session.instructions, /snoozed and the caller just woke it/);
  assert.match(start.session.instructions, /Ask Field Notes to run the tests\./, "the call's own context");
  assert.match(start.session.instructions, /Which branch did we pick.*The preview branch/, "also gets the latest same-chat exchange");
  assert.doesNotMatch(start.session.instructions, /214 tests/, "the ready result arrives only as commentary");
  assert.deepEqual(mics(h), [false, true], "the microphone opens on Wake");
  h.latest({ type: "session.started", session: { id: "sess_2" } });
  const [result] = await until(() => woken.inbox.of("session.commentary.append").length && woken.inbox.of("session.commentary.append"), "ready result");
  assert.equal(result.delegation_id, null, "the old session's delegation ID isn't reused");
  assert.match(result.content, /All 214 tests passed\./);
  await wait(120);
  assert.equal(h.upstreams.length, 2, "exactly one new session");
  assert.equal(woken.inbox.of("session.commentary.append").length, 1, "said once");
  assert.equal(h.chat.submits.length, 1, "no request is sent again");
  // The woken call works like any call: speech goes to the new session.
  h.client.send(Buffer.alloc(960, 3));
  await until(() => woken.inbox.of("session.input_audio.append").length === 1, "audio after wake");
});

test("a snoozed call speaks its own ready result once through a brief muted session, then snoozes again", async (t) => {
  const h = await harness(t, { snooze: { announce: true } });
  const id = await pendingRequest(h);
  h.advance(121_000);
  await until(() => phases(h).at(-1) === "snoozed", "snoozed");
  h.send({ type: "session.closed", reason: "close_requested", usage: { seconds: 125 } });
  // Progress alone never opens a session.
  h.chat.set(id, { status: "running", messages: [{ text: "Still going.", done: false }] });
  await wait(80);
  assert.equal(h.upstreams.length, 1);
  h.chat.set(id, { status: "completed", messages: [{ text: "All 214 tests passed.", done: true }] });
  const announcer = await until(() => h.upstreams[1], "announcement session");
  const start = await until(() => announcer.inbox.of("session.start")[0], "session.start");
  assert.match(start.session.instructions, /microphone is off/);
  assert.equal(start.session.audio.output.voice, "marin");
  h.latest({ type: "session.started", session: { id: "sess_announce" } });
  assert.match(start.session.input[0].content[0].text, /All 214 tests passed\./);
  const [clock] = await until(() => announcer.inbox.of("session.input_audio.append").length && announcer.inbox.of("session.input_audio.append"), "announcement clock");
  assert.ok(Buffer.from(clock.audio, "base64").every((byte) => byte === 0));
  await until(() => phases(h).at(-1) === "announcing", "announcing state");
  assert.deepEqual(mics(h), [false], "the microphone stays off");
  h.latest({ type: "session.output_audio.delta", delta: Buffer.alloc(4_800, 1).toString("base64") });
  await until(() => h.inbox.binaries() === 1, "announcement audio");
  await until(() => announcer.inbox.of("session.close").length === 1, "closed after playback");
  h.latest({ type: "session.closed", reason: "close_requested", usage: { seconds: 6 } });
  await until(() => phases(h).at(-1) === "snoozed", "snoozed again");
  assert.equal(h.inbox.of("state").at(-1)!.ready, undefined, "nothing left waiting");
  await wait(100);
  assert.equal(h.upstreams.length, 2, "no second announcement");
  // A later Wake doesn't repeat the announced result.
  h.client.send(JSON.stringify({ type: "wake" }));
  const woken = await until(() => h.upstreams[2], "woken session");
  h.latest({ type: "session.started", session: { id: "sess_3" } });
  await wait(120);
  assert.equal(woken.inbox.of("session.commentary.append").length, 0);
  assert.equal(h.chat.submits.length, 1);
});

test("Wake during a connecting announcement takes it over: one session, one result, mic on", async (t) => {
  const h = await harness(t, { snooze: { announce: true } });
  const id = await pendingRequest(h);
  h.advance(121_000);
  await until(() => phases(h).at(-1) === "snoozed", "snoozed");
  h.send({ type: "session.closed", reason: "close_requested", usage: { seconds: 125 } });
  h.chat.set(id, { status: "completed", messages: [{ text: "All 214 tests passed.", done: true }] });
  const session = await until(() => h.upstreams[1], "announcement session");
  await until(() => session.inbox.of("session.start")[0], "session.start");
  h.client.send(JSON.stringify({ type: "wake" }));
  await until(() => mics(h).length === 2, "mic on");
  h.latest({ type: "session.started", session: { id: "sess_2" } });
  const start = session.inbox.of("session.start")[0]!;
  assert.match(start.session.input[0].content[0].text, /All 214 tests passed\./);
  h.latest({ type: "session.output_audio.delta", delta: Buffer.alloc(960, 1).toString("base64") });
  await until(() => h.inbox.binaries() === 1, "seeded announcement still plays");
  h.advance(1000);
  await wait(150);
  assert.equal(h.upstreams.length, 2, "no duplicate session");
  assert.equal(session.inbox.of("session.close").length, 0, "the woken session stays open");
  assert.equal(session.inbox.of("session.commentary.append").length, 0, "the seeded result isn't sent again");
});

test("an announcement that never speaks gives up once and leaves the result ready; End removes the card", async (t) => {
  const h = await harness(t, { snooze: { announce: true } });
  const id = await pendingRequest(h);
  h.advance(121_000);
  await until(() => phases(h).at(-1) === "snoozed", "snoozed");
  h.send({ type: "session.closed", reason: "close_requested", usage: { seconds: 125 } });
  h.chat.set(id, { status: "completed", messages: [{ text: "All 214 tests passed.", done: true }] });
  const announcer = await until(() => h.upstreams[1], "announcement session");
  await until(() => announcer.inbox.of("session.start")[0], "session.start");
  h.latest({ type: "session.started", session: { id: "sess_announce" } });
  h.latest({ type: "session.output_audio.delta", delta: Buffer.alloc(960).toString("base64") });
  h.advance(400);
  await until(() => announcer.inbox.of("session.close").length === 1, "gave up");
  h.latest({ type: "session.closed", reason: "close_requested", usage: { seconds: 11 } });
  await until(() => phases(h).at(-1) === "snoozed" && h.inbox.of("state").at(-1)!.ready === true, "still ready");
  await wait(100);
  assert.equal(h.upstreams.length, 2, "no retry loop");
  h.client.send(JSON.stringify({ type: "end" }));
  await until(() => h.inbox.of("ended")[0], "ended");
  await wait(50);
  assert.equal(h.upstreams.length, 2, "End never opens a session");
});

const holidayReport = [
  "The holiday theme is built but not deployed. Production is still on 0.36.0.",
  "",
  "## Details",
  "| Step | Result |",
  "|---|---|",
  "| Build | passed |",
  "```",
  "vp build --theme holiday",
  "```",
].join("\n");

test("a delegated result is relayed outcome-first with its material facts, not read verbatim", async (t) => {
  const h = await harness(t);
  const id = await pendingRequest(h, "Is the holiday theme live?");
  h.chat.set(id, { status: "completed", messages: [{ text: holidayReport, done: true }] });
  const [result] = await until(() => h.upstream.inbox.of("session.commentary.append").length && h.upstream.inbox.of("session.commentary.append"), "result");
  assert.equal(result.content, "The holiday theme is built but not deployed. Production is still on 0.36.0.");
  assert.match(h.start.session.instructions, /one or two short sentences, about 35 words/);
  assert.equal(/vp build|\| Build|```/.test(result.content), false, "no tables, code or tool traces");
  assert.match(h.start.session.instructions, /Relay results like a person, not a chat reader\./);
});

test("a snoozed announcement keeps the material facts of the ready result", async (t) => {
  const h = await harness(t, { snooze: { announce: true } });
  const id = await pendingRequest(h, "Is the holiday theme live?");
  h.advance(121_000);
  await until(() => phases(h).at(-1) === "snoozed", "snoozed");
  h.send({ type: "session.closed", reason: "close_requested", usage: { seconds: 125 } });
  h.chat.set(id, { status: "completed", messages: [{ text: holidayReport, done: true }] });
  const announcer = await until(() => h.upstreams[1], "announcement session");
  await until(() => announcer.inbox.of("session.start")[0], "session.start");
  h.latest({ type: "session.started", session: { id: "sess_announce" } });
  const say = announcer.inbox.of("session.start")[0]!.session.input[0].content[0].text;
  assert.match(say, /built but not deployed\. Production is still on 0\.36\.0\./);
  assert.match(say, /one or two short sentences, about 35 words/);
  assert.equal(/vp build|\| Build/.test(say), false);
});

test("a rejected project result is retried once as session context, without resending the request", async (t) => {
  const h = await harness(t);
  const id = await pendingRequest(h, "Look up the Field Notes build number.");
  const reply: VoiceReply = { status: "completed", messages: [],
    handoffs: [{ id: "field-receipt", bot: "Field Notes", result: "The build number is 7426." }] };
  h.chat.set(id, reply);
  const bound = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "bound project result");
  assert.ok(bound.delegation_id);
  h.send({ type: "error", error: { code: "context_injection_incomplete", client_event_id: bound.event_id } });
  const retry = await until(() => h.upstream.inbox.of("session.commentary.append")[1], "session-wide retry", 850);
  assert.equal(retry.delegation_id, null);
  assert.match(retry.content, /7426/);
  h.tot("Field Notes is on build 7426.", 1200);
  h.audio(120);
  await until(() => h.inbox.binaries() === 1, "result audio forwarded");
  h.chat.set(id, reply);
  await wait(180);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 2);
  assert.deepEqual(h.chat.reply("work-" + id), reply, "verified result stays in chat");
  assert.equal(h.chat.submits.length, 1);
});

test("a result with captions but no audio survives a provider disconnect and plays only on Wake", async (t) => {
  const h = await harness(t, { snooze: { announce: false } });
  const id = await pendingRequest(h, "Look up the Field Notes build number.");
  const reply: VoiceReply = { status: "completed", messages: [{ text: "The build number is 7426.", done: true }] };
  h.chat.set(id, reply);
  const original = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "project result");
  h.send({ type: "session.commentary.appended", client_event_id: original.event_id, start_ms: 1000, end_ms: 1100 });
  h.tot("The build number is 7426.", 1200);
  h.send({ type: "session.output_audio.delta", delta: Buffer.alloc(960).toString("base64") });
  h.upstream.socket.close();
  await until(() => h.inbox.of("state").at(-1)?.ready === true, "unplayed result still ready", 850);
  assert.equal(h.inbox.binaries(), 0);
  h.client.send(JSON.stringify({ type: "wake" }));
  const woken = await until(() => h.upstreams[1], "fresh session");
  h.latest({ type: "session.started", session: { id: "sess_2" } });
  const retry = await until(() => woken.inbox.of("session.commentary.append")[0], "ready result on Wake");
  assert.equal(retry.delegation_id, null);
  assert.match(retry.content, /7426/);
  h.latest({ type: "session.output_transcript.delta", delta: "The build number is 7426.", start_ms: 0, end_ms: 200 });
  h.latest({ type: "session.output_audio.delta", delta: Buffer.alloc(960, 1).toString("base64") });
  await until(() => h.inbox.binaries() === 1, "result audio forwarded");
  await wait(180);
  woken.socket.close();
  await until(() => h.inbox.of("state").at(-1)?.phase === "snoozed", "second disconnect");
  assert.equal(h.inbox.of("state").at(-1)?.ready, undefined, "played result is not offered again");
  assert.deepEqual(h.chat.reply("work-" + id), reply);
  assert.equal(h.chat.submits.length, 1);
});

test("a silent accepted result doesn't block the next answer or trigger an automatic retry", async (t) => {
  const h = await harness(t, { resultStartMs: 240, snooze: { announce: true } });
  const first = await pendingRequest(h, "Look up the Field Notes build number.");
  h.chat.set(first, { status: "completed", messages: [{ text: "The build number is 7426.", done: true }] });
  const sent = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "verified result");
  h.send({ type: "session.commentary.appended", client_event_id: sent.event_id, start_ms: 1000, end_ms: 1100 });
  await until(() => h.inbox.of("state").at(-1)?.retryReply &&
    h.inbox.of("state").at(-1)?.notice?.includes("couldn’t confirm"), "unconfirmed audio");
  assert.equal(h.inbox.binaries(), 0);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 1);

  h.caller("Is the Notes preview live?", 2000);
  const resumed = await until(() => h.inbox.of("state").find((state) =>
    state.caption?.text === "Is the Notes preview live?"), "new caller caption");
  assert.equal(resumed.notice, null);
  assert.equal(resumed.retryReply, undefined, "a previous missed reply must not follow the caller into the next turn");
  h.send({ type: "session.delegation.created", delegation: { id: "second" }, offset_ms: 2300 });
  const [, second] = await until(() => h.chat.submits[1], "next request");
  h.chat.set(second, { status: "completed", messages: [{ text: "The preview is not live.", done: true }] });
  const next = await until(() => h.upstream.inbox.of("session.commentary.append")[1], "second ready answer");
  assert.equal(next.content, "The preview is not live.");
  h.tot("The preview is not live.", 2500);
  h.audio(100);
  await until(() => h.inbox.binaries() === 1, "second answer audio");
  h.advance(121_000);
  await until(() => h.upstream.inbox.of("session.close")[0], "normal idle snooze");
  h.send({ type: "session.closed", reason: "close_requested" });
  await until(() => h.inbox.of("state").at(-1)?.ready === true, "first result stays ready for Wake");
  await wait(60);
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 2);
  assert.equal(h.upstreams.length, 1, "a failed readback doesn't start another paid session");
});

test("explicit readback retry uses the verified result without dispatching work again", async (t) => {
  const h = await harness(t, { resultStartMs: 180 });
  const id = await pendingRequest(h, "Read the Field Notes build number.");
  h.chat.set(id, { status: "completed", messages: [{ text: "The build number is 7426.", done: true }] });
  const first = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "original readback");
  h.send({ type: "session.commentary.appended", client_event_id: first.event_id, start_ms: 1000, end_ms: 1100 });
  await until(() => h.inbox.of("state").at(-1)?.retryReply, "explicit retry offered without playable audio");
  h.client.send(JSON.stringify({ type: "retry-reply" }));
  h.client.send(JSON.stringify({ type: "retry-reply" }));
  const retry = await until(() => h.upstream.inbox.of("session.commentary.append")[1], "session-wide readback retry");
  assert.equal(retry.delegation_id, null);
  assert.equal(retry.content, first.content);
  h.audio(100);
  await until(() => h.inbox.binaries() === 1, "readback audio");
  assert.equal(h.upstream.inbox.of("session.commentary.append").length, 2);
  assert.equal(h.inbox.of("state").at(-1)?.retryReply, undefined);
  assert.equal(h.chat.submits.length, 1);
  assert.equal(h.upstreams.length, 1);
});

test("call transcript follows speech offsets across settlement and reconnect", async (t) => {
  const h = await harness(t, { manualClock: true, snooze: { announce: false } });
  const lines = () => h.inbox.of("transcript-lines").at(-1)?.lines?.map(
    ({ speaker, text }: { speaker: string; text: string }) => [speaker, text],
  );
  h.tot("Hello there.", 0, 300);
  const callerDelta = { type: "session.input_transcript.delta", delta: "What was", start_ms: 400, end_ms: 600, event_id: "replayed-caller" };
  h.send(callerDelta);
  h.send(callerDelta);
  await until(() => lines()?.length === 2, "greeting and partial question", 750);
  assert.deepEqual(lines(), [["tot", "Hello there."], ["you", "What was"]]);
  const replyDelta = { type: "session.output_transcript.delta", delta: "It passed.", start_ms: 950, end_ms: 1100, event_id: "replayed-reply" };
  h.send(replyDelta);
  h.send(replyDelta);
  h.caller(" the result?", 650, 850);
  h.tot("It passed.", 950, 1100);
  const first = [["tot", "Hello there."], ["you", "What was the result?"], ["tot", "It passed."]];
  await until(() => lines()?.at(-2)?.[1] === "What was the result?", "late partial arrived");
  assert.deepEqual(lines(), first);
  h.advance(200);
  await until(() => h.chat.records.length === 1, "first exchange settles");
  assert.deepEqual(lines(), first, "settlement neither repeats nor removes visible words");
  h.upstream.socket.close();
  await until(() => h.inbox.of("state").at(-1)?.phase === "snoozed", "provider loss");
  h.client.send(JSON.stringify({ type: "wake" }));
  await until(() => h.upstreams[1], "reconnected provider");
  h.latest({ type: "session.started", session: { id: "sess_2" } });
  h.latest({ type: "session.input_transcript.delta", delta: "What was the result?", start_ms: 0, end_ms: 400 });
  h.latest({ type: "session.output_transcript.delta", delta: "It passed.", start_ms: 450, end_ms: 600 });
  await until(() => lines()?.length === 5, "fresh session with reset offsets");
  assert.deepEqual(lines(), [...first, ["you", "What was the result?"], ["tot", "It passed."]]);
  const ids = h.inbox.of("transcript-lines").at(-1)!.lines.map(({ id }: { id: string }) => id);
  assert.equal(new Set(ids).size, 5, "a reset provider clock does not reuse row IDs");
});

test("voice strips sigh annotations from dispatch without stripping spoken words", async (t) => {
  const h = await harness(t);
  h.caller("[sigh]Look up the latest status. I heard a sigh.", 0, 400);
  h.send({ type: "session.delegation.created", offset_ms: 500, delegation: { id: "sigh-fixture", target: "client" } });
  const submitted = await until(() => h.chat.submits[0], "Main handoff");
  assert.equal(submitted[0], "Look up the latest status. I heard a sigh.");
});

test("an exact Tot release question reads the published notes without a Main handoff", async (t) => {
  let lookups = 0;
  const h = await harness(t, { manualClock: true, wrapChat: (chat) => Object.assign(chat, {
    releaseNotes: async (version: string) => {
      lookups++;
      assert.equal(version, "2.1.3");
      return "It improves preference recall.";
    },
  }) });
  h.caller("Alright, so what does2.1.3 fix?", 0, 300);
  h.send({ type: "session.delegation.created", offset_ms: 400, delegation: { id: "release-fixture", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append")[0], "delegation arrived");
  h.advance(800);
  await until(() => lookups || h.chat.submits.length, "routing decision");
  assert.deepEqual({ localLookups: lookups, mainSubmissions: h.chat.submits.length },
    { localLookups: 1, mainSubmissions: 0 });
  const result = await until(() => h.upstream.inbox.of("session.commentary.append")[0], "verified release readback");
  assert.match(result.content, /preference recall/);
  h.audio(40);
  await until(() => h.inbox.binaries() === 1, "release audio forwarded");
  h.send({ type: "session.delegation.created", offset_ms: 400, delegation: { id: "release-fixture", target: "client" } });
  h.caller("Deploy Tot version 2.1.3.", 900, 1200);
  h.send({ type: "session.delegation.created", offset_ms: 1300, delegation: { id: "action-fixture", target: "client" } });
  await until(() => h.upstream.inbox.of("session.thinking.append").length === 2, "work delegation arrived");
  h.advance(800);
  await until(() => h.chat.submits.length === 1, "action follows normal Main intake");
  assert.equal(h.chat.submits[0]?.[0], "Deploy Tot version 2.1.3.");
  assert.equal(lookups, 1);
});
