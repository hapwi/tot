import test from "node:test";
import assert from "node:assert/strict";
import { composerEnterSubmits } from "../web/src/lib/composer-key.ts";

test("mobile Return always adds a line; desktop Enter retains send and composition guards", () => {
  const enter = { key: "Enter", shiftKey: false };
  for (const event of [
    enter,
    { ...enter, shiftKey: true },
    { ...enter, ctrlKey: true },
    { ...enter, metaKey: true },
  ])
    assert.equal(composerEnterSubmits(event, true), false);
  assert.equal(composerEnterSubmits(enter, false), true);
  for (const event of [
    { ...enter, shiftKey: true },
    { ...enter, isComposing: true },
    { ...enter, keyCode: 229 },
    { ...enter, repeat: true },
    { ...enter, key: "a" },
  ])
    assert.equal(composerEnterSubmits(event, false), false);
});
