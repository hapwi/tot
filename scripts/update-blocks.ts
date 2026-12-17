import { createHash } from "node:crypto";

// Content-defined boundaries realign after inserts. Keep the optional map within
// the 64 KiB manifest limit enforced by previously released desktops.
export function updateBlocks(bytes: Uint8Array) {
  const blocks: [number, string][] = [];
  for (let start = 0; start < bytes.length;) {
    const cap = Math.min(start + 1024 * 1024, bytes.length);
    let end = Math.min(start + 128 * 1024, cap);
    let gear = 0;
    while (end < cap) {
      gear = ((gear << 1) + Math.imul(bytes[end++]! + 1, 0x9e3779b1)) >>> 0;
      if ((gear & 0x3ffff) === 1) break;
    }
    blocks.push([end - start, createHash("sha256").update(bytes.subarray(start, end)).digest("hex").slice(0,32)]);
    if (blocks.length > 1000) return undefined;
    start = end;
  }
  return JSON.stringify(blocks);
}
