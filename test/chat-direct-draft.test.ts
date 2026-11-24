import test from "node:test";
import assert from "node:assert/strict";
import { importFramedDraft, chatDraftKeys, nativeDraftPhotos } from "../web/src/lib/chat/draft.ts";
import { attachTaskReference } from "../web/src/lib/task-context.ts";
import {
  isPublishedHtmlItem,
  publishedHtmlReference,
  readHtmlRenderImageRequest,
  readHtmlRenderContentHeight,
} from "../web/src/lib/chat/visual.ts";

function storage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}
const file = {
  id: "file",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 12,
  attachmentId: "saved",
  environmentId: "env",
};
test("draft import selects the exact conversation once and retains its original record", () => {
  const saved = storage();
  const reference = {
    taskId: "task",
    title: "Task",
    workIds: ["work"],
    threadIds: ["worker"],
    projectId: "project",
    project: "Project",
  };
  const original = JSON.stringify({
    state: {
      draftsByThreadKey: {
        "env:thread": { prompt: attachTaskReference("My draft", reference), files: [file] },
        "other:thread": { prompt: "Other environment" },
      },
    },
    version: 9,
  });
  saved.setItem("t3code:composer-drafts:v1", original);
  importFramedDraft(saved, "env", "thread");
  const keys = chatDraftKeys("env", "thread");
  assert.equal(saved.getItem(keys.text), "My draft");
  assert.equal(JSON.parse(saved.getItem(keys.task)!).taskId, "task");
  assert.equal(JSON.parse(saved.getItem(keys.photos)!)[0].nativeAttachmentId, "saved");
  saved.setItem(keys.text, "Edited locally");
  importFramedDraft(saved, "env", "thread");
  assert.equal(saved.getItem(keys.text), "Edited locally");
  assert.equal(saved.getItem("t3code:composer-drafts:v1"), original);
  assert.equal(saved.getItem(chatDraftKeys("other", "thread").text), null);
});
test("draft import respects machine-scoped storage and existing replacement drafts", () => {
  const saved = storage();
  const keys = chatDraftKeys("env", "thread");
  saved.setItem(
    "t3code:composer-drafts:v1",
    JSON.stringify({
      state: { draftsByThreadKey: { "env:thread": { prompt: "Saved", files: [file] } } },
    }),
  );
  saved.setItem(`machine:${keys.text}`, "Current");
  importFramedDraft(saved, "env", "thread", (key) => `machine:${key}`);
  assert.equal(saved.getItem(`machine:${keys.text}`), "Current");
  assert.equal(saved.getItem(keys.text), null);
  assert.ok(saved.getItem(`machine:${keys.photos}`));
});
test("missing file bytes require reattachment; same-environment native IDs and images remain usable", () => {
  const photos = nativeDraftPhotos(
    {
      files: [
        file,
        { ...file, id: "remote", environmentId: "other" },
        { ...file, id: "missing", attachmentId: undefined },
      ],
      attachments: [
        {
          id: "image",
          name: "image.png",
          mimeType: "image/png",
          sizeBytes: 4,
          dataUrl: "data:image/png;base64,aGVsbG8=",
        },
      ],
    },
    "env",
  );
  assert.equal(photos[0].type, "image");
  assert.equal(photos[1].needsReattach, undefined);
  assert.equal(photos[2].needsReattach, true);
  assert.equal(photos[3].needsReattach, true);
});
test("storage exhaustion retains the original draft and reports a recoverable import warning", () => {
  const saved = storage();
  const original = JSON.stringify({
    state: { draftsByThreadKey: { "env:thread": { prompt: "Retain me", files: [file] } } },
  });
  saved.setItem("t3code:composer-drafts:v1", original);
  assert.match(
    importFramedDraft(
      {
        getItem: saved.getItem,
        setItem() {
          throw Error("Quota exceeded");
        },
      },
      "env",
      "thread",
    )!,
    /retained/,
  );
  assert.equal(saved.getItem("t3code:composer-drafts:v1"), original);
});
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

test("saved native excerpts and stashed future context records keep their prompt identities", async () => {
  const { draftContextRecords, contextId } = await import("../web/src/lib/chat/draft-context.ts");
  const saved = storage();
  const thread = {
    version: 1,
    kind: "thread",
    contextId: "thread_ref",
    label: "Other thread",
    environmentId: "env",
    threadId: "other",
    title: "Other thread",
  };
  const terminal = {
    id: "terminal-1",
    terminalId: "shell",
    terminalLabel: "Shell",
    lineStart: 1,
    lineEnd: 2,
    text: "first\r\nsecond",
  };
  saved.setItem(
    "t3code:composer-drafts:v1",
    JSON.stringify({
      state: {
        draftsByThreadKey: {
          "env:thread": {
            prompt: "Check the attached excerpts",
            threadContexts: [thread],
            terminalContexts: [terminal],
          },
        },
      },
    }),
  );
  importFramedDraft(saved, "env", "thread");
  const records = JSON.parse(saved.getItem(chatDraftKeys("env", "thread").context)!);
  assert.deepEqual(records[0], thread);
  assert.equal(records[1].contextId, "terminal_terminal-1");
  assert.equal(records[1].text, "first\nsecond");
  assert.equal(contextId("image", "native-photo"), "image_native-photo");
  const future = { version: 2, kind: "future-context", contextId: "future", text: "Retained" };
  assert.deepEqual(draftContextRecords({ records: [future] }), [future]);
});

test("annotation notes survive send, draft reuse and historical message display", async () => {
  const { draftContextRecords } = await import("../web/src/lib/chat/draft-context.ts");
  const { annotationMessageText, withAnnotationLinks } =
    await import("../web/src/lib/chat/browser-references.ts");
  const comment = "Align the [Overview] button.\nKeep its current color.";
  const records = draftContextRecords({
    previewAnnotations: [
      { id: "first", comment, pageUrl: "https://example.test" },
      { id: "second", comment: "Reduce the gap.", pageUrl: "https://example.test" },
    ],
  });
  const body = withAnnotationLinks("Please review.", records);
  assert.match(body, /t3-context:\/\/v1\/preview-annotation\/preview-annotation_first/);
  assert.equal(withAnnotationLinks(body, records), body);
  assert.equal(
    annotationMessageText(body, { records }),
    "Please review.\n\n" + comment + "\n\nReduce the gap.",
  );
  assert.equal(annotationMessageText("", { records }), comment + "\n\nReduce the gap.");
  assert.equal(
    annotationMessageText(withAnnotationLinks("", [records[0]]), { records: [records[0]] }),
    comment,
  );
});
