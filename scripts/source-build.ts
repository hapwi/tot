import { runtimeSource } from "../src/runtime-source.ts";
export { runtimeSource } from "../src/runtime-source.ts";
/** Tot's own native web modules, copied into the pinned client's `apps/web/src/tot`. */
export const nativeWebExtensions = [
  "TotResultCards.tsx",
  "TotTaskReferences.ts",
  "promptStashSync.ts",
] as const;
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { execFileSync } from "node:child_process";

export async function stageDesktopSource(source: string, output: string): Promise<void> {
  await mkdir(output, { recursive: true });
  await cp(source, output, {
    recursive: true,
    filter: (path) => !/\.(?:ts|cts)$/.test(path) && !path.includes(`${sep}node_modules`),
  });
  for (const name of await readdir(source)) {
    if (!/\.(?:ts|cts)$/.test(name) || name.endsWith(".d.ts")) continue;
    const target = name.replace(/\.(ts|cts)$/, (extension) =>
      extension === ".cts" ? ".cjs" : ".js",
    );
    await writeFile(
      join(output, target),
      runtimeSource(await readFile(join(source, name), "utf8")),
    );
  }
  const metadata = JSON.parse(await readFile(join(output, "package.json"), "utf8"));
  if (metadata.dependencies)
    execFileSync(
      process.platform === "win32" ? "npm.cmd" : "npm",
      ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: output, stdio: "inherit" },
    );
}
