import { attachGeneratedImages } from "../src/generated-images.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { attachProof, type ProofFile, type ProofPost } from "../src/proof-attachments.ts";
import { totFactProof } from "../src/worker-facts.ts";
import { totFactProof as backendFactProof } from "../backend/apps/server/src/totFact.ts";

const PNG = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  Buffer.from("not a real image body but a valid signature"),
]);
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-proof-"));
  const checkout = join(directory, "checkout"),
    outside = join(directory, "outside");
  mkdirSync(checkout);
  mkdirSync(outside);
  const store = new Store(join(directory, "state")),
    t3 = new T3(store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("connection", { environmentId: "regular", endpoint: "http://127.0.0.1:3773" });
  store.set("discovery", {
    projects: [{ id: "project", title: "Tot", workspaceRoot: join(directory, "root") }],
  } as never);
  mkdirSync(join(directory, "root"));
  const at = "2026-10-20";
  store.put("work", {
    id: "task",
    project_id: "project",
    coordinator_id: "tot",
    request: "Fix the send button",
    prompt: "",
    status: "completed",
    created_at: at,
    updated_at: at,
  });
  store.set("workers:task", [
    {
      environmentId: "regular",
      threadId: "worker",
      runId: "run1",
      projectId: "project",
      status: "completed",
    },
  ]);
  const posts: { messageId: string; text: string; files: ProofFile[] }[] = [];
  const post: ProofPost = { post: async (input) => void posts.push(input) };
  let item: Record<string, unknown> = { itemId: "item", runId: "run1", sourceThreadId: "worker" };
  t.mock.method(t3, "call", async () => ({
    thread: { threadId: "worker", projectId: "project", worktreePath: checkout },
    items: [item],
  }));
  const shot = join(checkout, "shot.png");
  writeFileSync(shot, PNG);
  const input = {
    taskId: "task",
    paths: [shot],
    result: { threadId: "worker", runId: "run1", itemId: "item" },
    caption: "The button is compact now",
  };
  const run = (extra: Record<string, unknown> = {}) =>
    attachProof(store, t3, { ...input, ...extra } as never, post, join(directory, "proof"));
  return {
    store,
    run,
    posts,
    checkout,
    outside,
    shot,
    setItem: (value: typeof item) => (item = value),
  };
}

test("proof from the exact accepted result is posted once as a normal native attachment with its provenance", async (t) => {
  const f = fixture(t);
  await f.run();
  await f.run();
  assert.equal(f.posts.length, 1, "a repeat is recorded once");
  const [{ messageId, text, files }] = f.posts;
  assert.deepEqual(
    files.map((file) => [file.type, file.mimeType, file.name, file.sizeBytes]),
    [["image", "image/png", "shot.png", PNG.length]],
  );
  assert.match(text, /^\*\*Proof\*\* · Tot: /);
  assert.ok(text.includes("The button is compact now") && text.includes("- shot.png"));
  assert.ok(!/<(?:html|div|iframe|img)/i.test(text), "no HTML wrapper or card");
  const record = f.store.get(`proof-attachment:${messageId}`)!;
  assert.deepEqual(
    [
      record.phase,
      record.taskId,
      record.result.runId,
      record.result.itemId,
      record.files[0].sha256.length,
    ],
    ["posted", "task", "run1", "item", 64],
  );
  assert.equal(record.files[0].sourcePath.endsWith("/checkout/shot.png"), true);
});

test("proof is refused outside the worker's checkout, for the wrong type, size, bytes or result", async (t) => {
  const f = fixture(t);
  const elsewhere = join(f.outside, "secret.png");
  writeFileSync(elsewhere, PNG);
  await assert.rejects(f.run({ paths: [elsewhere] }), /outside the worker's checkout/);
  const link = join(f.checkout, "link.png");
  symlinkSync(elsewhere, link);
  await assert.rejects(f.run({ paths: [link] }), /outside the worker's checkout/);
  const script = join(f.checkout, "run.sh");
  writeFileSync(script, "echo hi");
  await assert.rejects(f.run({ paths: [script] }), /image, video, PDF, text or log/);
  const big = join(f.checkout, "big.png");
  writeFileSync(big, PNG);
  truncateSync(big, 11 * 1024 * 1024);
  await assert.rejects(f.run({ paths: [big] }), /within 10 MiB/);
  const fake = join(f.checkout, "fake.png");
  writeFileSync(fake, "<html>not an image</html>");
  await assert.rejects(f.run({ paths: [fake] }), /do not match their format/);
  await assert.rejects(f.run({ paths: [] }), /between 1 and 4/);
  await assert.rejects(
    f.run({ result: { threadId: "worker", runId: "run9", itemId: "item" } }),
    /not an accepted worker run/,
  );
  f.setItem({ itemId: "item", runId: "other-run", sourceThreadId: "worker" });
  await assert.rejects(f.run(), /does not belong to that worker run/);
  assert.equal(f.posts.length, 0);
});

test("a video and a file are accepted within bounds, and a pull request only when explicitly linked to the task", async (t) => {
  const f = fixture(t);
  const video = join(f.checkout, "demo.mp4"),
    log = join(f.checkout, "check.log");
  writeFileSync(video, Buffer.from("fake video bytes"));
  writeFileSync(log, "all checks passed\n");
  const pr = "https://github.com/owner/repo/pull/12";
  await assert.rejects(f.run({ paths: [video, log], prUrl: pr }), /tot_result link-pr first/);
  f.store.set("task-pr-links", [
    { prId: "github.com/owner/repo#12", taskId: "task", url: pr, linkedAt: "now" },
  ]);
  await f.run({ paths: [video, log], prUrl: pr });
  const [{ text, files }] = f.posts;
  assert.deepEqual(
    files.map((file) => [file.type, file.mimeType]),
    [
      ["file", "video/mp4"],
      ["file", "text/plain"],
    ],
  );
  assert.ok(text.includes(`Pull request: ${pr}`));
});

test("Tot Chat uploads each proof file through T3 and posts one message that references them", async (t) => {
  const f = coordinatorFixture(t, T3ChatCoordinator);
  f.store.set("chat-current-session", "chat");
  f.store.set("chat-session:chat", {
    id: "chat",
    backend: "tot-t3",
    epoch: "epoch",
    environmentId: "tot-env",
    projectId: "project",
    threadId: "tot-thread",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: { providerId: "codex", modelId: "m", providerTitle: "C", modelTitle: "M" },
  } as never);
  t.mock.method(f.coordinator, "active", () => true);
  const uploaded: string[] = [];
  t.mock.method(f.coordinator.rpc, "upload", async (photo: { id: string; name: string }) => {
    uploaded.push(photo.name);
    return {
      type: "image",
      id: `attachment-${photo.id}`,
      name: photo.name,
      mimeType: "image/png",
      sizeBytes: 5,
    };
  });
  const recorded: Record<string, unknown>[] = [];
  t.mock.method(f.coordinator, "recordFact", async (fact: Record<string, unknown>) => {
    recorded.push(fact);
    return { messageId: String(fact.messageId) };
  });
  await f.coordinator.proofPost()!.post({
    messageId: "tot-proof:one",
    text: "**Proof**",
    files: [
      {
        path: "/x",
        name: "a.png",
        mimeType: "image/png",
        sizeBytes: 5,
        type: "image",
        sha256: "aa",
        sourcePath: "/x",
      },
    ],
  });
  assert.deepEqual(uploaded, ["a.png"]);
  assert.deepEqual(
    (recorded[0].attachments as { id: string }[]).map((attachment) => attachment.id),
    ["attachment-aa"],
  );
});

test("the signature covers the attachments and is unchanged for a message without any", () => {
  const claim = { threadId: "t", messageId: "m", text: "x" };
  const secret = "k".repeat(43);
  const plain = totFactProof(claim, secret);
  const attachments = [
    { type: "image", id: "a", name: "a.png", mimeType: "image/png", sizeBytes: 5 },
  ];
  const signed = totFactProof({ ...claim, attachments }, secret);
  assert.notEqual(plain, signed);
  assert.notEqual(
    signed,
    totFactProof({ ...claim, attachments: [{ ...attachments[0], id: "b" }] }, secret),
  );
  assert.equal(totFactProof({ ...claim, attachments: [] }, secret), plain);
});

test("persona visual references are signed identically by the service and native backend", () => {
  const claim = {
    threadId: "main",
    messageId: "visual",
    text: "[[act-as:reviewer]]",
    visual: { attachmentId: "source-html", title: "ATS picks", height: 113, heights: [[320, 113]] },
  };
  const signed = totFactProof(claim, "secret");
  assert.equal(signed, backendFactProof(claim, "secret"));
  assert.notEqual(signed, backendFactProof({ ...claim, visual: { ...claim.visual, height: 210 } }, "secret"));
});

test("persona reply context is signed identically by the service and native backend", () => {
  const claim = {
    threadId: "main",
    messageId: "reply",
    text: "Make this shorter",
    role: "user" as const,
    context: {
      version: 1 as const,
      records: [{ kind: "tot-reply", payload: { messageId: "original", quote: "Original reply" } }],
    },
  };
  const signed = totFactProof(claim, "secret");
  assert.equal(signed, backendFactProof(claim, "secret"));
  assert.notEqual(
    signed,
    backendFactProof({ ...claim, context: { version: 1, records: [] } }, "secret"),
  );
  assert.notEqual(signed, totFactProof({ ...claim, context: undefined }, "secret"));
});

test("local image retry reuses durable upload identity and posts natively without projection reads", async (t) => {
  const f = coordinatorFixture(t, T3ChatCoordinator);
  const session = {
    id: "chat",
    backend: "tot-t3",
    epoch: "epoch",
    environmentId: "tot-env",
    projectId: "project",
    threadId: "tot-thread",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: { providerId: "codex", modelId: "m", providerTitle: "C", modelTitle: "M" },
  };
  f.store.set("chat-current-session", "chat");
  f.store.set("chat-session:chat", session as never);
  t.mock.method(f.coordinator, "active", () => true);
  const secretFile = join(f.directory, "fact-secret");
  writeFileSync(secretFile, "fixture-secret");
  f.store.set("chat-t3-runtime", {
    endpoint: "http://127.0.0.1:12345",
    environmentId: "tot-env",
    secretFile,
  } as never);
  f.store.set("chat-t3-auth", {
    accessToken: "fixture-auth",
    environmentId: "tot-env",
    expiresAt: Date.now() + 60000,
  } as never);
  const operations: string[] = [];
  const messages = new Map<string, Record<string, unknown>>();
  const request = async (tag: string, input: Record<string, unknown>) => {
    operations.push(tag);
    if (tag === "attachments.createUploadUrl")
      return {
        relativeUrl: "/upload/one",
        attachmentId: "native-one",
        expiresAt: Date.now() + 60000,
      };
    assert.equal(tag, "orchestration.dispatchCommand");
    assert.equal(input.type, "tot.fact.record");
    assert.equal(input.proof, totFactProof(input as never, "fixture-secret"));
    messages.set(String(input.messageId), input);
    return {};
  };
  t.mock.method(f.coordinator.rpc, "request", request);
  let uploads = 0;
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    uploads++;
    assert.equal(String(url), "http://127.0.0.1:12345/upload/one");
    assert.equal((init.headers as Record<string, string>).Authorization, "Bearer fixture-auth");
    assert.deepEqual(init.body, PNG);
    return new Response("", { status: 200 });
  });
  const path = join(f.directory, "local.png");
  writeFileSync(path, PNG);
  const attach = () =>
    attachGeneratedImages(
      { paths: [path], caption: "Preview" },
      f.coordinator.proofPost()!,
      f.directory,
      join(f.directory, "copies"),
      f.directory,
    );
  const first = await attach();
  await attach();
  const recoveredClient = new T3ChatClient(f.store);
  t.after(() => recoveredClient.close());
  t.mock.method(recoveredClient, "request", request);
  t.mock.method(f.coordinator.rpc, "upload", recoveredClient.upload.bind(recoveredClient));
  const recovered = await attach();
  assert.equal(first.posted, recovered.posted);
  assert.deepEqual(operations, [
    "attachments.createUploadUrl",
    "orchestration.dispatchCommand",
    "orchestration.dispatchCommand",
    "orchestration.dispatchCommand",
  ]);
  assert.equal(uploads, 1);
  assert.equal(messages.size, 1);
  assert.deepEqual(messages.get(first.posted)!.attachments, [
    {
      type: "image",
      id: "native-one",
      name: "local.png",
      mimeType: "image/png",
      sizeBytes: PNG.length,
    },
  ]);
});
