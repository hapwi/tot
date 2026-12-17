import test from "node:test";
import assert from "node:assert/strict";

import { appearances, companionChoices, legacyCompanionChoices, normalizeAppearance, normalizeColor, parseAppearance, resolveCompanionChoices, resolveCompanionSave } from "../src/shared/companion.ts";

test("retired and unknown appearances resolve to Pebble without dropping valid choices", () => {
  assert.deepEqual(appearances, ["pebble", "bloom", "drop"]);
  for (const retired of ["orbit", "seed", "cushion", "sprout", "comet", "fold", "bean"]) {
    assert.equal(normalizeAppearance(retired), "pebble");
    assert.deepEqual(resolveCompanionSave({ appearance: retired, color: "rose" }, {}), {
      appearance: "pebble",
      color: "rose",
    });
  }
  assert.equal(normalizeAppearance("bloom"), "bloom");
  assert.equal(normalizeAppearance("drop"), "drop");
  for (const bad of ["unknown", "constructor", 3, null, undefined])
    assert.equal(normalizeAppearance(bad), "pebble");
  assert.equal(parseAppearance("unknown"), undefined);
  assert.equal(normalizeColor("rose"), "rose");
  assert.equal(normalizeColor("toString"), "blue");
});

// 0.5.0-alpha.4 saved through this request shape: the whole preferences object, appearance and
// colour included, and rejected any ID outside its own allowlist.
const savedByOldHost = { appearance: "orbit", color: "blue", nickname: "Tot", motion: true };

test("saves from an older host's shape work for Pebble and Loop and its four colors", () => {
  for (const appearance of legacyCompanionChoices.appearances)
    for (const color of legacyCompanionChoices.colors)
      assert.deepEqual(resolveCompanionSave(savedByOldHost, { appearance, color }), {
        appearance,
        color,
      });
  assert.deepEqual(resolveCompanionSave(savedByOldHost, { motion: false } as never), {
    appearance: "pebble",
    color: "blue",
  });
});

test("this host saves every appearance and color, and still rejects anything else", () => {
  assert.equal(resolveCompanionSave(savedByOldHost, { appearance: "drop" })?.appearance, "drop");
  for (const appearance of companionChoices.appearances) {
    for (const color of companionChoices.colors)
      assert.deepEqual(resolveCompanionSave(undefined, { appearance, color }), {
        appearance,
        color,
      });
  }
  for (const input of [
    { appearance: "unknown" },
    { color: "magenta" },
    { color: 3 },
    { appearance: null },
  ])
    assert.equal(resolveCompanionSave(savedByOldHost, input), undefined);
});

test("a host advertises every choice it saves, and older hosts fall back to what they saved", () => {
  assert.deepEqual(resolveCompanionChoices(companionChoices), companionChoices);
  for (const missing of [undefined, null, "drop", 7, {}, { appearances: "drop", colors: [] }])
    assert.deepEqual(resolveCompanionChoices(missing), legacyCompanionChoices);
  assert.deepEqual(
    resolveCompanionChoices({ appearances: ["drop", "knot", "pebble"], colors: ["sky", "x"] }),
    {
      appearances: ["pebble", "drop"],
      colors: ["sky"],
    },
  );
  for (const choice of legacyCompanionChoices.appearances)
    assert.ok(companionChoices.appearances.includes(choice));
  for (const choice of legacyCompanionChoices.colors)
    assert.ok(companionChoices.colors.includes(choice));
});
