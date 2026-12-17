import test from "node:test";
import assert from "node:assert/strict";

import {
  appThemeIds,
  appThemeLabels,
  normalizeAppTheme,
  parseAppTheme,
  resolveThemePair,
  resolveThemePairSave,
} from "../src/shared/app-themes.ts";

test("Tot is the default, followed by every bundled T3 Code theme", () => {
  assert.deepEqual(
    appThemeIds.map((id) => appThemeLabels[id]),
    ["Tot", "T3 Code", "T3 Chat"],
  );
  assert.equal(normalizeAppTheme(undefined), "tot-bot");
  assert.equal(normalizeAppTheme("t3-chat-dark"), "tot-bot");
  assert.equal(parseAppTheme("light"), undefined);
  for (const retired of ["grove", "ocean", "ember", "iris"]) {
    assert.deepEqual(resolveThemePair({ palette: retired }), { light: "tot-bot", dark: "tot-bot" });
  }
});

test("light and dark themes are saved independently, and earlier single choices still load", () => {
  assert.deepEqual(resolveThemePair(undefined), { light: "tot-bot", dark: "tot-bot" });
  assert.deepEqual(resolveThemePair({ palette: "t3-code" }), { light: "t3-code", dark: "t3-code" });
  assert.deepEqual(resolveThemePair({ palette: "t3-code", darkPalette: "t3-chat" }), {
    light: "t3-code",
    dark: "t3-chat",
  });
  assert.deepEqual(resolveThemePair({ lightPalette: "retired", darkPalette: "t3-chat" }), {
    light: "tot-bot",
    dark: "t3-chat",
  });
  const stored = { lightPalette: "tot-bot", darkPalette: "t3-chat" };
  assert.deepEqual(resolveThemePairSave(stored, {}), { light: "tot-bot", dark: "t3-chat" });
  assert.deepEqual(resolveThemePairSave(stored, { darkPalette: "t3-code" }), {
    light: "tot-bot",
    dark: "t3-code",
  });
  assert.deepEqual(resolveThemePairSave(stored, { palette: "t3-code" }), {
    light: "t3-code",
    dark: "t3-code",
  });
  assert.equal(resolveThemePairSave(stored, { lightPalette: "nope" }), undefined);
  assert.equal(resolveThemePairSave(stored, { palette: 3 }), undefined);
});
