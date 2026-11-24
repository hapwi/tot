import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { totFactProof } from "../backend/apps/server/src/totFact.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeMessage } from "./fixtures/native-projection.ts";
import {
  toolInput,
  routeInput,
  selectionInput,
  answerInput,
  messageInput,
  optionalBoolean,
  objectInput,
} from "../src/http-input.ts";

const route = {
  routeId: "accepted-route",
  projectId: "project",
  workspaceRoot: "/workspace",
  intent: "continue",
  message: "Keep the accepted context",
  workId: "work",
  coordinatorRunId: "source-run",
  threadId: "same-worker",
  contract: {
    version: 1,
    workId: "work",
    projectId: "project",
    workspaceRoot: "/workspace",
    goal: "Keep the accepted context",
    scope: ["src/example.ts"],
    constraints: ["Preserve accepted scope."],
    doneWhen: ["The accepted context is kept."],
    requiredEvidence: { checks: "required" },
  },
  coordination: {
    key: "focused-track",
    files: ["src/example.ts"],
    integrationOwnerWorkId: "root",
    dependsOn: ["prerequisite"],
  },
};
test("HTTP decoding retains exact routing, task references and model options while rejecting malformed fields", () => {
  assert.deepEqual(routeInput(route), { ...route, manualContinuation: undefined });
  assert.throws(
    () => routeInput({ ...route, coordination: { ...route.coordination, files: [42] } }),
    /Invalid tot_route/,
  );
  assert.throws(
    () =>
      toolInput("tot_lifecycle", {
        action: "resume-everything",
        requestId: "request",
        workId: "work",
        reason: "reason",
        evidence: "evidence",
      }),
    /Invalid tot_lifecycle/,
  );
  const selected = {
    providerId: "custom-provider",
    modelId: "custom-model",
    environmentId: "environment",
    options: { reasoningEffort: "max", fastMode: true },
  };
  assert.deepEqual(selectionInput(selected), selected);
  assert.throws(
    () => selectionInput({ ...selected, options: { fastMode: 1 } }),
    /Invalid model options/,
  );
  const text = "Keep this draft\n<tot-task-reference>exact task</tot-task-reference>";
  assert.equal(
    messageInput({ id: "message", text, photos: ["owned-image"], replyTo: null }).text,
    text,
  );
  assert.throws(
    () => messageInput({ id: "message", text, photos: [{ path: "/arbitrary/file" }] }),
    /Invalid attachments/,
  );
});
test("HTTP answer and handoff decoding cannot coerce an invalid decision into approval or resume", () => {
  assert.deepEqual(
    answerInput({ key: "question", answers: { exact: { answers: ["  unchanged  "] } } }),
    {
      key: "question",
      decision: undefined,
      schemaHash: undefined,
      answers: { exact: { answers: ["  unchanged  "] } },
    },
  );
  assert.throws(
    () => answerInput({ key: "question", decision: "yes" }),
    /Invalid provider decision/,
  );
  assert.throws(
    () => answerInput({ key: "question", answers: { exact: { answers: [42] } } }),
    /Invalid provider answers/,
  );
  assert.throws(() => optionalBoolean({ resume: "false" }, "resume"), /Invalid resume/);
  assert.equal(optionalBoolean({ resume: false }, "resume"), false);
  assert.throws(() => objectInput([]), /request object/);
});

const transcript = {
  id: "A91131C6-3F01-4FFC-A6BC-D4363CD710CF",
  role: "user" as const,
  text: "A voice transcript.\nKeep the whole message.",
  conversation: { environmentId: "tot-env", threadId: "tot-chat:main" },
};

test("isolated HTTP actions validate requests and guard Live Voice transcripts", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-http-input-"));
  const saved = new Store(directory);
  saved.put("messages", {
    id: "existing",
    project_id: "__workspace__",
    role: "user",
    text: "Keep existing history",
    created_at: "2026-10-20T00:00:00Z",
  });
  saved.set("chat-current-session", "same-persistent-session");
  saved.set("test-unsent-draft", "Keep unsent input");
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  probe.close();
  await once(probe, "close");
  const endpoint = `http://127.0.0.1:${port}`;
  const instanceId = "test-instance";
  const tokens = { reader: "r".repeat(43), writer: "w".repeat(43) };
  saved.set("pairing:instanceId", instanceId);
  saved.set(
    "pairing:devices",
    Object.entries(tokens).map(([deviceId, token]) => ({
      deviceId,
      instanceId,
      endpoint,
      origin: endpoint,
      scopes: deviceId === "writer" ? ["read", "chat:write"] : ["read"],
      tokenHash: createHash("sha256").update(token).digest("hex"),
      createdAt: Date.now(),
      expiresAt: null,
      revokedAt: null,
    })),
  );
  saved.close();
  const child = spawn(process.execPath, ["--no-warnings", "src/server.ts"], {
    env: {
      ...process.env,
      TOT_DATA_DIR: directory,
      TOT_PORT: String(port),
      TOT_PUBLIC_ORIGIN: endpoint,
      TOT_ALLOWED_ORIGINS: "",
      TOT_T3_PUBLIC_ENDPOINT: "",
      TOT_OPENAI_VOICE_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", (bytes) => {
    errors += String(bytes);
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`Isolated Tot did not start: ${errors}`)),
      15000,
    );
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Isolated Tot exited ${code}: ${errors}`));
    });
    child.stdout.on("data", (bytes) => {
      if (String(bytes).includes("Tot is ready")) {
        clearTimeout(timeout);
        resolve();
      }
    });
  });
  for (const [path, input] of [
    ["/api/message", []],
    ["/api/pending-input/answer", { key: 42 }],
    ["/api/work/route", { ...route, intent: "create-unbound" }],
    ["/api/projects", {}],
    ["/api/threads/new", {}],
    ["/api/runtime/prepare", {}],
  ] as const) {
    const response = await fetch(endpoint + path, {
      method: "POST",
      headers: { origin: endpoint, "content-type": "application/json", "x-tot-request": "1" },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 400, path);
    await response.arrayBuffer();
  }
  const startVoice = (token?: string, marker = "1") =>
    fetch(`${endpoint}/api/voice/session`, {
      method: "POST",
      headers: {
        origin: endpoint,
        "content-type": "application/json",
        "x-tot-request": marker,
        ...(token ? { "x-tot-instance": instanceId, authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ sdp: "v=0\r\n", mode: "realtime" }),
    });
  assert.equal((await startVoice()).status, 503, "trusted local desktop reaches key setup");
  assert.equal((await startVoice(tokens.writer)).status, 503, "paired writer reaches key setup");
  assert.equal((await startVoice(tokens.reader)).status, 403);
  assert.equal((await startVoice(undefined, "0")).status, 403);
  const archive = (value: unknown, token?: string, marker = "1") =>
    fetch(`${endpoint}/api/voice/transcript`, {
      method: "POST",
      headers: {
        origin: endpoint,
        "content-type": "application/json",
        "x-tot-request": marker,
        ...(token ? { authorization: `Bearer ${token}`, "x-tot-instance": instanceId } : {}),
      },
      body: JSON.stringify(value),
    });
  assert.equal((await archive(transcript)).status, 403);
  assert.equal((await archive(transcript, tokens.reader)).status, 403);
  assert.equal((await archive(transcript, tokens.writer, "0")).status, 403);
  for (const invalid of [
    [transcript],
    { ...transcript, conversation: undefined },
    { ...transcript, id: "other-command" },
    { ...transcript, role: "system" },
    { ...transcript, text: " " },
    { ...transcript, text: "x".repeat(100_001) },
  ]) {
    assert.equal((await archive(invalid, tokens.writer)).status, 400);
  }
  const unavailable = await archive(transcript, tokens.writer);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get("retry-after"), "5");
  const reopened = new Store(directory);
  try {
    assert.equal(reopened.get("chat-current-session"), "same-persistent-session");
    assert.equal(reopened.get("test-unsent-draft"), "Keep unsent input");
    assert.equal(reopened.all("messages").length, 1);
    assert.equal(reopened.all("messages")[0].text, "Keep existing history");
    assert.deepEqual(reopened.all("coordinators"), []);
    assert.deepEqual(reopened.all("work"), []);
  } finally {
    reopened.close();
  }
});

test("Live Voice facts use replayable signed receipts and stay bound during reconnect", async (t) => {
  const { coordinator: chat, store, directory } = coordinatorFixture(t, T3ChatCoordinator);
  const secretFile = join(directory, "gateway-key");
  const secret = "fixture-secret";
  writeFileSync(secretFile, secret);
  const { conversation } = transcript;
  store.set("chat-t3-runtime", {
    environmentId: conversation.environmentId,
    endpoint: "http://127.0.0.1:4",
    secretFile,
  });
  store.set("chat-current-session", "session");
  const session = { id: "session", epoch: "original", state: "running", ...conversation };
  store.set("chat-session:session", session);
  store.set("chat-native-client-since", "2026-10-19T00:00:00Z");
  store.set("coordinator-backend", "tot-t3");

  const frames: { id: string; tag: string; payload: unknown }[] = [];
  let sent = Promise.withResolvers<void>();
  chat.rpc.socket = {
    readyState: WebSocket.OPEN,
    send(message: string) {
      frames.push(JSON.parse(message));
      sent.resolve();
    },
    close() {},
  } as unknown as WebSocket;
  const fact = {
    messageId: "live-voice:a91131c6-3f01-4ffc-a6bc-d4363cd710cf",
    role: transcript.role,
    text: transcript.text,
    attempt: 1,
    expectedConversation: conversation,
  };
  const claim = {
    threadId: conversation.threadId,
    messageId: fact.messageId,
    role: fact.role,
    text: fact.text,
  };
  for (let replay = 0; replay < 2; replay++) {
    let acknowledged = false;
    sent = Promise.withResolvers<void>();
    const recording = chat.recordFact(fact).then((result) => {
      acknowledged = true;
      return result;
    });
    await sent.promise;
    assert.equal(acknowledged, false);
    const frame = frames.at(-1)!;
    assert.equal(frame.tag, "orchestration.dispatchCommand");
    assert.deepEqual(frame.payload, {
      type: "tot.fact.record",
      commandId: `tot-fact:${fact.messageId}:1`,
      ...claim,
      proof: totFactProof(claim, secret),
    });
    chat.rpc.receive(
      new MessageEvent("message", {
        data: JSON.stringify({
          _tag: "Exit",
          requestId: frame.id,
          exit: { _tag: "Success", value: { sequence: 12 } },
        }),
      }),
    );
    assert.deepEqual(await recording, { messageId: fact.messageId });
  }

  chat.receiveMessage(
    nativeMessage(fact.messageId, {
      ...claim,
      createdBy: "user",
      creationSource: "server",
      runId: null,
    }),
  );
  assert.deepEqual(
    store.all("messages").map(({ id, role, text, work_id }) => ({ id, role, text, work_id })),
    [{ id: fact.messageId, role: "user", text: fact.text, work_id: null }],
  );
  assert.deepEqual(store.all("work"), []);
  assert.equal(store.get(`provider-input:${fact.messageId}`), null);

  await assert.rejects(
    chat.recordFact(fact, () => {
      throw new Error("The fact owner changed.");
    }),
    /The fact owner changed/,
  );
  assert.equal(frames.length, 2);

  t.mock.method(chat.rpc, "connect", async () => {
    store.set("chat-session:session", {
      ...session,
      epoch: "switched",
      threadId: "tot-chat:other",
    });
  });
  await assert.rejects(chat.recordFact(fact), { status: 409 });
  await assert.rejects(chat.recordFact(fact), { status: 409 });
  assert.equal(frames.length, 2);
});
