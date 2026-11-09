import test from "node:test";
import assert from "node:assert/strict";
import { chatMediaResource } from "../web/src/lib/chat/media.ts";

test("thread images resolve absolute, relative and file URL paths on their owning Tot host", () => {
  for (const [source,path] of [["/tmp/panel.png","/tmp/panel.png"], ["screens/panel.png","screens/panel.png"],
    ["file:///tmp/panel%20mobile.png","/tmp/panel mobile.png"], ["C:\\screens\\panel.png","C:\\screens\\panel.png"]]) {
    assert.deepEqual(chatMediaResource(source, "tot-chat:main"), { _tag:"media-file",threadId:"tot-chat:main",path });
  }
});
test("thread images never turn remote, executable or malformed URLs into local files", () => {
  for(const source of ["https://example.com/image.png","//other-host/image.png","file://other-host/image.png","javascript:alert(1)","data:image/png;base64,abc","file:///tmp/%zz.png","/tmp/bad\u0000.png"])
    assert.equal(chatMediaResource(source,"thread"),null,source);
  assert.equal(chatMediaResource("/tmp/panel.png",""),null);
});
