import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { runtimeSource } from "../src/runtime-source.ts";
import {
  appearances,
  companionBodies,
  companionColors,
  companionPalette,
  normalizeAppearance,
  normalizeColor,
  parseAppearance,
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
  assert.equal(normalizeAppearance("orbit"), "pebble");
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
      `/assets/${companionBodies[appearance]}.webp`,
    );
  for (const appearance of ["orbit", "unknown", "constructor"])
    assert.equal(firstPaint({ appearance }).href, `/assets/${companionBodies.pebble}.webp`);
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
