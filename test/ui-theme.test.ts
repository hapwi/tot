import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { uiThemeCommand } from "../src/ui-theme.ts";
import { changeTopics } from "../src/state-feed.ts";

test("custom interface CSS sets, undoes, resets and refuses remote loads", async () => {
  const parent = await mkdtemp(join(tmpdir(), "tot-ui-theme-"));
  const store = new Store(join(parent, "data"));
  try {
    const read = () => uiThemeCommand(store, { action: "read" }) as { css: string; guide: string };
    assert.equal(read().css, "");
    assert.match(read().guide, /\[data-chat-composer-form\]/);

    uiThemeCommand(store, { action: "set", css: ":root { --radius: 1rem; }" });
    uiThemeCommand(store, { action: "set", css: ":root { --radius: 0; }" });
    assert.equal(read().css, ":root { --radius: 0; }");
    uiThemeCommand(store, { action: "undo" });
    assert.equal(read().css, ":root { --radius: 1rem; }");

    for (const css of [
      '@import "https://example.com/a.css";',
      "body { background: url(https://example.com/x.png); }",
      'body { background: image-set("https://example.com/x.png" 1x); }',
    ])
      assert.throws(() => uiThemeCommand(store, { action: "set", css }), /cannot load files/);
    uiThemeCommand(store, {
      action: "set",
      css: 'body { background: url("data:image/png;base64,AAAA"); }',
    });

    uiThemeCommand(store, { action: "reset" });
    assert.equal(read().css, "");
    assert.deepEqual(changeTopics("settings", "ui-theme"), ["preferences"]);
  } finally {
    store.close?.();
    await rm(parent, { recursive: true, force: true });
  }
});
