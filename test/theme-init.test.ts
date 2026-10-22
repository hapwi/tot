import { runtimeSource } from "../src/runtime-source.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = runtimeSource(
  readFileSync(new URL("../src/theme-init.ts", import.meta.url), "utf8"),
);
function boot(saved: string | null, systemDark: boolean, unavailable = false) {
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
    manifest: Record<string, string> = {};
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
    matchMedia: () => ({ matches: systemDark }),
    document: {
      documentElement: root,
      head: { append() {} },
      createElement: () => ({}),
      querySelectorAll: () => metas.map(element),
      querySelector: () => element(manifest),
    },
  });
  return { root, metas, manifest, classes };
}

for (const [theme, systemDark, dark] of [
  ["dark", false, true],
  ["light", true, false],
  ["system", true, true],
  ["system", false, false],
] as const) {
  test(`first paint respects ${theme} with system dark ${systemDark}`, () => {
    const result = boot(JSON.stringify({ theme, color: "violet" }), systemDark);
    const background = dark ? "#18191c" : "#f7f9fc";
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
    assert.equal(boot(saved, true, unavailable).root.style.backgroundColor, "#18191c");
    assert.equal(boot(saved, false, unavailable).root.style.backgroundColor, "#f7f9fc");
  }
});
