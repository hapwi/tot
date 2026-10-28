import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const backendDirectory = resolve(import.meta.dirname, "../backend");
// Historical lineage only. Tot's editable backend is the build source of truth.
export const backendUpstream = JSON.parse(
  readFileSync(join(backendDirectory, "UPSTREAM.json"), "utf8"),
) as { commit: string; archiveSha256: string };

const outputs = new Set([
  ".git",
  "node_modules",
  "dist",
  "dist-exe",
  "dist-electron",
  ".vite",
  ".vite-plus",
  "coverage",
  "connect-source.json",
  "tot-chat-source.json",
]);

export function backendSourceFiles(directory = backendDirectory): string[] {
  const paths: string[] = [];
  const visit = (prefix: string) => {
    for (const entry of readdirSync(join(directory, prefix), { withFileTypes: true })) {
      if (outputs.has(entry.name)) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) paths.push(path);
      else throw new Error(`Unexpected backend source entry: ${path}`);
    }
  };
  visit("");
  return paths.sort();
}

export function backendSourceHash(directory = backendDirectory): string {
  const files = backendSourceFiles(directory).map((path) => [
    path,
    createHash("sha256")
      .update(readFileSync(join(directory, path)))
      .digest("hex"),
  ]);
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}
