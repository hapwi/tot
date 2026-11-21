import assert from "node:assert/strict";
import test from "node:test";
import { messageTaskReference } from "../web/src/lib/chat/task-references.ts";
import { attachTaskReference } from "../web/src/lib/task-context.ts";

test("an older message keeps its own exact task reference and a plain message has none", () => {
  const reference = { taskId: "task-1", title: "Fix the header", projectId: null, project: "", workIds: [], threadIds: [] };
  const text = attachTaskReference("Please also fix the color", reference as never);
  assert.equal(messageTaskReference(text)?.taskId, "task-1");
  assert.equal(messageTaskReference("A plain follow-up"), null);
});
