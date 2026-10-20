import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
const maintained = files.filter(
  (file) => /^(src|scripts|test|desktop|public)\//.test(file) && /\.(?:js|mjs|cjs|jsx)$/.test(file),
);
const moves = maintained.map(
  (file) =>
    [
      file,
      file.replace(
        /\.(?:js|mjs|cjs|jsx)$/,
        file.endsWith(".cjs") ? ".cts" : file.endsWith(".jsx") ? ".tsx" : ".ts",
      ),
    ] as const,
);
for (const [before, after] of moves) {
  if (existsSync(before)) {
    if (existsSync(after))
      throw new Error(`Preserve both conflicting sources: ${before}, ${after}`);
    renameSync(before, after);
  }
}
for (const original of files) {
  const file = moves.find(([before]) => before === original)?.[1] ?? original;
  if (
    !existsSync(file) ||
    !/\.(?:ts|tsx|cts|json|html|sh|yml|md)$/.test(file) ||
    /^(?:vendor|out)\//.test(file) ||
    file === "README.md"
  )
    continue;
  let source = readFileSync(file, "utf8");
  for (const [before, after] of moves) {
    const base = before.split("/").at(-1)!;
    const target = after.split("/").at(-1)!;
    source = source.replaceAll(before, after);
    // Import specifiers retain their relative path while switching to erasable source modules.
    source = source.replace(
      new RegExp(
        `((?:from\\s*|import\\s*\\(|import\\s*)['"][^'"\\n]*?/)${base.replaceAll(".", "\\.")}(['"])`,
        "g",
      ),
      `$1${target}$2`,
    );
  }
  writeFileSync(file, source);
}
writeFileSync(
  "out/release-sequence/typescript-moves.json",
  JSON.stringify(Object.fromEntries(moves), null, 2) + "\n",
);
