import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { runtimeSource } from "../src/runtime-source.ts";
import {
  appThemeCss,
  appThemeIds,
  appThemeLabels,
  normalizeAppTheme,
  parseAppTheme,
  resolveThemePair,
  resolveThemePairSave,
  themeBackground,
  type AppThemeId,
} from "../src/shared/app-themes.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const themeInit = runtimeSource(read("../src/theme-init.ts"));

function firstPaint(saved: unknown, { dark, phone }: { dark: boolean; phone: boolean }) {
  const dataset: Record<string, string> = {};
  const style: Record<string, string> = {};
  const element = { setAttribute() {}, removeAttribute() {} };
  runInNewContext(themeInit, {
    localStorage: { getItem: () => JSON.stringify(saved) },
    matchMedia: (query: string) => ({
      matches: query.includes("prefers-color-scheme") ? dark : phone,
    }),
    document: {
      documentElement: { style, dataset, classList: { toggle() {} } },
      head: { append() {} },
      createElement: () => ({}),
      querySelectorAll: () => [element],
      querySelector: () => element,
    },
  });
  return {
    light: dataset.totLightTheme,
    dark: dataset.totDarkTheme,
    background: style.backgroundColor,
  };
}

test("Tot is the default, followed by every bundled T3 Code theme", () => {
  assert.deepEqual(
    appThemeIds.map((id) => appThemeLabels[id]),
    ["Tot", "T3 Code", "T3 Chat", "Grove", "Ocean", "Ember", "Iris"],
  );
  assert.equal(normalizeAppTheme(undefined), "tot-bot");
  assert.equal(normalizeAppTheme("t3-chat-dark"), "tot-bot");
  assert.equal(parseAppTheme("light"), undefined);
  assert.equal(parseAppTheme("grove"), "grove");
});

test("the stylesheet is rendered from the theme data", () => {
  assert.equal(read("../web/src/themes.css"), appThemeCss());
  assert.match(appThemeCss(), /data-tot-dark-theme="tot-bot"/);
});

test("light and dark themes are saved independently, and earlier single choices still load", () => {
  assert.deepEqual(resolveThemePair(undefined), { light: "tot-bot", dark: "tot-bot" });
  assert.deepEqual(resolveThemePair({ palette: "grove" }), { light: "grove", dark: "grove" });
  assert.deepEqual(resolveThemePair({ palette: "grove", darkPalette: "iris" }), {
    light: "grove",
    dark: "iris",
  });
  assert.deepEqual(resolveThemePair({ lightPalette: "retired", darkPalette: "ocean" }), {
    light: "tot-bot",
    dark: "ocean",
  });
  const stored = { lightPalette: "ember", darkPalette: "iris" };
  assert.deepEqual(resolveThemePairSave(stored, {}), { light: "ember", dark: "iris" });
  assert.deepEqual(resolveThemePairSave(stored, { darkPalette: "t3-chat" }), {
    light: "ember",
    dark: "t3-chat",
  });
  assert.deepEqual(resolveThemePairSave(stored, { palette: "grove" }), {
    light: "grove",
    dark: "grove",
  });
  assert.equal(resolveThemePairSave(stored, { lightPalette: "nope" }), undefined);
  assert.equal(resolveThemePairSave(stored, { palette: 3 }), undefined);
});

test("the first paint applies both saved themes and the shown one's background before the app loads", () => {
  for (const light of appThemeIds)
    for (const dark of [false, true])
      for (const phone of [false, true]) {
        const darkId: AppThemeId = light === "iris" ? "t3-code" : "iris";
        const paint = firstPaint(
          { theme: dark ? "dark" : "light", lightPalette: light, darkPalette: darkId },
          { dark, phone },
        );
        assert.equal(paint.light, light);
        assert.equal(paint.dark, darkId);
        assert.equal(paint.background, themeBackground(dark ? darkId : light, dark, phone), light);
      }
  const legacy = firstPaint({ theme: "dark", palette: "ember" }, { dark: true, phone: false });
  assert.deepEqual(legacy, {
    light: "ember",
    dark: "ember",
    background: themeBackground("ember", true, false),
  });
  const unknown = firstPaint({ lightPalette: "retired" }, { dark: false, phone: true });
  assert.equal(unknown.light, "tot-bot");
  assert.equal(unknown.background, themeBackground("tot-bot", false, true));
});

test("theme rules are no more specific than one class, so a saved custom style wins", () => {
  const selectors = appThemeCss().match(/^[^\s/].*(?= \{$)/gm) ?? [];
  assert.equal(selectors.length, appThemeIds.length * 2);
  for (const selector of selectors)
    assert.match(
      selector,
      /^:where\(html(?::not\(\.dark\)|\.dark)\)\[data-tot-(light|dark)-theme="[a-z0-9-]+"\]$/,
    );
});
