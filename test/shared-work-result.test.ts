import assert from "node:assert/strict";
import test from "node:test";
import { formatSharedWorkResult } from "../src/chat/shared-work-result.ts";

test("compact Shared Work exposes one JSON result through the provider text paths", () => {
  const value = {
    revision: 7,
    assignments: [{ id: "review", evidence: "checked" }],
    workspaceMessages: [{ cursor: 41, text: "Résumé 🧪" }],
    workspaceDiscussion: { nextAfter: 41, hasMore: false },
  };
  const wire = JSON.parse(JSON.stringify(formatSharedWorkResult(value, "compact")));
  const expected = [
    {
      type: "text",
      text: '{"revision":7,"assignments":[{"id":"review","evidence":"checked"}],"workspaceMessages":[{"cursor":41,"text":"Résumé 🧪"}],"workspaceDiscussion":{"nextAfter":41,"hasMore":false}}',
    },
  ];
  assert.deepEqual(wire, { content: expected });

  const codexOutput = wire.structuredContent ?? wire.content;
  assert.deepEqual(codexOutput, expected);
  const claudeText = wire.content.map((block: { type: string; text: string }) => {
    assert.equal(block.type, "text");
    return block.text;
  });
  assert.deepEqual(claudeText.map((text: string) => JSON.parse(text)), [value]);
});

test("omitted and explicit legacy formats keep both representations", () => {
  const value = { posted: true, workspaceMessages: [{ cursor: 13, text: "Reviewed." }] };
  const expected = {
    content: [
      { type: "text", text: '{"posted":true,"workspaceMessages":[{"cursor":13,"text":"Reviewed."}]}' },
    ],
    structuredContent: value,
  };

  assert.deepEqual(formatSharedWorkResult(value), expected);
  assert.deepEqual(formatSharedWorkResult(value, "legacy"), expected);
});

test("Shared Work errors keep the non-JSON diagnostic and isError flag", () => {
  const diagnostic = "Use a current file version.";
  const expected = { isError: true, content: [{ type: "text", text: diagnostic }] };

  for (const format of [undefined, "legacy", "compact"]) {
    assert.deepEqual(formatSharedWorkResult(diagnostic, format), expected);
  }
});

test("the same Shared Work object uses fewer serialized MCP result bytes in compact mode", () => {
  const value = { revision: 7, text: "é🧪".repeat(512) };
  const legacy = formatSharedWorkResult(value);
  const compact = formatSharedWorkResult(value, "compact");

  assert.deepEqual(compact.content, legacy.content);
  assert.deepEqual(JSON.parse(compact.content[0]!.text), value);
  assert.equal(Buffer.byteLength(JSON.stringify(legacy)), 6258);
  assert.equal(Buffer.byteLength(JSON.stringify(compact)), 3141);
});
