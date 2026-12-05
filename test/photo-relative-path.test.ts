import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { T3 } from "../src/t3.ts";
import { Store } from "../src/store.ts";
import { nativePhotoPreview, photoBytes, photoPreviewIds, uploadPhoto } from "../src/photos.ts";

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
      imageDimensions: id === "portrait" ? { width: 80, height: 150 } : { width: 210, height: 100 },
    });
    store.set(`chat-upload:session:${id}`, {
      attachmentId: `pending-${id}`, relativeUrl: "/fixture", expiresAt: 0,
      phase: id === "pending" ? "prepared" : "uploaded",
    });
  }
  const previews = photoPreviewIds(store, "request");
  const file = {
    id: "thread-db742dd0-444b-4b32-830b-a05f1f5eb8a8-png", name: "same-name.png",
    mimeType: "image/png", type: "image", sizeBytes: 500,
  };
  assert.deepEqual(nativePhotoPreview(previews, { ...file, claimedUploadId: "pending-portrait" }), {
    previewPhotoId: "portrait", imageDimensions: { width: 80, height: 150 },
  });
  assert.deepEqual(nativePhotoPreview(previews, {
    ...file, id: "thread-38ba4022-136a-4ca5-85fd-18e69db89fa5-png", claimedUploadId: "pending-landscape",
  }), {
    previewPhotoId: "landscape", imageDimensions: { width: 210, height: 100 },
  });
  assert.deepEqual(nativePhotoPreview(previews, file), {});
  for (const claimedUploadId of ["pending-other", "pending-pending", "does-not-exist"])
    assert.deepEqual(nativePhotoPreview(previews, { ...file, claimedUploadId }), {});
  assert.deepEqual(nativePhotoPreview(previews, { ...file, sizeBytes: 499, claimedUploadId: "pending-portrait" }), {});
  assert.equal(photoPreviewIds(store, "different-request").size, 0);
});
