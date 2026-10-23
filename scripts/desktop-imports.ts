import { SourceTextModule } from "node:vm";
import { readFile, access } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export async function verifyDesktopImports(directory: string) {
  const metadata = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  const visited = new Set<string>();
  const visit = async (file: string): Promise<void> => {
    if (visited.has(file)) return;
    visited.add(file);
    const module = new SourceTextModule(await readFile(file, "utf8"), { identifier: file });
    for (const dependency of module.dependencySpecifiers) {
      if (!dependency.startsWith(".")) continue;
      const target = resolve(dirname(file), dependency);
      try {
        await access(target);
      } catch {
        throw new Error(`Packaged desktop module ${file} imports missing ${dependency}`);
      }
      await visit(target);
    }
  };
  await visit(resolve(directory, metadata.main ?? "main.js"));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await verifyDesktopImports(resolve(process.argv[2]));
}
