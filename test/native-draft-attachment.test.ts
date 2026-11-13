import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Pairing } from "../src/pairing.ts";
import { NativeWebClient } from "../src/chat/web-client.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { uploadPhoto } from "../src/photos.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";

async function fixture(t: test.TestContext) {
  const f = coordinatorFixture(t, T3ChatCoordinator),
    chat = f.coordinator;
  const session = {
    id: "session",
    epoch: "epoch",
    environmentId: "native",
    threadId: "conversation",
  };
  t.mock.method(chat, "session", () => ({ ...session }));
  t.mock.method(chat, "active", () => true);
  const runtime = { environmentId: "native", endpoint: "http://127.0.0.1:4319" };
  t.mock.method(chat.rpc, "runtime", () => ({ ...runtime }));
  f.store.set("chat-t3-runtime", runtime as never);
  f.store.set("chat-t3-auth", { accessToken: "fixture" } as never);
  const req = { headers: { cookie: "fixture=allowed", origin: "http://localhost:4317" } };
  const cookie = createHash("sha256").update(req.headers.cookie).digest("hex");
  f.store.set(`chat-browser:${cookie}`, {
    environmentId: "native",
    deviceId: null,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  });
  const pairing = new Pairing(f.store, {
    endpoint: "http://localhost:4317",
    localOrigins: new Set(["http://localhost:4317"]),
  });
  const client = new NativeWebClient(f.store, chat, pairing, new Set(["http://localhost:4317"]));
  t.after(() => client.close());
  const bytes = Buffer.from("The exact uploaded draft bytes");
  const photo = await uploadPhoto(
    f.worker,
    f.store,
    f.directory,
    "text/plain",
    "notes.txt",
    bytes,
    "session",
  );
  const prepares: unknown[] = [],
    transfers: { url: string; bytes: Buffer }[] = [];
  t.mock.method(chat.rpc, "request", async (method: string, input: unknown) => {
    assert.equal(
      method,
      "attachments.createUploadUrl",
      "adoption must never dispatch a model message",
    );
    prepares.push(input);
    return {
      attachmentId: "native-file",
      relativeUrl: "/api/attachments/upload/fixture",
      expiresAt: Date.now() + 100000,
    };
  });
  let respond: () => Promise<Response> = async () => new Response(null, { status: 200 });
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    assert.equal(options.method, "POST", "no browser-style draft download is required");
    assert.equal(url.origin, runtime.endpoint);
    transfers.push({ url: String(url), bytes: Buffer.from(options.body as Uint8Array) });
    return respond();
  });
  const input = { id: photo.id, threadId: session.threadId, environmentId: session.environmentId };
  return {
    ...f,
    chat,
    client,
    session,
    req,
    input,
    photo,
    bytes,
    prepares,
    transfers,
    respond: (next: typeof respond) => {
      respond = next;
    },
  };
}

test("native adoption sends saved bytes on the host once, joins concurrent calls and reuses its durable identity", async (t) => {
  const f = await fixture(t);
  const [first, second] = await Promise.all([
    f.client.adoptAttachment(f.req, f.input),
    f.client.adoptAttachment(f.req, f.input),
  ]);
  assert.deepEqual(first, {
    id: "native-file",
    type: "file",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: f.bytes.length,
  });
  assert.deepEqual(second, first);
  assert.deepEqual(await f.client.adoptAttachment(f.req, f.input), first);
  assert.equal(f.prepares.length, 1);
  assert.equal(f.transfers.length, 1);
  assert.deepEqual(f.transfers[0].bytes, f.bytes);
  assert.ok(f.store.get(`photo:${f.photo.id}`), "the draft remains recoverable");
});

test("native adoption rejects other sessions, threads, environments, expired/claimed drafts and unauthenticated callers", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.client.adoptAttachment({ headers: {} }, f.input), /authorized/);
  for (const input of [
    { ...f.input, threadId: "other" },
    { ...f.input, environmentId: "other" },
  ])
    await assert.rejects(f.client.adoptAttachment(f.req, input), /conversation/);
  const original = f.store.get(`photo:${f.photo.id}`)!;
  for (const change of [
    { providerSessionId: "other" },
    { claimed: "message" },
    { uploadedAt: 0 },
  ]) {
    f.store.set(`photo:${f.photo.id}`, { ...original, ...change });
    await assert.rejects(f.client.adoptAttachment(f.req, f.input), /expired|sent/);
  }
  assert.equal(f.prepares.length, 0);
  assert.equal(f.transfers.length, 0);
});

test("failed native transfer retries its prepared identity and a source change never delivers the result", async (t) => {
  const f = await fixture(t);
  f.respond(async () => new Response(null, { status: 500 }));
  await assert.rejects(f.client.adoptAttachment(f.req, f.input), /not acknowledged/);
  assert.ok(f.store.get(`photo:${f.photo.id}`));
  f.respond(async () => new Response(null, { status: 200 }));
  await f.client.adoptAttachment(f.req, f.input);
  assert.equal(f.prepares.length, 1);
  assert.equal(f.transfers.length, 2, "only the failed host transfer is repeated");
  f.session.epoch = "new-epoch";
  f.respond(async () => {
    f.session.epoch = "changed-again";
    return new Response(null, { status: 200 });
  });
  // A new private draft exercises an in-flight change, rather than reusing the uploaded cache.
  const other = await uploadPhoto(
    f.worker,
    f.store,
    f.directory,
    "text/plain",
    "other.txt",
    f.bytes,
    "session",
  );
  await assert.rejects(
    f.client.adoptAttachment(f.req, { ...f.input, id: other.id }),
    /source changed/,
  );
});
