import test from "node:test";
import assert from "node:assert/strict";

import {
  isPublishedHtmlItem,
  publishedHtmlReference,
  readHtmlRenderImageRequest,
  readHtmlRenderContentHeight,
} from "../native-viewers/src/lib/chat/visual.ts";

test("published visuals accept only their structured envelope and bound dimensions", () => {
  assert.equal(
    publishedHtmlReference({ attachmentId: "arbitrary", title: "Unpublished", height: 100 }),
    undefined,
  );
  const reference = publishedHtmlReference({
    content: [
      {
        type: "text",
        text: JSON.stringify({
          htmlRender: {
            attachmentId: "published",
            title: "Diagram",
            height: 99999,
            heights: [[320, 500]],
            outline: "t1,1,1,1,1",
          },
        }),
      },
    ],
  });
  assert.equal(reference?.attachmentId, "published");
  assert.equal(reference?.height, 2000);
  assert.equal(
    readHtmlRenderImageRequest({
      jsonrpc: "2.0",
      method: "t3/notifications/open-image",
      params: { src: "javascript:alert(1)" },
    }),
    undefined,
  );
  assert.equal(
    readHtmlRenderContentHeight({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: -10 },
    }),
    undefined,
  );
});

test("streamed and compact T3 publications are visual rows, while previews and errors are not", () => {
  const result = { htmlRender: { attachmentId: "posted-html", title: "Usage", height: 400 } };
  const output = [{ type: "text", text: JSON.stringify(result) }];
  const item = { type: "dynamic_tool", status: "completed", toolName: "mcp__t3-code__html_render" };
  assert.deepEqual(publishedHtmlReference(output), result.htmlRender);
  // Codex keeps the configured Tot MCP server name in the persisted tool item.
  assert.equal(isPublishedHtmlItem({ ...item, toolName: "tot.html_render", output: result }), true);
  assert.equal(isPublishedHtmlItem({ ...item, toolName: "mcp__tot__html_render", output }), true);
  assert.equal(isPublishedHtmlItem({ ...item, toolName: "tot.html_preview", output }), false);
  assert.equal(isPublishedHtmlItem({ ...item, output }), true);
  assert.equal(isPublishedHtmlItem({ ...item, outputOmitted: true }), true);
  assert.equal(isPublishedHtmlItem({ ...item, status: "running", output }), false);
  assert.equal(
    isPublishedHtmlItem({ ...item, toolName: "mcp__other__html_render", output }),
    false,
  );
  assert.equal(isPublishedHtmlItem({ ...item, toolName: "t3-code.html_preview", output }), false);
  assert.equal(
    isPublishedHtmlItem({ ...item, output: { isError: true, structuredContent: result } }),
    false,
  );
  assert.equal(
    isPublishedHtmlItem({ ...item, outputOmitted: true, output: { isError: true } }),
    false,
  );
});
