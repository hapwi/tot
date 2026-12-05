import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { T3 } from "../src/t3.ts";
import { Store } from "../src/store.ts";
import { photoBytes, photoPreviewIds, uploadPhoto } from "../src/photos.ts";

test("saved photos use a file name and stay readable when the data directory moves", async (t) => {
  const parent = mkdtempSync(join(tmpdir(), "tot-photo-paths-"));
  const source = join(parent, "data");
  mkdirSync(source);
  let open = new Store(source);
  t.after(() => {
    open.close();
    rmSync(parent, { recursive: true, force: true });
  });
  const photo = await uploadPhoto(
    new T3(open),
    open,
    source,
    "text/plain",
    "notes.txt",
    Buffer.from("kept"),
    "session",
  );
  const saved = open.get(`photo:${photo.id}`);
  assert.ok(saved);
  assert.equal(isAbsolute(saved.path), false);
  assert.equal(saved.path.includes(source), false);
  open.close();
  const moved = join(parent, "moved");
  renameSync(source, moved);
  assert.equal(existsSync(source), false);
  open = new Store(moved);
  assert.equal(photoBytes(open, photo.id).bytes.toString(), "kept");
  const legacy = join(parent, "legacy.png");
  writeFileSync(legacy, "legacy");
  open.set("photo:legacy", {
    id: "legacy",
    path: legacy,
    type: "file",
    name: "legacy.png",
    mimeType: "image/png",
    sizeBytes: 6,
    uploadedAt: Date.now(),
  });
  assert.equal(photoBytes(open, "legacy").bytes.toString(), "legacy");
  open.set("photo:moved-legacy", {
    id: "moved-legacy",
    path: join(source, "photos", saved.path),
    type: "file",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 4,
    uploadedAt: Date.now(),
  });
  assert.equal(photoBytes(open, "moved-legacy").bytes.toString(), "kept");
});

test("a queued native attachment can reuse only the preview of its claimed uploaded draft", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-photo-alias-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.set("message-photos:request", ["portrait", "landscape", "other", "pending"]);
  for (const id of ["portrait", "landscape", "other", "pending"]) {
    store.set(`photo:${id}`, {
      id, path: `${id}.png`, name: "same-name.png", mimeType: "image/png", type: "image",
      sizeBytes: 500, uploadedAt: 0, claimed: id === "other" ? "different-request" : "request",
      providerSessionId: "session",
    });
    store.set(`chat-upload:session:${id}`, {
      attachmentId: `native-${id}`, relativeUrl: "/fixture", expiresAt: 0,
      phase: id === "pending" ? "prepared" : "uploaded",
    });
  }
  assert.deepEqual([...photoPreviewIds(store, "request")].map(([native, photo]) => [native, photo.id]), [
    ["native-portrait", "portrait"], ["native-landscape", "landscape"],
  ]);
  assert.equal(photoPreviewIds(store, "different-request").size, 0);
});
