import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";

test("opening the store removes records no code reads, and only those", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-retired-keys-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = new Store(directory);
  for (const key of [
    "chat-background-control:request-control-1",
    "chat-background-visible:a",
    "chat-background-create:tot-background:1",
    "chat-background-parent",
    "chat-background-error",
    "chat-native-client-ready",
    "hapstack-pin",
  ])
    first.set(key as never, { stale: true } as never);
  first.set("chat-background-session" as never, "kept" as never);
  first.set("chat-background-result:a" as never, { text: "kept" } as never);
  first.close();
  const reopened = new Store(directory);
  t.after(() => reopened.close());
  const keys = (
    reopened.db
      .prepare(
        "SELECT key FROM settings WHERE key GLOB 'chat-*' OR key GLOB 'hapstack-*' ORDER BY key",
      )
      .all() as { key: string }[]
  ).map((row) => row.key);
  assert.deepEqual(keys, ["chat-background-result:a", "chat-background-session"]);
});
