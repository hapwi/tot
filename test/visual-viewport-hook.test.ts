import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { visualViewportBounds } from "../web/src/lib/visual-viewport.ts";

// Exercise the actual hook's event/animation lifecycle without pretending this simulates WebKit's
// rendering. A phone check is still needed for the installed PWA's native safe-area clipping.
function mount(mobile = true, standalone = mobile, webkit = true) {
  const events = () => {
    const listeners = new Map<string, Set<() => void>>();
    return {
      addEventListener(name: string, callback: () => void) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name)!.add(callback);
      },
      removeEventListener(name: string, callback: () => void) {
        listeners.get(name)?.delete(callback);
      },
      dispatch(name: string) {
        for (const callback of listeners.get(name) ?? []) callback();
      },
    };
  };
  const styles = new Map<string, string>();
  const attributes = new Set<string>();
  const root = {
    clientHeight: 844,
    style: {
      setProperty: (name: string, value: string) => styles.set(name, value),
      removeProperty: (name: string) => styles.delete(name),
    },
    toggleAttribute: (name: string, on: boolean) =>
      on ? attributes.add(name) : attributes.delete(name),
    removeAttribute: (name: string) => attributes.delete(name),
  };
  const viewport = { ...events(), height: 844, offsetTop: 0, scale: 1 };
  const scrolls: number[] = [];
  const window = {
    ...events(),
    visualViewport: viewport,
    CSS: { supports: () => webkit },
    scrollY: 0,
    matchMedia: (query: string) => ({
      matches: query === "(display-mode: standalone)" ? standalone : mobile,
    }),
    scrollTo: (_x: number, y: number) => {
      scrolls.push(y);
      window.scrollY = y;
    },
  };
  const document = {
    ...events(),
    documentElement: root,
    activeElement: null as { tagName: string } | null,
  };
  const frames = new Map<number, () => void>();
  let sequence = 0,
    cleanup: () => void = () => {};
  const source = readFileSync(
    new URL("../web/src/hooks/use-visual-viewport.ts", import.meta.url),
    "utf8",
  )
    .replace(/^import .*;\n/gm, "")
    .replace("export function", "function");
  runInNewContext(stripTypeScriptTypes(source) + "\nuseVisualViewport();", {
    window,
    document,
    HTMLElement: class {},
    visualViewportBounds,
    useEffect: (effect: () => () => void) => {
      cleanup = effect();
    },
    requestAnimationFrame: (callback: () => void) => {
      frames.set(++sequence, callback);
      return sequence;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  });
  return {
    styles,
    scrolls,
    attributes,
    viewport,
    document,
    window,
    cleanup,
    frame() {
      const current = [...frames];
      frames.clear();
      for (const [, callback] of current) callback();
    },
    get pendingFrames() {
      return frames.size;
    },
  };
}

test("mobile returns to the dynamic CSS frame after keyboard dismissal and resume", () => {
  const app = mount();
  assert.equal(app.styles.has("--tot-viewport-height"), false);
  for (let focus = 0; focus < 3; focus++) {
    app.viewport.height = 500;
    app.viewport.offsetTop = 344;
    app.document.activeElement = { tagName: "TEXTAREA" };
    app.document.dispatch("focusin");
    app.frame();
    app.frame();
    assert.equal(app.styles.get("--tot-viewport-height"), "500px");
    assert.equal(app.styles.get("--tot-viewport-top"), "344px");
    assert.ok(app.attributes.has("data-keyboard"));
    assert.ok(app.attributes.has("data-keyboard-accessory"));
    app.viewport.height = 810;
    app.window.scrollY = 34;
    app.document.activeElement = null;
    app.document.dispatch("focusout");
    app.window.dispatch("pageshow");
    app.frame();
    app.frame();
    assert.equal(app.styles.has("--tot-viewport-height"), false);
    assert.equal(app.styles.has("--tot-viewport-top"), false);
    assert.equal(app.attributes.has("data-keyboard"), false);
    assert.equal(app.attributes.has("data-keyboard-accessory"), false);
    assert.equal(app.window.scrollY, 0);
  }
  app.cleanup();
  assert.equal(app.styles.size, 0);
  assert.equal(app.pendingFrames, 0);
});

test("late Safari geometry gets one settling frame; desktop and zoom stay unchanged", () => {
  const app = mount();
  app.document.activeElement = { tagName: "TEXTAREA" };
  app.viewport.height = 500;
  app.viewport.dispatch("resize");
  app.frame();
  app.viewport.offsetTop = 344; // Safari updates this without another resize event.
  app.frame();
  assert.equal(app.styles.get("--tot-viewport-top"), "344px");
  assert.equal(app.pendingFrames, 0, "no perpetual animation-frame polling");
  app.viewport.scale = 2;
  app.viewport.height = 250;
  app.viewport.dispatch("resize");
  app.frame();
  app.frame();
  assert.equal(app.styles.get("--tot-viewport-height"), "500px");
  app.cleanup();
  const desktop = mount(false);
  assert.equal(desktop.styles.size, 0);
  desktop.cleanup();
});

test("standalone resting safe-area and stale keyboard measurements cannot lift the composer", () => {
  const app = mount();
  for (const height of [751, 700, 500]) {
    app.viewport.height = height;
    app.viewport.offsetTop = 100;
    app.window.dispatch("pageshow");
    app.frame();
    app.frame();
    assert.equal(app.styles.has("--tot-viewport-height"), false);
    assert.equal(app.styles.has("--tot-viewport-top"), false);
    assert.equal(app.attributes.has("data-keyboard"), false);
  }
  app.cleanup();
});

test("standalone absolute bounds follow document coordinates without forcing focus scroll", () => {
  const app = mount();
  app.document.activeElement = { tagName: "TEXTAREA" };
  app.viewport.height = 500;
  app.viewport.offsetTop = 344;
  for (const scroll of [34, 200, 688]) {
    app.window.scrollY = scroll;
    app.window.dispatch("scroll");
    app.frame();
    app.frame();
    assert.equal(app.window.scrollY, scroll);
    assert.equal(app.scrolls.length, 0, "never fight native focus scrolling");
    assert.equal(app.styles.get("--tot-document-top"), `${scroll + 344}px`);
    assert.equal(app.styles.get("--tot-viewport-top"), "344px");
    assert.equal(app.styles.get("--tot-viewport-height"), "500px");
  }
  app.document.activeElement = null;
  app.viewport.height = 782;
  app.document.dispatch("focusout");
  app.frame();
  app.frame();
  assert.equal(
    app.styles.has("--tot-viewport-height"),
    false,
    "the full CSS document resumes, not the shortened visual height",
  );
  app.cleanup();
});

test("blur retains visible bounds until the keyboard finishes dismissing", () => {
  const app = mount();
  app.document.activeElement = { tagName: "TEXTAREA" };
  app.viewport.height = 500;
  app.document.dispatch("focusin");
  app.frame();
  app.frame();
  app.document.activeElement = null;
  app.document.dispatch("focusout");
  app.frame();
  app.frame();
  assert.equal(app.styles.get("--tot-viewport-height"), "500px");
  assert.ok(app.attributes.has("data-keyboard"));
  assert.ok(app.attributes.has("data-keyboard-accessory"));
  app.viewport.height = 844;
  app.viewport.dispatch("resize");
  app.frame();
  app.frame();
  assert.equal(app.styles.has("--tot-viewport-height"), false);
  assert.equal(app.styles.has("--tot-document-top"), false);
  assert.equal(app.attributes.has("data-keyboard"), false);
  app.cleanup();
});

test("a resized keyboard viewport only reserves the accessory area for touch WebKit", () => {
  for (const [mobile, webkit] of [[true, false], [false, true]]) {
    const app = mount(mobile, false, webkit);
    app.document.activeElement = { tagName: "TEXTAREA" };
    app.viewport.height = 500;
    app.viewport.dispatch("resize");
    app.frame();
    app.frame();
    assert.ok(app.attributes.has("data-keyboard"));
    assert.equal(app.attributes.has("data-keyboard-accessory"), false);
    app.cleanup();
  }
});
