import { stripTypeScriptTypes } from "node:module";

/** Keep browser and Electron artifacts as JavaScript while authoring erasable TypeScript. */
export function runtimeSource(source: string): string {
  return stripTypeScriptTypes(source, { mode: "strip" }).replace(
    /((?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"])(\.[^'"\n]+)\.(ts|cts)(['"])/g,
    (_match, prefix: string, path: string, extension: string, quote: string) =>
      `${prefix}${path}.${extension === "cts" ? "cjs" : "js"}${quote}`,
  );
}
