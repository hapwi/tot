import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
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

test("isolated HTTP actions reject malformed input and conversation creation without replacing saved state", async (t) => {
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
  saved.close();
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  probe.close();
  await once(probe, "close");
  const endpoint = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--no-warnings", "src/server.ts"], {
    env: {
      ...process.env,
      TOT_APP_SERVICE_LEASE: "",
      TOT_DATA_DIR: directory,
      TOT_PORT: String(port),
      TOT_PUBLIC_ORIGIN: endpoint,
      TOT_ALLOWED_ORIGINS: "",
      TOT_T3_PUBLIC_ENDPOINT: "",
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
  const stream = await fetch(endpoint + "/api/events?chatUpdates=1", {signal: AbortSignal.timeout(3000)});
  assert.equal(stream.headers.get("content-type"), "text/event-stream");
  const reader = stream.body!.getReader();
  try {
    assert.match(new TextDecoder().decode((await reader.read()).value), /data: ready\n\n/);
  } finally { await reader.cancel(); }
  for (const [path, input] of [
    ["/api/message", []],
    ["/api/message", { id: "invalid-chat-window-id", text: "hello", chatWindow: { windowKey: "unusable" } }],
    ["/api/message", { id: "wrong-browser-message", text: "hello", chatWindow: {
      windowKey: "12345678-1234-4234-8234-123456789abc", browserClientId: "unknown-browser",
    } }],
    ["/api/message", { id: "ordered-test-message", text: "hello", orderedDelivery: true, afterMessageId: "ordered-test-message" }],
    ["/api/persona-chat/message", { id: "reviewer", messageId: "ordered-persona-input", threadId: 42, text: "hello", orderedDelivery: true }],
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
