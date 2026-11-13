import test from "node:test";
import assert from "node:assert/strict";
import { clipboardImages, distinctImages } from "../web/src/lib/clipboard-images.ts";

test("clipboard supports item-only screenshots and deduplicates overlapping files by bytes", async () => {
  const file = new File(["image"], "Screenshot.png", { type: "image/png" });
  const duplicate = new File(["image"], "image.png", { type: "image/png" });
  const items = [imageItem(file)];
  assert.deepEqual(clipboardImages(clipboard(items, [])), [file]);
  assert.deepEqual(await distinctImages(clipboardImages(clipboard(items, [duplicate]))), [
    duplicate,
  ]);
  const second = new File(["different"], "Screenshot.png", { type: "image/png" });
  assert.equal((await distinctImages([file, duplicate, second])).length, 2);
  assert.deepEqual(
    clipboardImages(clipboard([{ ...imageItem(file), kind: "string", type: "text/plain" }], [])),
    [],
  );
});

function imageItem(file: File): DataTransferItem {
  return {
    kind: "file",
    type: file.type,
    getAsFile: () => file,
    getAsString() {},
    webkitGetAsEntry: () => null,
  };
}
function clipboard(
  items: DataTransferItem[],
  files: File[],
): Pick<DataTransfer, "items" | "files"> {
  return {
    items: Object.assign(items, {
      add: () => null,
      clear: () => {
        items.length = 0;
      },
      remove: (index: number) => {
        items.splice(index, 1);
      },
    }),
    files: Object.assign(files, { item: (index: number) => files[index] ?? null }),
  };
}

test("single-image paste reads no bytes and works without secure-context crypto", async (t) => {
  const file = new File(["actual image content"], "Screenshot.png", { type: "image/png" });
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: {} });
  t.after(() => Object.defineProperty(globalThis, "crypto", original));
  file.arrayBuffer = async () => {
    throw new Error("Preview must not wait for a byte read");
  };
  assert.deepEqual(await distinctImages([file]), [file]);
  const first = new File(["first"], "a.png", { type: "image/png" });
  const other = new File(["other"], "a.png", { type: "image/png" });
  const copy = new File(["first"], "copy.png", { type: "image/png" });
  assert.deepEqual(await distinctImages([first, other, copy]), [first, other]);
});

test("one clipboard image is acquired once from files, with items as fallback", async () => {
  const file = new File(["pixels"], "Screenshot.png", { type: "image/png" });
  const duplicate = new File(["pixels"], "image.png", { type: "image/png" });
  const extracted = clipboardImages(clipboard([imageItem(duplicate)], [file]));
  assert.equal(extracted.length, 1);
  assert.equal(await extracted[0]!.text(), "pixels");
  assert.deepEqual(clipboardImages(clipboard([imageItem(duplicate)], [])), [duplicate]);
});
