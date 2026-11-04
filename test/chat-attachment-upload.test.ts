import test from "node:test";
import assert from "node:assert/strict";
import { uploadChatAttachment } from "../web/src/lib/chat/attachment-upload.ts";

for (const previewFails of [false, true]) test(`acknowledged upload survives ${previewFails ? "a preview connection failure" : "preview success"}`, async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "https://tot.example" } });
  const xhr = globalThis.XMLHttpRequest;
  class Transfer extends EventTarget {
    upload = new EventTarget();
    status = 200;
    open() {}
    setRequestHeader() {}
    send() { queueMicrotask(() => { this.dispatchEvent(new Event("load")); this.dispatchEvent(new Event("loadend")); }); }
    abort() {}
  }
  globalThis.XMLHttpRequest = Transfer as never;
  t.after(() => {
    globalThis.XMLHttpRequest = xhr;
    if (original) Object.defineProperty(globalThis, "location", original);
    else Reflect.deleteProperty(globalThis, "location");
  });
  const calls: string[] = [];
  const session = { environmentId: "environment", thread: { rpc: { request: async (tag: string) => {
    calls.push(tag);
    if (tag === "attachments.createUploadUrl") return { attachmentId: "uploaded-image", relativeUrl: "/api/attachments/upload/signed" };
    if (previewFails) throw new Error("Connection closed during preview lookup");
    return { relativeUrl: "/api/assets/signed" };
  } } } };
  const result = await uploadChatAttachment(session as never, new File(["original bytes"], "image.png", { type: "image/png" }), () => {}).done;
  assert.equal(result.nativeAttachmentId, "uploaded-image");
  assert.equal(result.environmentId, "environment");
  assert.equal(result.url, previewFails ? "" : "https://tot.example/api/assets/signed");
  assert.deepEqual(calls, ["attachments.createUploadUrl", "assets.createUrl"]);
});
