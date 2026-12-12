import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

export const sourceFile = /\.(?:[cm]?tsx?|jsx|map|tsbuildinfo|rs|go|cc|cpp|cxx|h|hpp)$/i;

// Rune through 2.18.2 starts this exact path before replacing itself. Permit
// only this generated JS trampoline, never the TypeScript installer source.
export const legacyInstaller = 'process.argv[1] = import.meta.dirname + "/host-install.js"; await import("./host-install.js");\n';
const legacyPath = /^(?:(?:Tot\.app\/Contents\/Resources|Tot-linux-x64\/resources|resources)\/app\/host\/)?scripts\/host-install\.ts$/;

export function assertDistributionEntries(entries: string[]) {
  const forbidden = entries.find(name => (sourceFile.test(name) && !legacyPath.test(name)) ||
    /(?:^|\/)\.(?:git|env)(?:[./]|$)|\.(?:zip|tgz|tar(?:\.gz)?|asar)$/i.test(name));
  if (forbidden) throw new Error(`Source or uninspected archive in distribution: ${forbidden}`);
}

export async function assertDistributionTree(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  assertDistributionEntries(entries.map(entry => relative(root, join(entry.parentPath, entry.name))));
  for (const entry of entries) {
    if (entry.name === "host-install.ts" &&
        (!entry.isFile() || await readFile(join(entry.parentPath, entry.name), "utf8") !== legacyInstaller))
      throw new Error("Unexpected legacy installer contents.");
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
