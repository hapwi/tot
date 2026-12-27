import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

export const sourceFile = /\.(?:[cm]?tsx?|jsx|map|tsbuildinfo|rs|go|cc|cpp|cxx|h|hpp)$/i;

// These two design examples are worker inputs. Only the pinned vendor bytes
// at their bundled paths are allowed, never arbitrary app or host source.
const showcase = /^(?:(?:Tot\.app\/Contents\/Resources|Tot-linux-x64\/resources|resources)\/app\/host\/)?resources\/shadcn\/assets\/showcase\/(color-pair|state-matrix)\.tsx$/;
const examples = new Map([
  ["color-pair.tsx", "6028f0b677912216822fdaf76ae6b8863c429916ed4a9626b73f4de4506f8ee4"],
  ["state-matrix.tsx", "07794119fe05ff735358b3f8ca30a8297617ab64dfb3901dce4d89fe5f443458"],
]);

export function assertDistributionEntries(entries: string[]) {
  const forbidden = entries.find(name => (sourceFile.test(name) && !showcase.test(name)) ||
    /(?:^|\/)\.(?:git|env)(?:[./]|$)|\.(?:zip|tgz|tar(?:\.gz)?|asar)$/i.test(name));
  if (forbidden) throw new Error(`Source or uninspected archive in distribution: ${forbidden}`);
}

export async function assertDistributionTree(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  assertDistributionEntries(entries.map(entry => relative(root, join(entry.parentPath, entry.name))));
  for (const entry of entries) {
    const file = join(entry.parentPath, entry.name);
    if (showcase.test(relative(root, file)) &&
        (!entry.isFile() || createHash("sha256").update(await readFile(file)).digest("hex") !== examples.get(entry.name)))
      throw new Error("Unexpected bundled design example.");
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
