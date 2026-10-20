import test from "node:test";
import assert from "node:assert/strict";
import { prepareDeveloperBrief } from "../src/chat/developer-brief.ts";
import { NativeMcp } from "../src/chat/native-mcp.ts";
import { NativeWebClient } from "../src/chat/web-client.ts";

test("brief compiler combines accepted feedback, selects independent subsets and rejects unrelated sources, and keeps concrete criteria", () => {
  const feedback = [
    { id: "first", thread_id: "tot", run_id: "run", created_at: "1" },
    { id: "second", thread_id: "tot", run_id: "run", created_at: "2" },
  ];
  const settings = new Map(
    feedback.map((work) => [`provider-input:${work.id}`, { nativeClient: true }]),
  );
  const store = {
    all: () => feedback,
    get: (key: string, fallback) => settings.get(key) ?? fallback,
    set: (key: string, value: { nativeClient: boolean }) => settings.set(key, value),
  };
  const input = {
    intendedBehavior: "Keep completed work durations.",
    context: "Simple greetings must not move the timeline.",
    acceptanceCriteria: [
      "A greeting reserves no timer row.",
      "Real completed work retains its duration.",
    ],
  };
  const brief = prepareDeveloperBrief(store, feedback[1], {
    ...input,
    feedbackIds: ["first", "second"],
  });
  assert.deepEqual(brief.feedbackIds, ["first", "second"]);
  assert.match(brief.message, /Acceptance criteria\n- A greeting/);
  assert.equal(
    prepareDeveloperBrief(store, feedback[1], { ...input, feedbackIds: ["first"] })
      .assignmentWorkId,
    "first",
  );
  assert.throws(
    () => prepareDeveloperBrief(store, feedback[1], { ...input, feedbackIds: ["other", "second"] }),
    /exact accepted Tot turn/,
  );
});

test("Tot browser tools use the native session, retain live-source checks and reject ordinary project tools", async () => {
  let live = true,
    sent = 0;
  const bridge = new NativeMcp({
    source: () => ({
      verify: async () => {
        if (!live) throw Error("stopped");
      },
      assertCurrent: () => {
        if (!live) throw Error("stopped");
      },
    }),
  });
  bridge.client = () => ({
    rpc: async (method: string, input) => {
      if (method === "tools/list")
        return {
          tools: [
            { name: "preview_open" },
            { name: "html_preview" },
            { name: "html_render" },
            { name: "t3_thread_launch" },
          ],
        };
      sent++;
      return input;
    },
  });
  const claims = { nativeAuthorizationHeader: "private" };
  assert.deepEqual(
    (await bridge.tools(claims)).map((tool) => tool.name),
    ["preview_open", "html_preview", "html_render"],
  );
  await assert.rejects(bridge.call({}, claims, "t3_thread_launch", {}), /does not advertise/);
  assert.equal(sent, 0);
  const result = await bridge.call({}, claims, "preview_open", { url: "http://localhost:5173" });
  assert.equal(result.name, "preview_open");
  assert.equal(sent, 1);
  live = false;
  await assert.rejects(bridge.call({}, claims, "preview_open", {}), /stopped/);
  assert.equal(sent, 1);
  const isolated = new NativeMcp({ rpc: { runtime: () => ({ environmentId: "native" }) } });
  assert.throws(
    () => isolated.client({ environmentId: "regular", nativeAuthorizationHeader: "Bearer secret" }),
    /unavailable/,
  );
  assert.throws(
    () =>
      isolated.client({
        environmentId: "native",
        nativeAuthorizationHeader: `Bearer ${"x".repeat(32)}`,
      }),
    /unavailable/,
  );
});

test("native input connects to its originating authorized client without dispatching; older and wrong-thread inputs are rejected", () => {
  const receipt = { nativeClient: true, sessionId: "session", observedAt: "2026-10-19T10:00:01Z" };
  const client = Object.create(NativeWebClient.prototype);
  client.store = {
    get: (key: string) => (key.startsWith("provider-input:") ? receipt : undefined),
  };
  client.chat = {
    session: () => ({ id: "session", environmentId: "tot", threadId: "main" }),
    work: () => ({ id: "message" }),
  };
  client.check = () => ({ environmentId: "tot" });
  let bound = 0;
  const workArea = {
    session: () => ({ registeredAt: Date.parse("2026-10-19T10:00:00Z") }),
    clientFor: () => null,
    bind: () => bound++,
  };
  const input = { id: "message", environmentId: "tot", threadId: "main", clientToken: "window" };
  assert.deepEqual(client.associateInput({}, input, {}, workArea), { associated: true });
  assert.equal(bound, 1);
  assert.throws(
    () => client.associateInput({}, { ...input, threadId: "other" }, {}, workArea),
    /another conversation/,
  );
  receipt.observedAt = "2026-10-19T09:59:59Z";
  assert.deepEqual(client.associateInput({}, input, {}, workArea), {
    associated: false,
    workId: "message",
  });
  assert.equal(bound, 1);
});

test("all provider compatibility artifacts are generated from one backend policy, including deliverable formatting and optional workflow state", async (t) => {
  const { mkdtemp, mkdir, readFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { providerInstructions } = await import("../src/provider/instructions.ts");
  const { writeSessionInstructions } = await import("../src/chat/session-instructions.ts");
  const directory = await mkdtemp(join(tmpdir(), "tot-instructions-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runtime = {
    workspace: join(directory, "internal"),
    instructionsFile: join(directory, "instructions.txt"),
  };
  await mkdir(runtime.workspace);
  const settings = new Map([
    ["coordinator-backend", "tot-t3"],
    [
      "preferences",
      { nickname: "Tot", hapstack: false, customInstructions: "Keep my project constraints." },
    ],
    ["connection", { token: "DO_NOT_INCLUDE_THIS_CREDENTIAL" }],
  ]);
  const policy = providerInstructions({
    get: (key: string, fallback) => settings.get(key) ?? fallback,
  });
  await writeSessionInstructions(runtime, policy);
  assert.equal(await readFile(runtime.instructionsFile, "utf8"), policy.text);
  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    const generated = await readFile(join(runtime.workspace, file), "utf8");
    assert.match(generated, /Generated by Tot/);
    assert.ok(generated.endsWith(policy.text));
  }
  const representatives = [
    ["prompt request", /complete self-contained prompt in ONE fenced text block/],
    ["just the prompt", /output only that fenced block/],
    [
      "prompt revision",
      /preserve its established format and provide the complete revised deliverable/,
    ],
    ["ordinary conversation", /concise prose for ordinary conversation/],
    ["native results", /return verified evidence and links using native thread presentation/],
  ];
  for (const [request, expected] of representatives) assert.match(policy.text, expected, request);
  assert.doesNotMatch(policy.text, /tot_show_results|tot_show_preview/);
  assert.match(policy.text, /Hapstack is OFF/);
  assert.match(policy.text, /native html_preview/);
  assert.match(policy.text, /html_render to publish it inline/);
  assert.doesNotMatch(policy.text, /DO_NOT_INCLUDE_THIS_CREDENTIAL/);
  assert.ok(Buffer.byteLength(policy.text) <= 12000);
  settings.set("preferences", { hapstack: true });
  assert.notEqual(
    providerInstructions({ get: (key: string, fallback) => settings.get(key) ?? fallback }).hash,
    policy.hash,
  );
});
