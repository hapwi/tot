import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../src/theme-init.ts", import.meta.url), "utf8");
function boot(saved: string | boolean | null, systemDark: string | boolean, unavailable = false) {
  const root = {
    style: {},
    dataset: {},
    classList: {
      toggle(name: string | number, value) {
        root[name] = value;
      },
    },
  };
  const metas = [{}, {}],
    manifest = {};
  const element = (attributes) => ({
    setAttribute(name: string | number, value) {
      attributes[name] = value;
    },
    removeAttribute(name: string | number) {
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
      querySelectorAll: () => metas.map(element),
      querySelector: () => element(manifest),
    },
  });
  return { root, metas, manifest };
}

for (const [theme, systemDark, dark] of [
  ["dark", false, true],
  ["light", true, false],
  ["system", true, true],
  ["system", false, false],
]) {
  test(`first paint respects ${theme} with system dark ${systemDark}`, () => {
    const result = boot(JSON.stringify({ theme, color: "violet" }), systemDark);
    const background = dark ? "#18191c" : "#f7f9fc";
    assert.equal(result.root.style.backgroundColor, background);
    assert.equal(result.root.style.colorScheme, dark ? "dark" : "light");
    assert.equal(result.root.dark, dark);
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
  ]) {
    assert.equal(boot(saved, true, unavailable).root.style.backgroundColor, "#18191c");
    assert.equal(boot(saved, false, unavailable).root.style.backgroundColor, "#f7f9fc");
  }
});
