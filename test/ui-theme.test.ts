import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { uiThemeCommand } from "../src/ui-theme.ts";
import {
  customizeRequest,
  personaInvocation,
  retainedPersonaSelection,
} from "../native-viewers/src/lib/persona-routing.ts";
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

test("/customize addresses Tot for one turn even from a selected or quoted persona", () => {
  const personas = [{ id: "reviewer", name: "Reviewer" }];
  const text = "  /CUSTOMIZE Make the composer wider";
  const target = personaInvocation(text, personas, "reviewer", "reviewer");
  assert.equal(customizeRequest(text), "Make the composer wider");
  assert.equal(customizeRequest("/customize "), "");
  assert.equal(customizeRequest("/customize-more"), null);
  assert.equal(customizeRequest("What is /customize?"), null);
  assert.deepEqual(target, { type: "ordinary" });
  assert.equal(retainedPersonaSelection(target, "reviewer"), "reviewer");
});

test("large styles can be read within both chat transport limits and edited without replacing other rules", async () => {
  const parent = await mkdtemp(join(tmpdir(), "tot-ui-theme-pages-"));
  const store = new Store(parent);
  try {
    const css = "/*" + '🎨"\\'.repeat(11500) + "*/";
    uiThemeCommand(store, { action: "set", css });
    let offset: number | null = 0;
    let received = "";
    let revision: string | undefined;
    do {
      const page = uiThemeCommand(store, { action: "read", offset, revision });
      assert.ok("css" in page && typeof page.css === "string");
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 8192);
      received += page.css;
      offset = page.nextOffset;
      revision = page.revision;
    } while (offset !== null);
    assert.equal(received, css);
    assert.throws(
      () =>
        uiThemeCommand(store, {
          action: "append",
          revision,
          css: '@import "https://example.org/style.css";',
        }),
      /cannot load files/,
    );
    uiThemeCommand(store, { action: "append", css: "body { color: navy }", revision });
    assert.equal(store.get("ui-theme")?.css, css + "\nbody { color: navy }");
    assert.throws(
      () => uiThemeCommand(store, { action: "append", css: "p { color: red }", revision }),
      /saved style changed/,
    );
    uiThemeCommand(store, { action: "undo" });
    assert.equal(store.get("ui-theme")?.css, css);
  } finally {
    store.close();
    await rm(parent, { recursive: true, force: true });
  }
});
