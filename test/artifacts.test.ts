import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { T3 } from "../src/t3.ts";
import type { ChatMessage } from "../native-viewers/src/lib/api.ts";
import type { WorkRow, MessageRow } from "../src/shared/records.ts";
import { Store } from "../src/store.ts";
import { captureArtifacts, artifactDocument, rememberMedia, readMedia, readPublishedArtifacts } from "../src/artifacts.ts";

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
  const archive = join(dir, "assets.zip");
  writeFileSync(archive, Buffer.from("504b0506", "hex"));
  rememberMedia(store, "links", `[Comparison](${image}) · [Download](${archive})`);
  assert.deepEqual(readMedia(store, "links", image).bytes, bytes);
  assert.equal(readMedia(store, "links", archive).mimeType, "application/zip");
  assert.throws(() => readMedia(store, "message", archive), /not published/);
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
