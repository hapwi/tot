import { runtimeSource } from "../src/runtime-source.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = runtimeSource(
  readFileSync(new URL("../src/theme-init.ts", import.meta.url), "utf8"),
);
function boot(saved: string | null, systemDark: boolean, unavailable = false, phone = false) {
  const classes: Record<string, boolean> = {};
  const style: Partial<CSSStyleDeclaration> = {},
    dataset: Record<string, string> = {};
  const root = {
    style,
    dataset,
    classList: {
      toggle(name: string, value: boolean) {
        classes[name] = value;
      },
    },
  };
  const metas: Record<string, string>[] = [{}, {}],
    manifest: Record<string, string> = {},
    statusBar: Record<string, string> = {};
  const element = (attributes: Record<string, string>) => ({
    setAttribute(name: string, value: string) {
      attributes[name] = value;
    },
    removeAttribute(name: string) {
      delete attributes[name];
    },
  });
  runInNewContext(source, {
    localStorage: {
      getItem() {
        if (unavailable) throw new Error("Storage denied");
        return saved;
      },
    },
    matchMedia: (query: string) => ({ matches: query.includes("max-width") ? phone : systemDark }),
    document: {
      documentElement: root,
      head: { append() {} },
      createElement: () => ({}),
      querySelectorAll: () => metas.map(element),
      querySelector: (query: string) =>
        element(query.includes("status-bar") ? statusBar : manifest),
    },
  });
  return { root, metas, manifest, classes, statusBar };
}

for (const [theme, systemDark, dark] of [
  ["dark", false, true],
  ["light", true, false],
  ["system", true, true],
  ["system", false, false],
] as const) {
  test(`first paint respects ${theme} with system dark ${systemDark}`, () => {
    const result = boot(JSON.stringify({ theme, color: "violet" }), systemDark);
    const background = dark ? "oklch(0.22645 0 0)" : "oklch(0.952131 0 0)";
    assert.equal(result.root.style.backgroundColor, background);
    assert.equal(result.root.style.colorScheme, dark ? "dark" : "light");
    assert.equal(result.classes.dark, dark);
    assert.equal(result.root.dataset.totColor, "violet");
    assert.deepEqual(result.metas, [{ content: background }, { content: background }]);
    assert.equal(
      result.manifest.href,
      dark ? "/manifest.webmanifest" : "/manifest-light.webmanifest",
    );
  });
}

test("invalid or unavailable saved preferences still paint the system theme", () => {
  for (const [saved, unavailable] of [
    ["{", false],
    [null, true],
    ["null", false],
  ] as const) {
    assert.equal(boot(saved, true, unavailable).root.style.backgroundColor, "oklch(0.22645 0 0)");
    assert.equal(boot(saved, false, unavailable).root.style.backgroundColor, "oklch(0.952131 0 0)");
  }
});

for (const dark of [true, false]) {
  test(`phone first paint matches the ${dark ? "dark" : "light"} thread and status contrast`, () => {
    const result = boot(JSON.stringify({ theme: dark ? "dark" : "light" }), !dark, false, true);
    const background = dark ? "oklch(0.191251 0 0)" : "oklch(0.973146 0 0)";
    assert.equal(result.root.style.backgroundColor, background);
    assert.deepEqual(result.metas, [{ content: background }, { content: background }]);
    assert.equal(result.statusBar.content, dark ? "black-translucent" : "default");
  });
}
