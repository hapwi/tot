import test from "node:test";
import assert from "node:assert/strict";
import {
  fitImage,
  normalizeImage,
  headerDimensions,
  preparedImageBudget,
  prepareImage,
} from "../web/src/lib/image-preparation.ts";
import { MAX_PHOTO_BYTES, MAX_PHOTO_SOURCE_BYTES } from "../src/photo-limits.ts";

test("image preparation uses T3 dimensions and byte ceilings with bounded source decoding", async () => {
  assert.deepEqual(fitImage(1290, 2796), { width: 923, height: 2000 });
  assert.deepEqual(fitImage(2796, 1290), { width: 2000, height: 923 });
  assert.deepEqual(fitImage(500, 900), { width: 500, height: 900 });
  assert.equal(preparedImageBudget("gpt-6.1-sol"), MAX_PHOTO_BYTES);
  assert.ok(
    (preparedImageBudget("claude-opus-5-5") * 4) / 3 < 5_000_000,
    "room for provider base64 encoding",
  );
  const file = new File(["png"], "Screenshot.PNG", { type: "" });
  assert.equal(normalizeImage(file).type, "image/png");
  const png = new Uint8Array(24);
  const view = new DataView(png.buffer);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(16, 1290);
  view.setUint32(20, 2796);
  assert.deepEqual(headerDimensions(png), { width: 1290, height: 2796 });
  view.setUint32(16, 65535);
  view.setUint32(20, 65535);
  await assert.rejects(
    prepareImage(new File([png], "oversized.png", { type: "image/png" })),
    /too large to decode safely/,
  );
  const oversized = new File([], "large.png", { type: "image/png" });
  Object.defineProperty(oversized, "size", { value: MAX_PHOTO_SOURCE_BYTES + 1 });
  await assert.rejects(prepareImage(oversized), /50 MiB/);
});

test("a bounded PNG screenshot is uploaded without allocating a decoded bitmap", async (t) => {
  const png = new Uint8Array(24),
    view = new DataView(png.buffer);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(16, 1200);
  view.setUint32(20, 800);
  const file = new File([png], "screenshot.png", { type: "image/png" });
  const original = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => {
    throw new Error("Decoder must not run");
  };
  t.after(() => {
    globalThis.createImageBitmap = original;
  });
  assert.equal(await prepareImage(file), file);
});
