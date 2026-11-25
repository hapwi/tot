import test from "node:test";
import assert from "node:assert/strict";
import { workbenchActionShortcut, workbenchActionKeys } from "../src/shared/workbench-shortcuts.ts";

test("work area actions use distinct primary modifier plus Shift chords", () => {
  for (const [action, key] of Object.entries(workbenchActionKeys)) {
    const input = { key: key.toUpperCase(), primary: true, shift: true, alt: false };
    assert.equal(workbenchActionShortcut(input), action);
    assert.equal(workbenchActionShortcut({ ...input, primary: false }), undefined);
    assert.equal(workbenchActionShortcut({ ...input, shift: false }), undefined);
    assert.equal(workbenchActionShortcut({ ...input, alt: true }), undefined);
  }
  assert.equal(workbenchActionShortcut({ key: "m", primary: true, shift: true, alt: false }), undefined);
});
