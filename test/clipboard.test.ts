import test from "node:test";
import assert from "node:assert/strict";
import { clipboardImages, distinctImages } from "../web/src/lib/clipboard-images.ts";

test("clipboard supports item-only screenshots and deduplicates overlapping files by bytes", async () => {
  const file = new File(["image"], "Screenshot.png", { type: "image/png" });
  const duplicate = new File(["image"], "image.png", { type: "image/png" });
  const items = [imageItem(file)];
  assert.deepEqual(clipboardImages(clipboard(items, [])), [file]);
  assert.deepEqual(await distinctImages(clipboardImages(clipboard(items, [duplicate]))), [file]);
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
