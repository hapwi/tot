import assert from "node:assert/strict";
import test from "node:test";
import { sameSnapshotPreview, snapshotPreview } from "../scripts/snapshot-identity.ts";

test("a Latest label uses the explicit next Stable and exact immutable UTC build time", () => {
  const builtAt = Date.UTC(2026, 11, 19, 2, 17, 6) / 1000;
  const expected = { nextStable: "2.30.3", builtAt };
  const actual = snapshotPreview("2.30.2", "2.30.3", builtAt);
  assert.deepEqual(actual, expected);
  assert(sameSnapshotPreview(actual, expected));
  assert(!sameSnapshotPreview({ ...expected, builtAt: builtAt + 1 }, expected));
  assert(!sameSnapshotPreview({ ...expected, unexpected: true }, expected));
  assert(!sameSnapshotPreview(undefined, expected));
});

test("an unset, reached, or older explicit Stable target leaves the package label alone", () => {
  for (const target of [undefined, "2.30.2", "2.30.1"]) {
    assert.equal(snapshotPreview("2.30.2", target), undefined);
  }
  assert.equal(snapshotPreview("2.30.3", "2.30.3"), undefined);
  for (const target of ["2.30.03", "2.30.3-latest.20261219.021706", "v2.30.3", 2]) {
    assert.throws(() => snapshotPreview("2.30.2", target), /explicit stable version/);
  }
  for (const builtAt of [0, NaN, 253_402_300_800, 1.1]) {
    assert.throws(() => snapshotPreview("2.30.2", "2.30.3", builtAt), /app's bounds/);
  }
});
