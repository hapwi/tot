import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { runtimeSource } from "../src/runtime-source.ts";

const source = runtimeSource(
  readFileSync(new URL("../vendor/tot-chat/web/theme-init.ts", import.meta.url), "utf8"),
);
test("emitted native theme bootstrap inherits the same-origin shell palette before React loads", () => {
  const properties = new Map<string, string>();
  const root = {
    dataset: {} as Record<string, string>,
    style: {
      backgroundColor: "",
      setProperty: (key: string, value: string) => properties.set(key, value),
    },
    classList: {
      toggle: (key: string, value: boolean) => {
        assert.equal(key, "dark");
        assert.equal(value, true);
      },
    },
  };
  const shell = { classList: { contains: (key: string) => key === "dark" } };
  const document = {
    documentElement: root,
    querySelector: (selector: string) => {
      assert.equal(selector, 'meta[name="theme-color"]');
      return { setAttribute: (key: string, value: string) => properties.set(key, value) };
    },
  };
  const parent = {
    location: { origin: "https://tot.example" },
    document: { documentElement: shell },
    getComputedStyle: (element: unknown) => {
      assert.equal(element, shell);
      return {
        getPropertyValue: (key: string) => (key === "--background" ? " #101010 " : " #fafafa "),
      };
    },
  };
  runInNewContext(source, {
    window: { parent },
    location: { origin: "https://tot.example" },
    document,
  });
  assert.deepEqual(root.dataset, { totEmbedded: "true", themeSelected: "true" });
  assert.equal(root.style.backgroundColor, "#101010");
  assert.deepEqual(
    [...properties],
    [
      ["--boot-background", "#101010"],
      ["--boot-foreground", "#fafafa"],
      ["content", "#101010"],
    ],
  );
});
test("emitted native theme bootstrap keeps the standalone theme when parent access is unavailable", () => {
  let touched = false;
  const parent = {
    get location(): never {
      throw new Error("Cross-origin parent");
    },
  };
  runInNewContext(source, {
    window: { parent },
    location: { origin: "https://tot.example" },
    document: {
      get documentElement() {
        touched = true;
        return {};
      },
    },
  });
  assert.equal(touched, false);
  const window: { parent?: unknown } = {};
  window.parent = window;
  runInNewContext(source, { window });
});
