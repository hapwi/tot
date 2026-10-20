import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeAssetPath } from "../src/native-assets.ts";

test("an open client keeps loading chunks of its own build after a newer build is activated", (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-native-assets-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packages = join(root, "packages"),
    older = join(packages, "old"),
    current = join(packages, "new");
  for (const dir of [older, current]) mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(current, "index.html"), "<html>");
  writeFileSync(join(current, "assets", "Chat-new11111.js"), "new");
  writeFileSync(join(older, "assets", "Chat-old22222.js"), "old");
  assert.equal(
    nativeAssetPath(current, packages, "assets/Chat-new11111.js"),
    join(current, "assets", "Chat-new11111.js"),
  );
  assert.equal(
    nativeAssetPath(current, packages, "assets/Chat-old22222.js"),
    join(older, "assets", "Chat-old22222.js"),
  );
  assert.equal(nativeAssetPath(current, packages, "assets/Gone-33333333.js"), null);
  assert.throws(() => nativeAssetPath(current, packages, "assets/.."), /Invalid/);
  assert.equal(nativeAssetPath(current, packages, "env/thread"), join(current, "index.html"));
  assert.throws(
    () => nativeAssetPath(current, packages, "../old/assets/Chat-old22222.js"),
    /Invalid/,
  );
});
