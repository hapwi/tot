import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { stashFile } from "../src/chat/stash-files.ts";
import { photoBytes, uploadPhoto } from "../src/photos.ts";
import { PromptStash } from "../src/prompt-stash.ts";
import { Store } from "../src/store.ts";
import type { T3 } from "../src/t3.ts";

test("saved files round-trip through the owning conversation and reject a changed environment or asset size", async (t) => {
  const data = Buffer.from("Saved file contents");
  const server = createServer((req, res) => {
    assert.equal(req.url, "/api/assets/fixture/sample.txt");
    res.end(data);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const endpoint = "http://127.0.0.1:" + address.port;
  const dir = mkdtempSync(join(tmpdir(), "tot-iphone-stash-"));
  const store = new Store(dir),
    stash = new PromptStash(store);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const session = {
    id: "session",
    environmentId: "environment",
    threadId: "thread",
    epoch: "epoch",
  };
  const worker = { connection: () => null } as unknown as T3;
  const original = await uploadPhoto(
    worker,
    store,
    dir,
    "text/plain",
    "sample.txt",
    data,
    session.id,
  );
  const chat = {
    session: () => session,
    active: () => true,
    worker,
    rpc: {
      runtime: () => ({ endpoint, environmentId: session.environmentId }),
      upload: async (photo: { id: string }, scope: string) => {
        assert.equal(photo.id, original.id);
        assert.equal(scope, JSON.stringify([session.environmentId, session.id]));
        return { id: "native-attachment" };
      },
      request: async (method: string, input: { resource: { attachmentId: string } }) => {
        assert.equal(method, "assets.createUrl");
        assert.equal(input.resource.attachmentId, "native-attachment");
        return { relativeUrl: "/api/assets/fixture/sample.txt" };
      },
    },
  } as unknown as T3ChatCoordinator;
  const file = await stashFile(chat, store, stash, { action: "save", photoId: original.id });
  const entry = {
    id: "saved",
    createdAt: "2026-11-18",
    prompt: "Review",
    attachments: [],
    files: [file],
    droppedImageNames: [],
  };
  stash.apply({ put: [entry] });
  const input = { action: "restore", promptId: entry.id, fileId: original.id };
  const restored = await stashFile(chat, store, stash, input);
  assert.notEqual(restored.id, original.id);
  assert.deepEqual(photoBytes(store, restored.id).bytes, data);
  session.environmentId = "other";
  await assert.rejects(stashFile(chat, store, stash, input), /original conversation/);
  session.environmentId = "environment";
  stash.apply({ put: [{ ...entry, files: [{ ...file, sizeBytes: 2 }] }] });
  await assert.rejects(stashFile(chat, store, stash, input), /size changed/);
});
