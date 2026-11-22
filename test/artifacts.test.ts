import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { T3 } from "../src/t3.ts";
import type { ChatMessage } from "../web/src/lib/api.ts";
import type { WorkRow, MessageRow } from "../src/shared/records.ts";
import { Store } from "../src/store.ts";
import {
  captureArtifacts,
  artifactDocument,
  rememberMedia,
  readMedia,
  readPublishedArtifacts,
  persistArtifactMessages,
  messageArtifacts,
} from "../src/artifacts.ts";
import { artifactHeight } from "../web/src/lib/artifact-height.ts";
import {
  agentRows,
  activityLabel,
  activitySummary,
  isTaskUpdate,
  messageHasContent,
  replyTarget,
  responseSegments,
} from "../web/src/lib/thread-presentation.ts";

const at = "2026-10-17T10:00:00Z";

test("owned worker publications preserve the host's HTML attachment reference", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-native-visual-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const attachmentId = "worker-103065c6-7862-47b8-ac94-5c53d88ec956-html";
  captureArtifacts(
    store,
    "work",
    [
      {
        type: "dynamic_tool",
        status: "completed",
        itemId: "published",
        text: JSON.stringify({
          toolName: "t3-code.html_render",
          input: { path: "/tmp/chart.html" },
          output: [
            {
              type: "text",
              text: JSON.stringify({ htmlRender: { attachmentId, title: "Chart", height: 320 } }),
            },
          ],
        }),
      },
    ],
    "owned-env",
  );
  const reference = store.get("artifacts:work")?.[0];
  assert.equal(reference?.attachmentId, attachmentId);
  assert.deepEqual(store.get(`artifact:${reference?.id}`), {
    environmentId: "owned-env",
    attachmentId,
  });
});
const message = (value: Pick<ChatMessage, "text"> & Partial<ChatMessage>): ChatMessage => ({
  id: "message",
  role: "assistant",
  created_at: at,
  ...value,
});

test("published bundled browser screenshots use the owned screenshot directory", (t) => {
  // The system temporary directory is already an allowed root and would mask this regression.
  const dir = mkdtempSync(join(homedir(), ".tot-browser-media-test-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const userdata = join(dir, "chat", "backend-data", "userdata");
  const captures = join(userdata, "browser-artifacts");
  mkdirSync(captures, { recursive: true });
  const screenshot = join(captures, "browser-screenshot-example-mwqh7urg-f4784533.png");
  const siblingFile = join(userdata, "not-a-browser-capture.png");
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  writeFileSync(screenshot, image);
  writeFileSync(siblingFile, image);
  store.set("work-source:work", { backend: "tot-t3" });
  store.put("messages", {
    id: "reply",
    role: "assistant",
    work_id: "work",
    project_id: "project",
    created_at: at,
    text: `![Dashboard](${screenshot})\n![Unrelated](${siblingFile})`,
  });
  assert.deepEqual(readMedia(store, "reply", screenshot), { bytes: image, mimeType: "image/png" });
  assert.throws(
    () => readMedia(store, "reply", siblingFile),
    /outside the connected local workspaces/,
  );
  assert.throws(() => readMedia(store, "another", screenshot), /not published/);
});

test("published images are scoped and HTML visualizations persist without reading T3 storage", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-artifacts-"));
  const store = new Store(dir);
  store.set("connection", { endpoint: "http://127.0.0.1:3773", environmentId: "local" });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const image = join(dir, "image.png");
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  writeFileSync(image, bytes);
  rememberMedia(store, "message", `![Screenshot](${image})`);
  assert.deepEqual(readMedia(store, "message", image).bytes, bytes);
  assert.throws(() => readMedia(store, "another", image), /not published/);
  assert.throws(() => readMedia(store, "message", "/etc/passwd"), /not published/);
  const tool = {
    toolName: "mcp__t3_code__html_render",
    input: {
      title: "Chart",
      html: `<html><head></head><body><img src="${image}"><button onclick="this.textContent='Done'">Try</button></body></html>`,
    },
    output: {
      structuredContent: {
        htmlRender: { attachmentId: "real-published-reference", title: "Chart", height: 400 },
      },
    },
  };
  const item = {
    itemId: "visual",
    type: "dynamic_tool",
    status: "completed",
    text: JSON.stringify(tool),
  };
  captureArtifacts(store, "work", [item, item]);
  const refs = store.get("artifacts:work");
  assert.ok(refs);
  assert.equal(refs.length, 1);
  const html = artifactDocument(store, refs[0].id);
  assert.match(html, /data:image\/png;base64/);
  assert.match(html, /tot:theme/);
  assert.match(html, /onclick=/);
  assert.throws(() => artifactDocument(store, "unknown"), /no longer available/);
  let calls = 0;
  const text = JSON.stringify(tool);
  const partial = { ...item, itemId: "partial", text: text.slice(0, 100), nextTextOffset: 100 };
  const t3 = new T3(store);
  t.mock.method(t3, "call", async () => {
    calls++;
    return { items: [{ itemId: "partial", text: text.slice(100), nextTextOffset: null }] };
  });
  await readPublishedArtifacts(store, t3, "long-work", "thread", [partial]);
  await readPublishedArtifacts(store, t3, "long-work", "thread", [partial]);
  assert.equal(calls, 1);
  assert.equal(store.get("artifacts:long-work")?.length, 1);
  const reopened = new Store(dir);
  assert.match(artifactDocument(reopened, refs[0].id), /Interactive|onclick=/);
  reopened.close();
});

test("empty progress does not create bubbles, real media-only messages remain visible", () => {
  assert.equal(messageHasContent(message({ text: " \n\t" })), false);
  assert.equal(messageHasContent(message({ text: "" })), false);
  assert.equal(
    messageHasContent(
      message({
        text: "",
        photos: [
          {
            id: "image",
            name: "Screenshot",
            mimeType: "image/png",
            sizeBytes: 8,
            url: "/image.png",
          },
        ],
      }),
    ),
    true,
  );
  assert.equal(
    messageHasContent(
      message({ text: "", artifacts: [{ id: "visual", title: "Chart", height: 400 }] }),
    ),
    true,
  );
  assert.equal(messageHasContent(message({ text: "A real update." })), true);
});

test("published tool identity projects once as its own durable visual message, including truncation recovery and responsive heights", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-visual-state-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const work: WorkRow = {
    coordinator_id: "tot",
    request: "Chart",
    prompt: "",
    status: "completed",
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: at,
    id: "request-a",
    project_id: "project-a",
    thread_id: "thread-a",
    run_id: "run-a",
    updated_at: "2026-10-17T10:00:00Z",
  };
  const tool = {
    toolName: "t3-code.html_render",
    input: { html: "<button>Try</button>" + " ".repeat(14000) },
    output: {
      htmlRender: {
        attachmentId: "published-a",
        title: "Interactive",
        height: 200,
        heights: [
          [375, 700],
          [728, 200],
        ],
      },
    },
  };
  const text = JSON.stringify(tool),
    source = {
      itemId: "tool-item",
      sourceThreadId: "thread-a",
      runId: "run-a",
      position: 3,
      type: "dynamic_tool",
      status: "completed",
      updatedAt: work.updated_at,
    };
  const t3 = new T3(store);
  t.mock.method(t3, "call", async () => ({
    items: [{ ...source, text: text.slice(500), nextTextOffset: null }],
  }));
  assert.ok(work.thread_id);
  await readPublishedArtifacts(store, t3, work.id, work.thread_id, [
    { ...source, text: text.slice(0, 500), nextTextOffset: 500 },
  ]);
  const assistant: MessageRow = {
    project_id: work.project_id,
    created_at: at,
    id: "reply-item",
    role: "assistant",
    work_id: work.id,
    text: "Result",
  };
  store.set("message-source:reply-item", { itemId: "different-assistant-item" });
  persistArtifactMessages(store, work, "environment-a");
  persistArtifactMessages(store, work, "environment-a");
  const messages = store.all("messages");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "");
  assert.equal(messages[0].role, "assistant");
  assert.equal(
    messageHasContent({
      ...messages[0],
      role: "assistant",
      artifacts: messageArtifacts(store, messages[0]),
    }),
    true,
  );
  assert.deepEqual(
    messageArtifacts(store, assistant),
    [],
    "no attaching a tool visual to every text response",
  );
  const [artifact] = messageArtifacts(store, messages[0]);
  const segments = responseSegments([
    message({ id: "ack", text: "Checking" }),
    { ...messages[0], role: "assistant", artifacts: [artifact] },
    message({ id: "final", text: "Done" }),
  ]);
  assert.deepEqual(
    segments.map((segment) => segment.kind),
    ["prose", "visual", "prose"],
  );
  assert.equal(segments[1].kind, "visual");
  assert.equal(segments[1].message.id, messages[0].id);
  assert.equal(artifact.attachmentId, "published-a");
  assert.equal(artifact.itemId, "tool-item");
  assert.equal(artifact.runId, "run-a");
  assert.equal(artifact.position, 3);
  assert.equal(artifactHeight(artifact, 375), 700);
  assert.equal(artifactHeight(artifact, 728, 480), 480);
  assert.equal(
    artifactHeight({ ...artifact, height: 100 }, 375, 700),
    100,
    "intentional native height cap retained",
  );
  const reopened = new Store(dir);
  assert.equal(messageArtifacts(reopened, reopened.all("messages")[0])[0].id, artifact.id);
  reopened.close();
});

test("reply reference resolves the saved user message despite interleaved replies", () => {
  const messages = [
    message({ id: "A", role: "user", text: "Request A" }),
    message({ id: "B", role: "user", text: "Request B" }),
    message({ id: "reply-b", role: "assistant", text: "B done", work_id: "B" }),
    message({ id: "reply-a", role: "assistant", text: "A done", work_id: "A" }),
  ];
  assert.equal(replyTarget(messages, "A"), messages[0]);
  assert.equal(replyTarget(messages, "B"), messages[1]);
  assert.equal(replyTarget(messages, "missing"), undefined);
  assert.equal(replyTarget(messages, "reply-a"), undefined);
});

test("agent MCP handoffs collapse by actor metadata while real human messages remain normal", () => {
  const item = {
    type: "user_message",
    createdBy: "agent",
    creationSource: "mcp",
    text: "A long task brief",
  };
  assert.equal(isTaskUpdate(item), true);
  assert.equal(isTaskUpdate({ ...item, createdBy: "user" }), false);
  assert.equal(isTaskUpdate({ ...item, creationSource: "web" }), false);
  assert.equal(
    activityLabel({ type: "command_execution", text: "/usr/bin/zsh -lc 'cat src/engine.ts'" }),
    "Read src/engine.ts",
  );
  assert.equal(
    activityLabel({
      type: "dynamic_tool",
      text: JSON.stringify({ toolName: "t3-code.exec_command", input: { cmd: "rg work src" } }),
    }),
    "Search the project",
  );
});

test("agent work logs group adjacent tools and label actual commands", () => {
  const items = [
    { itemId: "u", type: "user_message", text: "Fix it" },
    { itemId: "c", type: "command_execution", text: "$ vp run build\nSuccess" },
    { itemId: "f", type: "file_change", text: "src/app.tsx\n+1 -1" },
    { itemId: "a", type: "assistant_message", text: "Done" },
  ];
  const rows = agentRows(items);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].kind, "activity");
  assert.equal(rows[1].items.length, 2);
  assert.equal(activityLabel(items[1]), "vp run build");
  assert.equal(activityLabel(items[2]), "Edit src/app.tsx");
  assert.equal(activitySummary(rows[1].items), "1 command · 1 edit");
  assert.equal(
    activitySummary([{ type: "command_execution", status: "running", text: "$ vp check" }]),
    "vp check",
  );
  const boundaries = agentRows([
    { itemId: "one", runId: "r1", type: "dynamic_tool", status: "completed" },
    { itemId: "two", runId: "r2", type: "dynamic_tool", status: "completed" },
    { itemId: "fail", runId: "r2", type: "dynamic_tool", status: "failed" },
    { itemId: "next", runId: "r2", type: "dynamic_tool", status: "completed" },
    { itemId: "empty", type: "reasoning", text: "" },
  ]);
  assert.equal(
    boundaries.length,
    4,
    "run boundaries and failures stay distinct; empty reasoning is hidden",
  );
});
