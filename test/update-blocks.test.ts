import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { updateBlocks } from "../scripts/update-blocks.ts";

test("update hints realign after inserted data and describe exact byte ranges", () => {
  const source = createHash("shake256", { outputLength: 4 * 1024 * 1024 }).update("Tot").digest();
  const changed = Buffer.concat([Buffer.from("new header"), source]);
  const blocks = (data: Buffer): [number, string][] => JSON.parse(updateBlocks(data)!);
  const old = new Set(blocks(source).map(([, hash]) => hash));
  let position = 0;
  let shared = 0;
  for (const [length, hash] of blocks(changed)) {
    const part = changed.subarray(position, position + length);
    assert.equal(hash, createHash("sha256").update(part).digest("hex").slice(0, 32));
    position += length;
    if (old.has(hash)) shared += length;
  }
  assert.equal(position, changed.length);
  assert.ok(shared > changed.length / 2);
});
