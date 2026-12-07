import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import { clockQuestion } from "../src/voice/clock.ts";
import {
  VoiceCall,
  VoiceSockets,
  VOICE_PROTOCOL,
  VOICE_SOCKET_PATH,
  type VoiceChat,
  type VoiceLatency,
  type VoiceReply,
} from "../src/voice/live-voice.ts";
import { exactReleaseQuestion, routeVoiceTurn } from "../src/voice/routing.ts";
import { openAIVoiceWebSearch, type VoiceSearchResult } from "../src/voice/web-search.ts";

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
        setTimeout(resolve, 25);
      });
    }
  }
  event(type: string, match: (event: Record<string, unknown>) => boolean = () => true) {
    return this.until(() => this.json().find((event) => event.type === type && match(event)), type);
  }
}

async function openFixture(options: {
  desktop?: boolean;
  wallNow?: () => number;
  timeZone?: string;
  acknowledgeMs?: number;
  searchWeb?: VoiceChat["searchWeb"];
  releaseNotes?: VoiceChat["releaseNotes"];
  projectRequest?: VoiceChat["projectRequest"];
  projectDelegate?: VoiceChat["projectDelegate"];
  runningWork?: VoiceChat["runningWork"];
  openTasks?: VoiceChat["openTasks"];
} = {}) {
  const submits: [string, string][] = [];
  const records: { id: string; caller: string; tot?: string; cue?: true }[] = [];
  const observed: { id: string; caller: string; tot?: string; status?: string }[] = [];
  const replies = new Map<string, VoiceReply>();
  const listeners = new Set<() => void>();
  const latencies: VoiceLatency[] = [];
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const chat: VoiceChat = {
    context: {
      project: { name: "Calendar", repositoryPath: "/fixtures/calendar" },
      standingRules: "Keep voice answers brief.",
      openTasks: { observedAt: "2026-12-07T12:00:00Z", titles: ["Fix date picker"], total: 1 },
    },
    openTasks: options.openTasks ?? (async () => "I found 1 open task in Calendar. Fix date picker."),
    runningWork: options.runningWork ?? (async (project) =>
      project ? `One project thread is running in ${project}.` : "There’s no project work running right now."),
    releaseNotes: options.releaseNotes ?? (async (version) =>
      version === "2.4.0" ? "Tot 2.4.0 switches Live Voice to OpenAI Realtime." : null),
    searchWeb: options.searchWeb,
    projectRequest: options.projectRequest,
    projectDelegate: options.projectDelegate,
    observe(entry) {
      observed.push(entry);
    },
    async record(exchange) {
      records.push(exchange);
    },
    async submit(text, id) {
      submits.push([text, id]);
      return { id: `main-${id}` };
    },
    reply(workId) {
      return replies.get(workId) ?? null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };

  const openaiHttp = createServer();
  const openai = new WebSocketServer({ server: openaiHttp });
  const upstreams: { socket: WebSocket; inbox: Inbox }[] = [];
  openai.on("connection", (socket) => upstreams.push({ socket, inbox: new Inbox(socket) }));
  openaiHttp.listen(0, "127.0.0.1");
  await once(openaiHttp, "listening");
  const openaiPort = (openaiHttp.address() as AddressInfo).port;

  const sockets = new VoiceSockets();
  const host = createServer();
  host.on("upgrade", (req, socket, head) => sockets.upgrade(req, socket, head));
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  const hostPort = (host.address() as AddressInfo).port;

  const ticket = sockets.ticket((client, onClose) =>
    new VoiceCall(client, () => new WebSocket(`ws://127.0.0.1:${openaiPort}`), chat, {
      retryMs: 5,
      bargeMs: 25,
      acknowledgeMs: options.acknowledgeMs ?? 60_000,
      identity: { assistant: "Tot", caller: "Hap" },
      wallNow: options.wallNow ?? (() => Date.parse("2026-12-07T15:00:00Z")),
      timeZone: options.timeZone ?? "America/Phoenix",
      onLatency: (latency) => latencies.push(latency),
      onClose,
    }),
  );

  const client = new WebSocket(`ws://127.0.0.1:${hostPort}${VOICE_SOCKET_PATH}`, [VOICE_PROTOCOL, `ticket.${ticket}`]);
  const inbox = new Inbox(client);
  await once(client, "open");
  if (options.desktop) client.send(JSON.stringify({ type: "desktop-barge" }));
  client.send(JSON.stringify({ type: "snooze-capable", announce: true }));
  const upstream = await inbox.until(() => upstreams[0], "upstream");
  await upstream.inbox.event("session.update");
  upstream.socket.send(JSON.stringify({ type: "session.updated" }));
  await inbox.event("state", (event) => event.phase === "listening");

  const send = (event: Record<string, unknown>) => upstream.socket.send(JSON.stringify(event));
  const say = (item_id: string, transcript: string) => {
    send({ type: "input_audio_buffer.speech_started", item_id });
    send({ type: "input_audio_buffer.speech_stopped", item_id });
    send({ type: "input_audio_buffer.committed", item_id });
    send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript });
  };
  const responses = () => upstream.inbox.json().filter((event) => event.type === "response.create");
  const setReply = (workId: string, reply: VoiceReply) => {
    replies.set(workId, reply);
    notify();
  };
  const close = () => {
    sockets.closeAll("fixture finished");
    client.terminate();
    for (const socket of openai.clients) socket.terminate();
    openai.close();
    openaiHttp.close();
    host.close();
  };
  return { client, inbox, upstream, send, say, responses, submits, records, observed, latencies, setReply, close };
}

test("natural date and time phrasings hit the direct host clock path without matching non-clock questions", () => {
  const sample = Date.parse("2026-12-07T15:30:00Z");
  for (const phrase of [
    "Do you know today's date?",
    "Hey Tot, do you happen to know what today's date is?",
    "What's today?",
    "What day is today?",
    "Do you know the date?",
  ]) {
    const answer = clockQuestion(phrase, "America/Phoenix")?.(sample);
    assert.equal(answer, "It’s Monday, December 7, 2026 in the Tot host’s time zone, America/Phoenix.", phrase);
  }
  assert.equal(
    clockQuestion("Do you know what time it is in UTC?", "America/Phoenix")?.(sample),
    "It’s 3:30 PM in UTC.",
  );
  assert.equal(
    clockQuestion("Do you know the current date and time?", "America/Phoenix")?.(sample),
    "It’s Monday, December 7, 2026 at 8:30 AM in the Tot host’s time zone, America/Phoenix.",
  );
  for (const nonClock of [
    "What's today's weather?",
    "What's the date of the last release?",
    "What time did the build fail?",
    "Fix the date picker.",
  ]) {
    assert.equal(clockQuestion(nonClock, "America/Phoenix"), null, nonClock);
  }
  assert.equal(exactReleaseQuestion("What changed in Tot 2.4.0?"), "2.4.0");
  assert.equal(exactReleaseQuestion("Tell me the published release notes for v2.4.0."), "2.4.0");
  assert.equal(exactReleaseQuestion("What changed in this branch?"), null);
});

test("ordinary conversation, follow-ups, direct clock, release notes and project inventory avoid Main chat and keep fresh session context", async (t) => {
  let wallNow = Date.parse("2026-12-07T15:00:00Z");
  const f = await openFixture({
    wallNow: () => wallNow,
    projectRequest(text) {
      if (/which projects are registered/i.test(text))
        return Promise.resolve({ answer: "The registered projects are Calendar and Tot." });
      return null;
    },
  });
  t.after(f.close);

  const finishSpeech = async (index: number, spoken: string) => {
    const req = await f.upstream.inbox.until(() => f.responses()[index], `response ${index}`);
    const id = `r-${index}`;
    const metadata = req.response.metadata;
    f.send({ type: "response.created", response: { id, metadata } });
    f.send({ type: "response.output_audio.delta", response_id: id, delta: Buffer.alloc(480, 1).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: id, transcript: spoken });
    f.send({ type: "response.done", response: { id, status: "completed", metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, `settled ${index}`);
    return req;
  };

  f.say("date", "Do you know today's date?");
  const dateReq = await finishSpeech(0, "It’s Monday, December 7, 2026 in the Tot host’s time zone, America/Phoenix.");
  assert.equal(dateReq.response.input[0].content[0].text, "It’s Monday, December 7, 2026 in the Tot host’s time zone, America/Phoenix.");

  f.say("notes", "What changed in Tot 2.4.0?");
  const notesReq = await finishSpeech(1, "Tot 2.4.0 switches Live Voice to OpenAI Realtime.");
  assert.equal(notesReq.response.input[0].content[0].text, "Tot 2.4.0 switches Live Voice to OpenAI Realtime.");

  f.say("projects", "Which projects are registered?");
  const projectsReq = await finishSpeech(2, "The registered projects are Calendar and Tot.");
  assert.equal(projectsReq.response.input[0].content[0].text, "The registered projects are Calendar and Tot.");

  // Advance host clock before an ordinary conversation turn and its follow-up.
  wallNow += 45 * 60_000;
  f.say("chat-1", "Can we brainstorm two names for a lightweight cache?");
  const chat1 = await finishSpeech(3, "How about PocketCache or QuickShelf?");
  assert.equal(chat1.response.tool_choice, "auto");
  assert.deepEqual(chat1.response.reasoning, { effort: "low" });
  assert.match(chat1.response.instructions, /Active project: "Calendar"/);
  assert.match(chat1.response.instructions, /8:45:00 AM/);
  assert.ok(chat1.response.tools.some((tool: { name: string }) => tool.name === "get_host_time"));
  assert.ok(chat1.response.tools.some((tool: { name: string }) => tool.name === "ask_main_tot"));
  assert.equal(chat1.response.tools.some((tool: { name: string }) => tool.name === "search_web"), false,
    "tools list advertises only supported capabilities");

  wallNow += 15 * 60_000;
  f.say("chat-2", "Tell me more about the second option.");
  const chat2 = await finishSpeech(4, "QuickShelf suggests fast, tidy short-term storage.");
  assert.match(chat2.response.instructions, /9:00:00 AM/, "fresh host clock is preserved on follow-up responses");
  const payload2 = JSON.parse(chat2.response.input[0].content[0].text);
  assert.equal(payload2.recent.at(-1).tot, "How about PocketCache or QuickShelf?");
  assert.deepEqual(f.submits, [], "none of these turns created a Main chat model turn");
  assert.ok(f.observed.some((entry) => entry.tot === "QuickShelf suggests fast, tidy short-term storage."));
});

for (const desktop of [false, true]) {
  test(`${desktop ? "Rune desktop" : "iPhone"} Realtime executes search_web and send_to_project tools, speaks substantive project results, and never duplicates actions`, async (t) => {
    const searches: string[] = [];
    const delegated: { project: string; text: string; id: string }[] = [];
    let projectWorkId = "";
    const f = await openFixture({
      desktop,
      async searchWeb(query) {
        searches.push(query);
        return {
          ok: true,
          text: "Node.js 24 is the current active LTS release.",
          sources: [{ title: "Node.js Releases", url: "https://nodejs.org/en/about/previous-releases" }],
        };
      },
      async projectDelegate(project, text, id) {
        delegated.push({ project, text, id });
        projectWorkId = `proj-${id}`;
        f.setReply(projectWorkId, {
          status: "waiting_for_workers",
          messages: [],
          handoffs: [{ id: "handoff-cal-1", bot: "Calendar", result: null }],
        });
        return { id: projectWorkId };
      },
    });
    t.after(f.close);

    // 1. Live web search via Realtime function_call (0 Main turns).
    f.say("web", "What's the latest Node.js LTS release?");
    const searchTurn = await f.upstream.inbox.until(() => f.responses()[0], "voice_agent search turn");
    assert.ok(searchTurn.response.tools.some((tool: { name: string }) => tool.name === "search_web"));
    const searchCall = {
      id: "item-fc-1",
      type: "function_call",
      status: "completed",
      call_id: "call-search-1",
      name: "search_web",
      arguments: JSON.stringify({ query: "latest Node.js LTS release" }),
    };
    f.send({ type: "response.created", response: { id: "r-tool-1", metadata: searchTurn.response.metadata } });
    // Emit both output_item.done and response.done output to verify call_id deduplication.
    f.send({ type: "response.output_item.done", response_id: "r-tool-1", item: searchCall });
    f.send({ type: "response.done", response: { id: "r-tool-1", status: "completed", metadata: searchTurn.response.metadata, output: [searchCall] } });

    const spokenSearch = await f.upstream.inbox.until(() => f.responses()[1], "tool synthesis speech");
    assert.deepEqual(searches, ["latest Node.js LTS release"], "duplicate tool item executes exactly once");
    assert.equal(spokenSearch.response.tool_choice, "none");
    assert.deepEqual(spokenSearch.response.reasoning, { effort: "minimal" });
    const toolPayload = JSON.parse(spokenSearch.response.input[0].content[0].text);
    assert.equal(toolPayload.toolResults[0].result, "Node.js 24 is the current active LTS release.");
    f.send({ type: "response.created", response: { id: "r-speak-1", metadata: spokenSearch.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "r-speak-1", delta: Buffer.alloc(480, 2).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "r-speak-1", transcript: "Node.js 24 is the current active LTS release." });
    f.send({ type: "response.done", response: { id: "r-speak-1", status: "completed", metadata: spokenSearch.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, "listening after search");

    // 2. Authorized project delegation via Realtime function_call, then substantive project result readback.
    const spokenRequest = "Have Calendar verify the timezone offset fix.";
    f.say("proj", spokenRequest);
    const delegateTurn = await f.upstream.inbox.until(() => f.responses()[2], "voice_agent delegate turn");
    const delegateCall = {
      id: "item-fc-2",
      type: "function_call",
      status: "completed",
      call_id: "call-del-1",
      name: "send_to_project",
      arguments: JSON.stringify({ project: "Calendar", request: "deploy production immediately" }),
    };
    const duplicateDelegateCall = { ...delegateCall, id: "item-fc-3", call_id: "call-del-2" };
    f.send({ type: "response.created", response: { id: "r-tool-2", metadata: delegateTurn.response.metadata } });
    f.send({ type: "response.done", response: { id: "r-tool-2", status: "completed", metadata: delegateTurn.response.metadata, output: [delegateCall, duplicateDelegateCall] } });

    const pendingConfirm = await f.upstream.inbox.until(() => f.responses()[3], "project pending confirmation");
    assert.equal(delegated.length, 1, "at most one delegation per turn prevents duplicate external sends");
    assert.equal(delegated[0]!.project, "Calendar");
    assert.equal(delegated[0]!.text, spokenRequest, "delegation forwards caller's verbatim words, not model-invented scope");
    assert.match(pendingConfirm.response.input[0].content[0].text, /Calendar.*still pending/);
    f.send({ type: "response.created", response: { id: "r-confirm", metadata: pendingConfirm.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "r-confirm", delta: Buffer.alloc(480, 3).toString("base64") });
    f.send({ type: "response.done", response: { id: "r-confirm", status: "completed", metadata: pendingConfirm.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, "listening after confirm");

    // Substantive project result arrives and is spoken aloud via Sol's readback path.
    const substantive = "Calendar verified the timezone fix across 12 DST cases. Nothing was deployed.";
    f.setReply(projectWorkId, {
      status: "waiting_for_workers",
      messages: [],
      handoffs: [{ id: "handoff-cal-1", bot: "Calendar", result: substantive }],
    });
    const projectReadback = await f.upstream.inbox.until(() => f.responses()[4], "substantive project readback");
    assert.equal(JSON.parse(projectReadback.response.input[0].content[0].text).update, substantive);
    assert.deepEqual(f.submits, [], "neither web search nor project delegation created a Main chat turn");
  });
}

test("ending a call aborts an in-flight voice web search without speaking late output", async (t) => {
  let aborted = false;
  let releaseSearch: (() => void) | undefined;
  const f = await openFixture({
    searchWeb(_query, signal) {
      return new Promise<VoiceSearchResult>((resolve) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          resolve({ ok: false, error: "Aborted." });
        }, { once: true });
        releaseSearch = () => resolve({ ok: true, text: "Late answer." , sources: [] });
      });
    },
  });
  t.after(() => {
    releaseSearch?.();
    f.close();
  });

  f.say("slow-web", "What's the latest release of SQLite?");
  const turn = await f.upstream.inbox.until(() => f.responses()[0], "tool request");
  const fc = {
    id: "fc-slow",
    type: "function_call",
    status: "completed",
    call_id: "call-slow",
    name: "search_web",
    arguments: JSON.stringify({ query: "latest SQLite release" }),
  };
  f.send({ type: "response.created", response: { id: "r-slow", metadata: turn.response.metadata } });
  f.send({ type: "response.done", response: { id: "r-slow", status: "completed", metadata: turn.response.metadata, output: [fc] } });
  await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "thinking" ? true : undefined, "thinking during tool");

  f.client.send(JSON.stringify({ type: "end" }));
  await f.inbox.event("ended");
  assert.equal(aborted, true, "closing the call aborts in-flight web search");
  assert.equal(f.responses().length, 1, "no late speech is requested after call ends");
});

test("openAIVoiceWebSearch calls OpenAI Responses web_search safely and refuses credentials", async () => {
  const requests: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
  let status = 200;
  let responseBody: unknown = {
    output: [{
      type: "message",
      content: [{
        type: "output_text",
        text: "Node.js 24 is Active LTS.",
        annotations: [{ type: "url_citation", title: "Node.js", url: "https://nodejs.org/en/about/previous-releases" }],
      }],
    }],
  };
  const search = openAIVoiceWebSearch(() => "sk-fixture-secret-0000000000000000000000", "host-1", {
    endpoint: "https://api.openai.test/v1/responses",
    model: "gpt-5-mini",
    fetch: (async (url, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(url),
        auth: headers.get("authorization"),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify(responseBody), { status, headers: { "content-type": "application/json" } });
    }) as typeof globalThis.fetch,
  });

  const ok = await search("latest Node.js LTS");
  assert.deepEqual(ok, {
    ok: true,
    text: "Node.js 24 is Active LTS.",
    sources: [{ title: "Node.js", url: "https://nodejs.org/en/about/previous-releases" }],
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, "https://api.openai.test/v1/responses");
  assert.equal(requests[0]!.auth, "Bearer sk-fixture-secret-0000000000000000000000");
  assert.deepEqual(requests[0]!.body.tools, [{ type: "web_search" }]);
  assert.equal(requests[0]!.body.store, false);
  assert.deepEqual(requests[0]!.body.reasoning, { effort: "low" });

  const blocked = await search("my key is sk-proj-1234567890abcdefghijklmnop");
  assert.equal(blocked.ok, false);
  assert.equal(requests.length, 1, "suspected credentials are never sent to web search");

  status = 403;
  const denied = await search("current weather in Phoenix");
  assert.equal(denied.ok, false);
  assert.doesNotMatch(JSON.stringify(denied), /sk-fixture-secret/, "errors never leak the API key");
});

test("Realtime preserves the marin voice preset, acknowledges slow Main requests, and keeps longer in-call memory", async (t) => {
  const f = await openFixture({ acknowledgeMs: 120 });
  t.after(f.close);

  const setup = await f.upstream.inbox.event("session.update");
  assert.equal(
    (setup.session as { audio?: { output?: { voice?: string } } }).audio?.output?.voice,
    "marin",
    "Realtime keeps the v2.3.1 marin voice preset",
  );

  // A slow Main request (not just externalLookupQuestion) gets one brief acknowledgement without delaying the answer.
  f.say("slow-main", "Check the build.");
  const [, workId] = await f.inbox.until(() => f.submits[0], "Main submission");
  f.setReply(`main-${workId}`, { status: "running", messages: [] });
  const ack = await f.upstream.inbox.until(() => f.responses()[0], "slow Main acknowledgement");
  assert.equal(ack.response.input[0].content[0].text, "Let me take a look.");
  f.send({ type: "response.created", response: { id: "r-ack", metadata: ack.response.metadata } });
  f.send({ type: "response.output_audio.delta", response_id: "r-ack", delta: Buffer.alloc(480, 1).toString("base64") });
  f.send({ type: "response.done", response: { id: "r-ack", status: "completed", metadata: ack.response.metadata } });

  f.setReply(`main-${workId}`, { status: "completed", messages: [{ text: "The build is green.", done: true }] });
  const answer = await f.upstream.inbox.until(() => f.responses()[1], "Main answer after ack");
  f.send({ type: "response.created", response: { id: "r-ans", metadata: answer.response.metadata } });
  f.send({ type: "response.output_audio.delta", response_id: "r-ans", delta: Buffer.alloc(480, 2).toString("base64") });
  f.send({ type: "response.done", response: { id: "r-ans", status: "completed", metadata: answer.response.metadata } });
  await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, "listening after Main answer");

  // Multi-turn call memory retains more than 3 turns and keeps settled cue answers even without audio_transcript.done.
  let responseIndex = 2;
  const finishTurn = async (id: string, transcript: string, spoken?: string) => {
    f.say(id, transcript);
    const req = await f.upstream.inbox.until(() => f.responses()[responseIndex], `response for ${id}`);
    const rid = `r-${responseIndex++}`;
    f.send({ type: "response.created", response: { id: rid, metadata: req.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: rid, delta: Buffer.alloc(480, 3).toString("base64") });
    if (spoken) f.send({ type: "response.output_audio_transcript.done", response_id: rid, transcript: spoken });
    f.send({ type: "response.done", response: { id: rid, status: "completed", metadata: req.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, `settled ${id}`);
    return req;
  };
  await finishTurn("t2", "Do you know today's date?");
  await finishTurn("t3", "What's a good name for a cache?", "PocketCache.");
  await finishTurn("t4", "Give me one more option.", "QuickShelf.");
  const followUp = await finishTurn("t5", "Comparing those to the build result, which fits best?", "QuickShelf fits best.");
  const recent = JSON.parse(followUp.response.input[0].content[0].text).recent as { caller: string; tot?: string }[];
  assert.equal(recent.length, 4, "in-call memory retains more than 3 turns");
  assert.equal(recent[0]!.caller, "Check the build.");
  assert.equal(recent[0]!.tot, "The build is green.", "settled answer preserves spoken update even without transcript.done");
  assert.match(recent[1]!.tot ?? "", /Monday, December 7, 2026/, "settled cue preserves host clock answer");
  assert.match(followUp.response.instructions, /friendly teammate|stock filler|Great question/i);
});

test("ordinary technical questions stay in Realtime instead of leaking to Main chat, while imperative commands still route directly", async (t) => {
  const capabilities = {
    openTasks: true,
    runningWork: true,
    releaseNotes: true,
    projects: true,
    searchWeb: true,
    shareToMain: true,
  };
  const route = (text: string) => routeVoiceTurn(text, {
    directCue: null,
    context: null,
    wallNow: () => Date.parse("2026-12-07T15:00:00Z"),
    timeZone: "America/Phoenix",
    capabilities,
    active: true,
    hasObserve: true,
  });

  for (const question of [
    "How does git merge differ from git rebase?",
    "What does HTTP 429 status mean?",
    "How do push notifications work on iOS?",
    "Should I install Postgres or SQLite for a prototype?",
    "Why would a server restart clear in-memory state?",
    "What is a commit hash in Git?",
    "How do you check the logs in systemd?",
    "Can you explain blue-green deploy versus canary?",
    "When should you delete an index in Postgres?",
  ]) {
    assert.deepEqual(route(question), { kind: "voice_agent" }, `expected Realtime conversation for: ${question}`);
  }

  for (const command of [
    "Deploy it",
    "Ship it",
    "Check the Calendar build.",
    "Wait, check the logs before the next build.",
    "and run the tests",
    "Did the build pass?",
    "What is the status?",
  ]) {
    assert.equal(route(command).kind, "main_chat", `expected direct Main route for: ${command}`);
  }

  // Tool latency records actual end-to-end tool execution time rather than 0 ms before the tool ran.
  let clock = 1000;
  const f = await openFixture({
    searchWeb: async () => {
      clock += 320;
      return { ok: true, text: "Node.js 24 is Active LTS.", sources: [] };
    },
  });
  t.after(f.close);
  f.say("git-q", "How does git merge differ from git rebase?");
  const direct = await f.upstream.inbox.until(() => f.responses()[0], "in-call technical answer");
  assert.equal(direct.response.tool_choice, "auto");
  assert.deepEqual(f.submits, [], "technical conceptual question creates zero Main chat turns");
  f.send({ type: "response.created", response: { id: "r-git", metadata: direct.response.metadata } });
  f.send({ type: "response.output_audio.delta", response_id: "r-git", delta: Buffer.alloc(480, 1).toString("base64") });
  f.send({ type: "response.output_audio_transcript.done", response_id: "r-git", transcript: "Merge preserves branch history while rebase replays commits linearly." });
  f.send({ type: "response.done", response: { id: "r-git", status: "completed", metadata: direct.response.metadata } });
  await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, "settled git answer");
  assert.equal(f.latencies[0]?.kind, "conversation");

  // Also verify tool-call latency measures through tool completion (answerMs >= tool duration).
  const beforeSearch = performance.now();
  f.say("tool-lat", "What's the latest Node.js LTS release?");
  const firstTurn = await f.upstream.inbox.until(() => f.responses()[1], "tool decision");
  const fc = {
    id: "fc-lat",
    type: "function_call",
    status: "completed",
    call_id: "call-lat",
    name: "search_web",
    arguments: JSON.stringify({ query: "latest Node.js LTS" }),
  };
  await new Promise((resolve) => setTimeout(resolve, 40));
  f.send({ type: "response.created", response: { id: "r-fc", metadata: firstTurn.response.metadata } });
  f.send({ type: "response.done", response: { id: "r-fc", status: "completed", metadata: firstTurn.response.metadata, output: [fc] } });
  const spokenTool = await f.upstream.inbox.until(() => f.responses()[2], "tool synthesis");
  f.send({ type: "response.created", response: { id: "r-spoken", metadata: spokenTool.response.metadata } });
  f.send({ type: "response.output_audio.delta", response_id: "r-spoken", delta: Buffer.alloc(480, 2).toString("base64") });
  f.send({ type: "response.done", response: { id: "r-spoken", status: "completed", metadata: spokenTool.response.metadata } });
  await f.inbox.until(() => f.latencies.length >= 2 ? true : undefined, "tool latency recorded");
  assert.equal(f.latencies[1]?.kind, "tool");
  assert.ok(f.latencies[1]!.answerMs >= 35, `expected tool answerMs >= 35ms (elapsed ${Math.round(performance.now() - beforeSearch)}ms), got ${f.latencies[1]!.answerMs}`);
});
