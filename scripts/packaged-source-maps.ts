import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

export const sourceFile = /\.(?:[cm]?tsx?|jsx|map|tsbuildinfo|rs|go|cc|cpp|cxx|h|hpp)$/i;

export function assertDistributionEntries(entries: string[]) {
  const forbidden = entries.find(name => sourceFile.test(name) ||
    /(?:^|\/)\.(?:git|env)(?:[./]|$)|\.(?:zip|tgz|tar(?:\.gz)?|asar)$/i.test(name));
  if (forbidden) throw new Error(`Source or uninspected archive in distribution: ${forbidden}`);
}

export async function assertDistributionTree(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  assertDistributionEntries(entries.map(entry => relative(root, join(entry.parentPath, entry.name))));
  for (const entry of entries) {
    if (entry.isFile() && /\.(?:[cm]?js|css)$/i.test(entry.name)) {
      const path = join(entry.parentPath, entry.name);
      assertNoInlineSourceMap(relative(root, path), await readFile(path));
    }
  }
}

const INLINE_SOURCE_MAP =
  /^[\t ]*\/\/[#@][\t ]*sourceMappingURL\s*=\s*data:|\/\*[#@][\t ]*sourceMappingURL\s*=\s*data:/m;

export function assertNoInlineSourceMap(name: string, bytes: Buffer) {
  if (/\.(?:[cm]?js|css)$/i.test(name) && INLINE_SOURCE_MAP.test(bytes.toString("utf8")))
    throw new Error(`Packaged build output contains an inline source map: ${name}`);
}
