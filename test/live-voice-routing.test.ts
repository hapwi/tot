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
import { exactReleaseQuestion, routeVoiceTurn, voiceRealtimeTools, type VoiceToolCapabilities } from "../src/voice/routing.ts";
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
  identity?: { assistant: string; caller: string | null };
  context?: VoiceChat["context"];
  wallNow?: () => number;
  timeZone?: string;
  acknowledgeMs?: number;
  searchWeb?: VoiceChat["searchWeb"];
  releaseNotes?: VoiceChat["releaseNotes"];
  projectUpdate?: VoiceChat["projectUpdate"];
  weatherLocation?: VoiceChat["weatherLocation"];
  shippedUpdate?: VoiceChat["shippedUpdate"];
  recognizesReleaseProject?: VoiceChat["recognizesReleaseProject"];
  listProjects?: VoiceChat["listProjects"];
  projectRequest?: VoiceChat["projectRequest"];
  projectDelegate?: VoiceChat["projectDelegate"];
  runningWork?: VoiceChat["runningWork"];
  openTasks?: VoiceChat["openTasks"];
  recallMemory?: VoiceChat["recallMemory"];
  rememberFact?: VoiceChat["rememberFact"];
  readProjectFile?: VoiceChat["readProjectFile"];
  listPullRequests?: VoiceChat["listPullRequests"];
  listRoutines?: VoiceChat["listRoutines"];
  manageRoutine?: VoiceChat["manageRoutine"];
  listPersonas?: VoiceChat["listPersonas"];
  delegatePersona?: VoiceChat["delegatePersona"];
  usageLimits?: VoiceChat["usageLimits"];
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
    context: options.context ?? {
      project: { name: "Calendar", repositoryPath: "/fixtures/calendar" },
      standingRules: "Keep voice answers brief.",
      openTasks: { observedAt: "2026-12-07T12:00:00Z", titles: ["Fix date picker"], total: 1 },
    },
    openTasks: options.openTasks ?? (async () => "I found 1 open task in Calendar. Fix date picker."),
    runningWork: options.runningWork ?? (async (project) =>
      project ? `One project thread is running in ${project}.` : "There’s no project work running right now."),
    releaseNotes: options.releaseNotes ?? (async (version) =>
      version === "2.4.0" ? "Tot 2.4.0 switches Live Voice to OpenAI Realtime."
        : version === "latest" ? "Tot 2.5.1, from its published GitHub release notes. Live Voice keeps tool context." : null),
    projectUpdate: options.projectUpdate,
    weatherLocation: options.weatherLocation,
    shippedUpdate: options.shippedUpdate,
    recognizesReleaseProject: options.recognizesReleaseProject,
    searchWeb: options.searchWeb,
    listProjects: options.listProjects,
    projectRequest: options.projectRequest,
    projectDelegate: options.projectDelegate,
    recallMemory: options.recallMemory,
    rememberFact: options.rememberFact,
    readProjectFile: options.readProjectFile,
    listPullRequests: options.listPullRequests,
    listRoutines: options.listRoutines,
    manageRoutine: options.manageRoutine,
    listPersonas: options.listPersonas,
    delegatePersona: options.delegatePersona,
    usageLimits: options.usageLimits,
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
      identity: options.identity ?? { assistant: "Tot", caller: "Hap" },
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

test("shipped-update corrections and project switches stay on one read path", async (t) => {
  for (const desktop of [false, true]) {
    const lookups: (string | undefined)[] = [];
    let active: string | undefined;
    const f = await openFixture({
      desktop,
      runningWork() { assert.fail("A release lookup must not ask what work is running."); },
      recognizesReleaseProject: (name) => /^(?:tot|atlas)$/i.test(name),
      async shippedUpdate(project) {
        lookups.push(project);
        active = project ?? active;
        return { ok: true, result: `${active} published its update. ${active?.toLowerCase() === "tot" ? "Thread replay stays live." : "Offline drafts work without a connection."}` };
      },
    });
    t.after(f.close);
    const asks = [
      ["What's the latest update in Tot?", "Tot", /Thread replay stays live/],
      ["No, what was the latest thing that was shipped?", undefined, /Thread replay stays live/],
      ["What about Atlas?", "Atlas", /Offline drafts work without a connection/],
      ["What's the latest update for Tot?", "Tot", /Thread replay stays live/],
      ["Atlas.", "Atlas", /Offline drafts work without a connection/],
    ] as const;
    for (const [i, [question, project, expected]] of asks.entries()) {
      const id = `shipped-${i}`;
      f.say(id, question);
      const response = await f.upstream.inbox.until(() => f.responses()[i], question);
      const result = response.response.input[0].content[0].text;
      assert.match(result, expected);
      assert.equal(lookups[i]?.toLowerCase(), project?.toLowerCase());
      const metadata = response.response.metadata;
      f.send({ type: "response.created", response: { id, metadata } });
      f.send({ type: "response.output_audio.delta", response_id: id, delta: Buffer.alloc(480, 1).toString("base64") });
      f.send({ type: "response.output_audio_transcript.done", response_id: id, transcript: result });
      f.send({ type: "response.done", response: { id, status: "completed", metadata } });
      await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, id);
    }
    assert.equal(lookups.length, asks.length);
    assert.deepEqual(f.submits, []);
  }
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
  f.say("latest", "What's the latest Tot release?");
  const release = "Tot 2.5.1, from its published GitHub release notes. Live Voice keeps tool context.";
  const latest = await finishSpeech(5, release);
  assert.equal(latest.response.tool_choice, "none");
  assert.equal(latest.response.input[0].content[0].text, release);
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
    assert.equal(spokenSearch.response.tool_choice, "auto");
    assert.deepEqual(spokenSearch.response.reasoning, { effort: "minimal" });
    const output = spokenSearch.response.input.find((item: { type: string }) => item.type === "function_call_output");
    assert.equal(output?.call_id, "call-search-1");
    assert.equal(JSON.parse(output.output).result, "Node.js 24 is the current active LTS release.");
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

test("VoiceCall supports bounded multi-round tools, live caller memory updates, and honest Tot identity boundaries", async (t) => {
  const fullCapabilities: VoiceToolCapabilities = {
    openTasks: true,
    runningWork: true,
    releaseNotes: true,
    projects: true,
    searchWeb: true,
    shareToMain: true,
    memory: true,
    rememberFact: true,
    projectFiles: true,
    pullRequests: true,
    routines: true,
    manageRoutines: true,
    personas: true,
    delegatePersona: true,
    usageLimits: true,
  };
  const route = (text: string) => routeVoiceTurn(text, {
    directCue: null,
    context: null,
    wallNow: () => Date.parse("2026-12-07T15:00:00Z"),
    timeZone: "America/Phoenix",
    capabilities: fullCapabilities,
    active: true,
    hasObserve: true,
  });

  // Main chat is the call's own chat area: reading it and posting into it stay in voice.
  const withMainChat = (text: string) => routeVoiceTurn(text, {
    directCue: null, context: null, wallNow: () => Date.parse("2026-12-07T15:00:00Z"), timeZone: "America/Phoenix",
    capabilities: { ...fullCapabilities, readMainChat: true, postToMain: true }, active: true, hasObserve: true,
  });
  for (const text of ["Check the main chat", "What's in the chat?", "Did you see what I just sent?",
    "What did I paste in the chat?", "Put the deploy steps in the chat", "Post the link into main chat please"])
    assert.deepEqual(withMainChat(text), { kind: "voice_agent" }, `expected voice to handle: ${text}`);
  assert.deepEqual(withMainChat("Put that in the chat"), { kind: "share_to_main" });
  assert.equal(withMainChat("Ask main Tot to deploy it").kind, "main_chat");
  assert.equal(route("Check the main chat").kind, "main_chat", "without the tools, Main still handles it");
  const tools = voiceRealtimeTools({ ...fullCapabilities, readMainChat: true, postToMain: true }).map((tool) => tool.name);
  assert.ok(tools.includes("read_main_chat") && tools.includes("post_to_main_chat"));

  // With memory + web search + PR + file tools enabled, read-only queries stay in voice_agent.
  assert.deepEqual(route("What's the weather?"), { kind: "voice_agent" });
  assert.deepEqual(route("Check open PRs"), { kind: "voice_agent" });
  assert.deepEqual(route("Read the README file"), { kind: "voice_agent" });
  // Execution, editing, review, and browser commands still stay on Main.
  for (const command of ["Edit the README file", "Review the PR", "Open the browser", "Deploy it", "Check the build"]) {
    assert.equal(route(command).kind, "main_chat", `expected main_chat for: ${command}`);
  }

  let rememberedLocation = "Denver, CO";
  let savedName: string | null = null;
  const searchQueries: string[] = [];
  const routineCalls: unknown[] = [];
  const personaDelegations: { persona: string; text: string; id: string }[] = [];

  for (const platform of ["desktop", "ios"] as const) {
    searchQueries.length = 0;
    routineCalls.length = 0;
    personaDelegations.length = 0;
    savedName = null;

    const f = await openFixture({
      identity: { assistant: "Tot", caller: null },
      recallMemory: async ({ query }) => ({
        ok: true,
        result: JSON.stringify({ facts: [{ key: "weather.location", value: rememberedLocation }], query }),
      }),
      rememberFact: async (input) => {
        if (input.key === "owner.name" && input.value) savedName = input.value;
        return { ok: true, result: `Saved memory ${input.key}.`, callerName: savedName };
      },
      searchWeb: async (query) => {
        searchQueries.push(query);
        return { ok: true, text: "64°F and sunny in Denver, CO.", sources: [] };
      },
      manageRoutine: async (input) => {
        routineCalls.push(input);
        return { ok: true, result: JSON.stringify({ action: input.action, title: input.title ?? "Morning briefing", enabled: false }) };
      },
      delegatePersona: async (persona, callerText, id) => {
        personaDelegations.push({ persona, text: callerText, id });
        f.setReply(`persona-${id}`, {
          status: "waiting_for_workers",
          messages: [],
          handoffs: [{ id: `persona-msg-${id}`, bot: persona, result: null }],
        });
        return { id: `persona-${id}` };
      },
      listPullRequests: async () => ({ ok: true, result: JSON.stringify({ count: 1, entries: [{ number: 1797, title: "Voice routing" }] }) }),
      readProjectFile: async () => ({ ok: true, result: JSON.stringify({ path: "README.md", text: "# Tot" }) }),
      listRoutines: async () => ({ ok: true, result: JSON.stringify({ total: 1, routines: [{ id: "r-1", title: "Morning briefing" }] }) }),
      listPersonas: async () => ({ ok: true, result: JSON.stringify({ total: 1, personas: [{ id: "coach", name: "Coach" }] }) }),
      usageLimits: async () => ({ ok: true, result: JSON.stringify({ limits: [] }) }),
    });
    t.after(f.close);
    if (platform === "desktop") f.client.send(JSON.stringify({ type: "desktop-barge" }));

    // Multi-round turn: "What's the weather?" -> recall_memory -> search_web -> spoken reply (zero Main turns).
    f.say("w-1", "What's the weather?");
    const first = await f.upstream.inbox.until(() => f.responses()[0], `${platform} weather round 1`);
    const instructions = String(first.response.instructions);
    assert.match(instructions, /voice version of Tot/i);
    assert.match(instructions, /never claim unlimited access/i);
    const toolNames = (first.response.tools as { name: string }[]).map((tool) => tool.name);
    for (const expected of [
      "recall_memory",
      "remember_fact",
      "list_pull_requests",
      "read_project_file",
      "list_routines",
      "manage_routine",
      "list_personas",
      "send_to_persona",
      "get_usage_limits",
    ]) {
      assert.ok(toolNames.includes(expected), `${platform} exposes ${expected}`);
    }
    const recallCall = {
      id: "fc-recall",
      type: "function_call",
      status: "completed",
      call_id: "call-recall",
      name: "recall_memory",
      arguments: JSON.stringify({ query: "weather.location" }),
    };
    f.send({ type: "response.created", response: { id: "r-w1", metadata: first.response.metadata } });
    f.send({ type: "response.done", response: { id: "r-w1", status: "completed", metadata: first.response.metadata, output: [recallCall] } });

    const second = await f.upstream.inbox.until(() => f.responses()[1], `${platform} weather round 2`);
    assert.ok(Array.isArray(second.response.tools), "round 2 still allows follow-up tool call");
    const searchCall = {
      id: "fc-search",
      type: "function_call",
      status: "completed",
      call_id: "call-search",
      name: "search_web",
      arguments: JSON.stringify({ query: "current weather in Denver, CO" }),
    };
    f.send({ type: "response.created", response: { id: "r-w2", metadata: second.response.metadata } });
    f.send({ type: "response.done", response: { id: "r-w2", status: "completed", metadata: second.response.metadata, output: [searchCall] } });

    const third = await f.upstream.inbox.until(() => f.responses()[2], `${platform} weather spoken synthesis`);
    assert.deepEqual(searchQueries, ["current weather in Denver, CO"]);
    assert.match(JSON.stringify(third.response.input), /64°F and sunny/);
    f.send({ type: "response.created", response: { id: "r-w3", metadata: third.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "r-w3", delta: Buffer.alloc(480, 1).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "r-w3", transcript: "It's 64 degrees and sunny in Denver." });
    f.send({ type: "response.done", response: { id: "r-w3", status: "completed", metadata: third.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, `${platform} settled weather`);

    // remember_fact refreshes callerName live for subsequent turns in the same call.
    f.say("name-1", "My name is Alex.");
    const nameReq = await f.upstream.inbox.until(() => f.responses()[3], `${platform} name save turn`);
    const saveNameCall = {
      id: "fc-name",
      type: "function_call",
      status: "completed",
      call_id: "call-name",
      name: "remember_fact",
      arguments: JSON.stringify({ key: "owner.name", category: "profile", value: "Alex", evidence: "My name is Alex." }),
    };
    f.send({ type: "response.created", response: { id: "r-n1", metadata: nameReq.response.metadata } });
    f.send({ type: "response.done", response: { id: "r-n1", status: "completed", metadata: nameReq.response.metadata, output: [saveNameCall] } });
    const nameSpoken = await f.upstream.inbox.until(() => f.responses()[4], `${platform} name confirmation`);
    assert.match(String(nameSpoken.response.instructions), /The caller's saved name is "Alex"/);
    f.send({ type: "response.created", response: { id: "r-n2", metadata: nameSpoken.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "r-n2", delta: Buffer.alloc(480, 2).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "r-n2", transcript: "Got it, Alex." });
    f.send({ type: "response.done", response: { id: "r-n2", status: "completed", metadata: nameSpoken.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, `${platform} settled name`);

    // Routine mutation enforces at most one routine change per spoken turn; persona delegation forwards verbatim speech once,
    // keeps the call free for ordinary conversation, and speaks the actual settled persona result back once.
    f.say("act-1", "Pause Morning briefing and ask Coach for today's plan.");
    const actReq = await f.upstream.inbox.until(() => f.responses()[5], `${platform} routine and persona turn`);
    const calls = [
      { id: "fc-r1", type: "function_call", status: "completed", call_id: "call-r1", name: "manage_routine",
        arguments: JSON.stringify({ action: "pause", title: "Morning briefing", evidence: "Pause Morning briefing" }) },
      { id: "fc-r2", type: "function_call", status: "completed", call_id: "call-r2", name: "manage_routine",
        arguments: JSON.stringify({ action: "pause", title: "Evening wrap", evidence: "Pause Morning briefing" }) },
      { id: "fc-p1", type: "function_call", status: "completed", call_id: "call-p1", name: "send_to_persona",
        arguments: JSON.stringify({ persona: "Coach", request: "reworded prompt" }) },
      { id: "fc-p2", type: "function_call", status: "completed", call_id: "call-p2", name: "send_to_persona",
        arguments: JSON.stringify({ persona: "Coach", request: "duplicate" }) },
    ];
    f.send({ type: "response.created", response: { id: "r-a1", metadata: actReq.response.metadata } });
    f.send({ type: "response.done", response: { id: "r-a1", status: "completed", metadata: actReq.response.metadata, output: calls } });
    const personaAck = await f.upstream.inbox.until(() => f.responses()[6], `${platform} persona pending ack`);
    assert.equal(routineCalls.length, 1, "at most one routine mutation runs per spoken turn");
    assert.equal(personaDelegations.length, 1, "at most one persona delegation runs per spoken turn");
    assert.equal(personaDelegations[0]!.text, "Pause Morning briefing and ask Coach for today's plan.", "forwards verbatim caller text");
    assert.match(JSON.stringify(personaAck.response.input), /I sent that to Coach/);
    f.send({ type: "response.created", response: { id: "r-ack", metadata: personaAck.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "r-ack", delta: Buffer.alloc(480, 3).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "r-ack", transcript: "I sent that to Coach. Its result is still pending." });
    f.send({ type: "response.done", response: { id: "r-ack", status: "completed", metadata: personaAck.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, `${platform} listening after persona ack`);

    // While Coach works, ordinary conversation stays in the call without blocking.
    f.say("chat-mid", "Quick check, what is 12 times 8?");
    const midChat = await f.upstream.inbox.until(() => f.responses()[7], `${platform} in-call chat while persona works`);
    assert.equal(midChat.response.tool_choice, "auto");
    f.send({ type: "response.created", response: { id: "r-mid", metadata: midChat.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "r-mid", delta: Buffer.alloc(480, 4).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "r-mid", transcript: "Ninety-six." });
    f.send({ type: "response.done", response: { id: "r-mid", status: "completed", metadata: midChat.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, `${platform} settled mid-call chat`);

    // Coach settles and Live Voice speaks Coach's actual reply back once.
    const personaTurnId = personaDelegations[0]!.id;
    f.setReply(`persona-${personaTurnId}`, {
      status: "waiting_for_workers",
      messages: [],
      handoffs: [{ id: `persona-msg-${personaTurnId}`, bot: "Coach", result: "Ship the auth fix first, then review PR 42." }],
    });
    const personaResult = await f.upstream.inbox.until(() => f.responses()[8], `${platform} spoken persona result`);
    assert.match(JSON.stringify(personaResult.response.input), /Ship the auth fix first, then review PR 42/);
    f.send({ type: "response.created", response: { id: "r-pres", metadata: personaResult.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "r-pres", delta: Buffer.alloc(480, 5).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "r-pres", transcript: "Coach says ship the auth fix first, then review PR 42." });
    f.send({ type: "response.done", response: { id: "r-pres", status: "completed", metadata: personaResult.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, `${platform} settled persona readback`);
    assert.equal(f.responses().length, 9, `${platform} speaks persona result exactly once`);
    assert.deepEqual(f.submits, [], `${platform} completed all supported voice tools and persona readback with zero Main chat turns`);
  }
});

test("Realtime multi-turn tool and follow-up calls preserve context, avoid filler/re-intro loops, and coalesce split turns on desktop and iPhone", async (t) => {
  for (const desktop of [false, true]) {
    const label = desktop ? "Rune desktop" : "iPhone";
    const listProjectCalls: { query?: string; offset?: number; limit?: number }[] = [];
    const prCalls: { project?: string; state?: string; limit?: number }[] = [];
    const f = await openFixture({
      desktop,
      acknowledgeMs: 150,
      identity: { assistant: "Tot", caller: "Alex" },
      context: { project: null, standingRules: "Be direct and skip greetings.", openTasks: null },
      listProjects: async (input) => {
        listProjectCalls.push(input);
        await new Promise((resolve) => setTimeout(resolve, 70));
        return {
          ok: true,
          result: JSON.stringify({
            total: 26,
            matched: 1,
            offset: input.offset ?? 0,
            returned: 1,
            hasMore: false,
            projects: [{ name: "alpha-0002", folder: "alpha-0002" }],
          }),
        };
      },
      listPullRequests: async (input) => {
        prCalls.push(input);
        return {
          ok: true,
          result: JSON.stringify({
            project: input.project ?? "alpha-0002",
            count: 1,
            entries: [{ project: "alpha-0002", number: 96, title: "Admin v2", state: "merged", mergedAt: "2026-12-01T18:00:00Z" }],
            complete: true,
          }),
        };
      },
      openTasks: async (project) => project === "alpha-0002"
        ? "Nothing else is open on alpha-0002."
        : "One work item is open in Beta.",
    });
    t.after(f.close);

    f.say("t1", "Do you see the Alpha project?");
    const r0 = await f.upstream.inbox.until(() => f.responses()[0], `${label} turn 1 converse`);
    assert.doesNotMatch(String(r0.response.instructions), /Active project and repository path are unknown/i);
    assert.match(String(r0.response.instructions), /re-?introduce|never introduce/i);
    assert.match(String(r0.response.instructions), /without.*preamble|no spoken preamble|tool call directly/i);
    const listProjectsTool = (r0.response.tools as { name: string; parameters: { properties: Record<string, unknown> } }[])
      .find((tool) => tool.name === "list_projects");
    assert.ok(listProjectsTool?.parameters.properties.query, `${label} list_projects exposes query filter`);
    assert.ok(listProjectsTool?.parameters.properties.offset, `${label} list_projects exposes pagination offset`);

    const fcList1 = {
      id: "fc-list-1",
      type: "function_call",
      status: "completed",
      call_id: "call-list-1",
      name: "list_projects",
      arguments: JSON.stringify({ query: "alpha" }),
    };
    f.send({ type: "response.created", response: { id: "resp-0", metadata: r0.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "resp-0", delta: Buffer.alloc(480, 1).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "resp-0", transcript: "Let me check the registry." });
    f.send({ type: "response.done", response: { id: "resp-0", status: "completed", metadata: r0.response.metadata, output: [fcList1] } });

    const r1 = await f.upstream.inbox.until(() => f.responses()[1], `${label} turn 1 tool synthesis`);
    assert.equal(f.responses().length, 2, `${label} emits no duplicate host filler after model tool preamble`);
    assert.deepEqual(listProjectCalls, [{ query: "alpha", offset: undefined, limit: undefined }]);
    assert.equal(f.inbox.items.some((item) => item.binary), false, "the tool preamble was not spoken");
    assert.match(String(r1.response.instructions), /re-?introduce|never introduce/i, `${label} tool synthesis keeps no-reintro rule`);
    assert.match(String(r1.response.instructions), /caller'?s name/i, `${label} tool synthesis keeps no-repeated-name rule`);
    const synthPayload = JSON.parse(r1.response.input[0].content[0].text);
    assert.equal(synthPayload.standingRules, "Be direct and skip greetings.", `${label} tool synthesis retains standingRules`);
    assert.deepEqual(r1.response.input[1], {
      type: "function_call", name: "list_projects", call_id: "call-list-1", arguments: '{"query":"alpha"}',
    });
    assert.equal(r1.response.input[2].type, "function_call_output");
    assert.equal(r1.response.input[2].call_id, "call-list-1");
    assert.deepEqual(JSON.parse(JSON.parse(r1.response.input[2].output).result).projects,
      [{ name: "alpha-0002", folder: "alpha-0002" }]);

    const fcListDup = { ...fcList1, id: "fc-list-2", call_id: "call-list-2" };
    f.send({ type: "response.created", response: { id: "resp-1", metadata: r1.response.metadata } });
    f.send({ type: "response.done", response: { id: "resp-1", status: "completed", metadata: r1.response.metadata, output: [fcListDup] } });

    const r2 = await f.upstream.inbox.until(() => f.responses()[2], `${label} forced final synthesis after duplicate tool call`);
    assert.equal(listProjectCalls.length, 1, `${label} duplicate identical read-only tool call is not re-executed`);
    assert.equal(r2.response.tool_choice, "none", `${label} forces spoken answer instead of looping`);
    f.send({ type: "response.created", response: { id: "resp-2", metadata: r2.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "resp-2", delta: Buffer.alloc(480, 2).toString("base64") });
    f.send({
      type: "response.done",
      response: {
        id: "resp-2",
        status: "completed",
        metadata: r2.response.metadata,
        output: [{ type: "message", content: [{ type: "output_audio", transcript: "Yes, alpha-0002 is registered." }] }],
      },
    });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, `${label} settled turn 1`);

    f.send({ type: "input_audio_buffer.speech_started", item_id: "split-1" });
    f.send({ type: "input_audio_buffer.speech_stopped", item_id: "split-1" });
    f.send({ type: "input_audio_buffer.committed", item_id: "split-1" });
    f.send({ type: "input_audio_buffer.speech_started", item_id: "split-2" });
    f.send({ type: "conversation.item.input_audio_transcription.completed", item_id: "split-1", transcript: "What was the latest merged on alpha" });
    f.send({ type: "input_audio_buffer.speech_stopped", item_id: "split-2" });
    f.send({ type: "input_audio_buffer.committed", item_id: "split-2" });
    f.send({ type: "conversation.item.input_audio_transcription.completed", item_id: "split-2", transcript: "zero zero zero two?" });

    const r3 = await f.upstream.inbox.until(() => f.responses()[3], `${label} coalesced split turn`);
    const payload3 = JSON.parse(r3.response.input[0].content[0].text);
    assert.equal(payload3.request, "What was the latest merged on alpha zero zero zero two?");
    assert.equal(payload3.recent.at(-1).tot, "Yes, alpha-0002 is registered.", `${label} preamble never polluted recent.tot`);
    assert.deepEqual(payload3.recent.at(-1).projects, ["alpha-0002"], `${label} verified project survives in recent context`);

    const fcPr = {
      id: "fc-pr-1",
      type: "function_call",
      status: "completed",
      call_id: "call-pr-1",
      name: "list_pull_requests",
      arguments: JSON.stringify({ project: "alpha-0002", state: "merged", limit: 5 }),
    };
    f.send({ type: "response.created", response: { id: "resp-3", metadata: r3.response.metadata } });
    f.send({ type: "response.done", response: { id: "resp-3", status: "completed", metadata: r3.response.metadata, output: [fcPr] } });
    const r4 = await f.upstream.inbox.until(() => f.responses()[4], `${label} coalesced PR answer`);
    assert.deepEqual(prCalls, [{ project: "alpha-0002", state: "merged", mergedSince: undefined, limit: 5 }]);
    f.send({ type: "response.created", response: { id: "resp-4", metadata: r4.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "resp-4", delta: Buffer.alloc(480, 3).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "resp-4", transcript: "PR 96, Admin v2, merged December 1." });
    f.send({ type: "response.done", response: { id: "resp-4", status: "completed", metadata: r4.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((e) => e.type === "state").at(-1)?.phase === "listening" ? true : undefined, `${label} settled coalesced turn`);
    assert.equal(f.responses().length, 5, `${label} split utterance produces exactly one answer with no duplicate reply`);

    f.say("t3", "What's still open?");
    const r5 = await f.upstream.inbox.until(() => f.responses()[5], `${label} interruptible conversation turn`);
    f.send({ type: "response.created", response: { id: "resp-5", metadata: r5.response.metadata } });
    f.send({ type: "response.done", response: { id: "resp-5", status: "completed", metadata: r5.response.metadata, output: [{
      id: "fc-tasks", type: "function_call", call_id: "call-tasks", name: "get_open_tasks",
      arguments: JSON.stringify({ project: "alpha-0002" }),
    }] } });
    const r6 = await f.upstream.inbox.until(() => f.responses()[6], `${label} scoped task answer`);
    assert.equal(JSON.parse(r6.response.input[2].output).result, "Nothing else is open on alpha-0002.");
    f.send({ type: "response.created", response: { id: "resp-6", metadata: r6.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "resp-6", delta: Buffer.alloc(48000, 4).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "resp-6", transcript: "Nothing else is open on alpha-0002." });
    f.send({ type: "response.done", response: { id: "resp-6", status: "completed", metadata: r6.response.metadata } });
    await f.inbox.until(() => f.inbox.items.some((item) => item.binary), `${label} playback audio sent`);
    if (desktop) {
      f.client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
      await f.inbox.event("flush");
      f.say("t4", "Got it, what about beta?");
    } else {
      f.send({ type: "input_audio_buffer.speech_started", item_id: "t4" });
      f.send({ type: "input_audio_buffer.speech_stopped", item_id: "t4" });
      f.send({ type: "input_audio_buffer.committed", item_id: "t4" });
      f.send({ type: "conversation.item.input_audio_transcription.completed", item_id: "t4", transcript: "Got it, what about beta?" });
    }
    const r7 = await f.upstream.inbox.until(() => f.responses()[7], `${label} follow-up after interrupt`);
    const payload6 = JSON.parse(r7.response.input[0].content[0].text);
    assert.equal(payload6.recent.at(-1).tot, undefined, `${label} interrupted playback is not falsely marked spoken`);
    assert.equal(payload6.recent.at(-1).interrupted, true);
    assert.equal(payload6.recent.at(-1).unheard, "Nothing else is open on alpha-0002.", `${label} interrupted conversation retains unheard context`);
  }
});

test("older hosts without a project read retain the Main fallback", async (t) => {
  const live: VoiceToolCapabilities = {
    openTasks: true,
    runningWork: true,
    releaseNotes: true,
    shippedUpdate: true,
    projects: true,
    searchWeb: true,
    shareToMain: true,
    memory: true,
    projectFiles: true,
    pullRequests: true,
  };
  const route = (text: string) => routeVoiceTurn(text, {
    directCue: null,
    context: null,
    wallNow: () => Date.parse("2026-12-07T15:00:00Z"),
    timeZone: "America/Phoenix",
    capabilities: live,
    active: true,
    hasObserve: true,
  });
  assert.deepEqual(route("What was the latest in the Atlas project?"), { kind: "main_chat", lookup: null });
  assert.deepEqual(route("What's the latest in Inventory?"), { kind: "main_chat", lookup: null });
  assert.deepEqual(route("What's the latest update on Inventory?"), { kind: "main_chat", lookup: null });
  assert.deepEqual(route("Give me an update on Inventory."), { kind: "main_chat", lookup: null });
  assert.deepEqual(route("Ask Atlas for the latest update"), { kind: "main_chat", lookup: null });
  for (const question of ["What was shipped last in Atlas?", "What did we last ship for Atlas?", "What did we ship in Atlas last?"])
    assert.deepEqual(route(question), { kind: "shipped_update", projectName: "atlas" });
  assert.deepEqual(route("What's the latest shipped update for Atlas?"), { kind: "shipped_update", projectName: "atlas" });
  assert.deepEqual(route("Ask Atlas to tell me the latest"), { kind: "project_handoff", name: "Atlas" });
  assert.deepEqual(route("How does git merge differ from git rebase?"), { kind: "voice_agent" });
  assert.deepEqual(route("What's the latest Node.js LTS release?"), { kind: "voice_agent" });
  assert.deepEqual(route("What's the weather in Denver?"), { kind: "voice_agent" });
  assert.deepEqual(route("What's the latest in the Denver weather forecast?"), { kind: "voice_agent" });

  for (const desktop of [false, true]) {
    const label = desktop ? "Rune desktop" : "iPhone";
    let shipped = 0;
    const f = await openFixture({
      desktop,
      acknowledgeMs: 30,
      shippedUpdate: async () => {
        shipped += 1;
        return { ok: true, result: "voice release read" };
      },
      listProjects: async () => ({ ok: true, result: JSON.stringify({ projects: [{ name: "Atlas" }] }) }),
      projectRequest: async () => ({ answer: "direct handoff should not run" }),
      searchWeb: async () => ({ ok: true, text: "unused", sources: [] }),
    });
    t.after(f.close);
    const question = desktop ? "Give me an update on Atlas." : "What's the latest update on Atlas?";
    f.say("atlas", question);
    const [request, id] = await f.inbox.until(() => f.submits[0], `${label} Main lookup`);
    assert.equal(request, question);
    assert.equal(shipped, 0, `${label} does not answer a project update from the voice release read`);
    const ack = await f.upstream.inbox.until(() => f.responses()[0], `${label} acknowledgement`);
    assert.equal(ack.response.input[0].content[0].text, "Let me take a look.");
    assert.equal(ack.response.tool_choice, "none");
    f.send({ type: "response.created", response: { id: "ack", metadata: ack.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "ack", delta: Buffer.alloc(480, 1).toString("base64") });
    f.client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
    await f.inbox.event("flush");
    assert.equal(f.submits.length, 1, `${label} interrupting the acknowledgement does not submit again`);
    f.say("chat", "How does git merge differ from git rebase?");
    const chat = await f.upstream.inbox.until(() => f.responses()[1], `${label} ordinary conversation while Main is pending`);
    assert.equal(chat.response.tool_choice, "auto");
    assert.equal(f.submits.length, 1, `${label} ordinary conversation stays on the voice model`);
    assert.match(chat.response.instructions, /interrupt/);
    f.send({ type: "response.created", response: { id: "chat", metadata: chat.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "chat", delta: Buffer.alloc(480, 3).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "chat", transcript: "Merge keeps the branch. Rebase replays the commits." });
    f.send({ type: "response.done", response: { id: "chat", status: "completed", metadata: chat.response.metadata } });

    const result = "The latest verified merge for Atlas adds offline drafts. No published release was verified.";
    f.setReply(`main-${id}`, {
      status: "completed",
      messages: [{ text: result, done: true }],
    });
    const spoken = await f.upstream.inbox.until(() => f.responses()[2], `${label} spoken result`);
    const spokenContext = JSON.parse(spoken.response.input[0].content[0].text);
    assert.equal(spokenContext.request, question);
    assert.equal(spokenContext.update, result);
    f.send({ type: "response.created", response: { id: "result", metadata: spoken.response.metadata } });
    f.send({ type: "response.output_audio.delta", response_id: "result", delta: Buffer.alloc(480, 2).toString("base64") });
    f.send({ type: "response.output_audio_transcript.done", response_id: "result", transcript: result });
    f.send({ type: "response.done", response: { id: "result", status: "completed", metadata: spoken.response.metadata } });
    await f.inbox.until(() => f.inbox.json().filter((event) => event.type === "state").at(-1)?.phase === "listening" ? true : undefined, `${label} listening after result`);

    f.say("nfl", "What's the latest in Inventory?");
    const [nfl] = await f.inbox.until(() => f.submits[1], `${label} second project lookup`);
    assert.equal(nfl, "What's the latest in Inventory?");
    assert.equal(f.submits.length, 2);
    assert.equal(shipped, 0);
  }
});

test("a spoken promise prompts a single in-call retry without starting Main", async (t) => {
  const f = await openFixture({
    desktop: true,
    searchWeb: async () => ({ ok: true, text: "unused", sources: [] }),
    listProjects: async () => ({ ok: true, result: "{\"projects\":[]}" }),
  });
  t.after(f.close);
  const question = "How would you cache a roster?";
  f.say("cache", question);
  const first = await f.upstream.inbox.until(() => f.responses()[0], "voice conversation");
  assert.equal(first.response.tool_choice, "auto");
  const promise = "Got it—I’ll pull the latest published update for that project and then summarize it.";
  f.send({ type: "response.created", response: { id: "promise", metadata: first.response.metadata } });
  f.send({ type: "response.output_audio.delta", response_id: "promise", delta: Buffer.alloc(480, 1).toString("base64") });
  f.send({ type: "response.output_audio_transcript.delta", response_id: "promise", delta: "Got it—I’ll pull" });
  f.send({ type: "response.output_audio_transcript.done", response_id: "promise", transcript: promise });
  f.send({ type: "response.done", response: {
    id: "promise",
    status: "completed",
    metadata: first.response.metadata,
    output: [{ type: "message", content: [{ transcript: promise }] }],
  } });
  const retry = await f.upstream.inbox.until(() => f.responses()[1], "voice retries locally");
  assert.match(retry.response.instructions, /Answer directly now/);
  assert.equal(f.submits.length, 0);
  assert.equal(f.inbox.items.some((item) => item.binary), false, "the fallback promise was not played");
  f.send({ type: "response.done", response: {
    id: "promise",
    status: "completed",
    metadata: first.response.metadata,
    output: [{ type: "message", content: [{ transcript: promise }] }],
  } });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(f.responses().length, 2);
  assert.equal(f.submits.length, 0);
});

test("interrupting partial conversational speech does not authorize a Main handoff", async (t) => {
  const f = await openFixture({ desktop: true });
  t.after(f.close);
  f.say("discussion", "How would you organize the notes?");
  const first = await f.upstream.inbox.until(() => f.responses()[0], "voice conversation");
  f.send({ type: "response.created", response: { id: "partial", metadata: first.response.metadata } });
  f.send({ type: "response.output_audio_transcript.delta", response_id: "partial", delta: "I'll pull" });
  f.client.send(JSON.stringify({ type: "interrupt", by: "speech" }));
  await f.inbox.event("flush");
  f.send({ type: "response.done", response: {
    id: "partial", status: "cancelled", metadata: first.response.metadata,
    output: [{ type: "message", content: [{ transcript: "I'll pull the latest update." }] }],
  } });
  f.say("follow-up", "How does Git rebase work?");
  await f.upstream.inbox.until(() => f.responses()[1], "next conversation");
  assert.deepEqual(f.submits, []);
});

test("voice reads a project report, clarifies the last spoken answer and checks weather without Main", async (t) => {
  for (const desktop of [true, false]) {
    const reads: string[] = [];
    const queries: string[] = [];
    const f = await openFixture({
      desktop,
      projectUpdate: async (name) => {
        reads.push(name);
        return { ok: true, result: JSON.stringify({ project: "builtbypete", latestReport: "Downloads restored." }) };
      },
      weatherLocation: () => "Denver, CO",
      searchWeb: async (query) => {
        queries.push(query);
        return { ok: true, text: "Clear in Denver.", sources: [] };
      },
    });
    t.after(f.close);
    const finish = async (index: number, spoken: string) => {
      const { response } = await f.upstream.inbox.until(() => f.responses()[index], "voice response");
      const id = `speech-${index}`;
      f.send({ type: "response.created", response: { id, metadata: response.metadata } });
      f.send({ type: "response.output_audio.delta", response_id: id, delta: Buffer.alloc(480, 1).toString("base64") });
      f.send({ type: "response.output_audio_transcript.done", response_id: id, transcript: spoken });
      f.send({ type: "response.done", response: { id, status: "completed", metadata: response.metadata } });
      await f.inbox.until(() => f.observed.find((x) => x.tot === spoken), "settled voice answer");
      return response;
    };
    f.say("project", "What was the latest in the Built by Pete project?");
    const spoken = "Built by Pete restored downloads. Cleanup is pending.";
    const answer = await finish(0, spoken);
    assert.deepEqual(reads, ["the built by pete project"]);
    assert.equal(answer.input[1].name, "get_project_update");
    f.say("clarify", "Wait, what?");
    const clarification = await finish(1, "The downloads are back. Cleanup is still pending.");
    assert.equal(JSON.parse(clarification.input[0].content[0].text).previousReply, spoken);
    assert.deepEqual(clarification.input[1], { type: "item_reference", id: "clarify" });
    assert.equal(clarification.tool_choice, "none");
    f.say("weather", "What's the weather?");
    const weather = await finish(2, "Clear in Denver.");
    assert.equal(weather.input[1].name, "search_web");
    assert.match(queries[0]!, /Denver, CO/);
    f.say("other", "How is the weather in Seattle tomorrow?");
    await f.upstream.inbox.until(() => f.responses()[3], "named weather lookup");
    assert.match(queries[1]!, /Seattle tomorrow/);
    assert.equal(f.submits.length, 0);
  }
});

test("voice research can recover a denied public search without sharing secrets or aborted queries", async () => {
  const requests: string[] = [];
  const search = openAIVoiceWebSearch(() => "fixture", "test", {
    fetch: async () => new Response(null, { status: 403 }),
    research: async (query) => {
      requests.push(query);
      return { answer: "Clear.", sources: ["https://weather.gov/"] };
    },
  });
  assert.equal((await search("Weather in Denver")).ok, true);
  assert.equal((await search("password: sensitive")).ok, false);
  assert.equal((await search("Weather in London", AbortSignal.abort())).ok, false);
  assert.deepEqual(requests, ["Weather in Denver"]);
});

test("voice asks the project lead for a read-only briefing when there is no report", async (t) => {
  const requests: string[] = [];
  const f = await openFixture({
    projectUpdate: async () => ({ ok: true, result: JSON.stringify({ project: "Calendar", needsBriefing: true }) }),
    async projectDelegate(project, text) {
      requests.push(project + " " + text);
      return { answer: "The date picker is fixed." };
    },
  });
  t.after(f.close);
  f.say("latest", "What's the latest on the Calendar project?");
  await f.upstream.inbox.until(() => f.responses()[0], "briefing readback");
  assert.equal(requests.length, 1);
  assert.match(requests[0]!, /^Calendar Read-only status check/);
  assert.equal(f.submits.length, 0);
});
