import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { runtimeSource } from "../src/runtime-source.ts";
import {
  appearances,
  companionBodies,
  companionColors,
  companionChoices,
  companionPalette,
  legacyCompanionChoices,
  normalizeAppearance,
  normalizeColor,
  parseAppearance,
  resolveCompanionChoices,
  resolveCompanionSave,
} from "../src/shared/companion.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const themeInit = runtimeSource(read("../src/theme-init.ts"));

function firstPaint(saved: unknown) {
  const dataset: Record<string, string> = {};
  const preloads: Record<string, string>[] = [];
  const element = { setAttribute() {}, removeAttribute() {} };
  runInNewContext(themeInit, {
    localStorage: { getItem: () => JSON.stringify(saved) },
    matchMedia: () => ({ matches: false }),
    document: {
      documentElement: { style: {}, dataset, classList: { toggle() {} } },
      head: { append: (link: Record<string, string>) => preloads.push(link) },
      createElement: () => ({}),
      querySelectorAll: () => [element],
      querySelector: () => element,
    },
  });
  return { color: dataset.totColor, href: preloads[0]?.href };
}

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

test("first paint matches the shared palette and artwork", () => {
  for (const appearance of appearances)
    assert.equal(
      firstPaint({ appearance, color: "blue" }).href,
      `/assets/${companionBodies[appearance]}`,
    );
  for (const appearance of ["orbit", "seed", "bean", "unknown", "constructor"])
    assert.equal(firstPaint({ appearance }).href, `/assets/${companionBodies.pebble}`);
  for (const color of companionColors) assert.equal(firstPaint({ color }).color, color);
  assert.equal(firstPaint({ color: "magenta" }).color, "blue");
  assert.equal(firstPaint({ color: "constructor" }).color, "blue");
});

test("the stylesheet gives every palette colour its accent and nothing else", () => {
  const css = read("../web/src/index.css");
  const accents = [
    ...css.matchAll(/:root\[data-tot-color="(\w+)"\]\s*\{\s*--tot-accent:\s*(#\w+);/g),
  ];
  const found = Object.fromEntries(accents.map(([, id, hex]) => [id, hex]));
  const expected = Object.fromEntries(
    companionColors.filter((id) => id !== "blue").map((id) => [id, companionPalette[id].accent]),
  );
  assert.deepEqual(found, expected);
  assert.match(css, new RegExp(`--tot-accent: ${companionPalette.blue.accent};`));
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
    const body = companionBodies[appearance];
    const asset = readFileSync(new URL(`../public/assets/${body}`, import.meta.url));
    if (body.endsWith(".png")) {
      assert.equal(asset.toString("hex", 0, 8), "89504e470d0a1a0a");
      assert.equal(asset[25], 6, "Generated body keeps its alpha channel");
    } else {
      assert.equal(asset.toString("ascii", 0, 4), "RIFF");
      assert.equal(asset.toString("ascii", 8, 12), "WEBP");
    }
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
