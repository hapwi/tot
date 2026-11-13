import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";

export const updateHoldFile = (baseDir: string) => join(baseDir, "runtime/tot-update-hold.json");
type Hold = { sourceCommit: string; version: string };
export async function releaseUpdateHold(baseDir: string, expected: Hold) {
  const file = updateHoldFile(baseDir);
  let saved: Hold;
  try {
    saved = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  if (saved.sourceCommit !== expected.sourceCommit || saved.version !== expected.version)
    throw new Error("Another host update owns the saved execution hold.");
  await rm(file);
}
export async function retainUpdateHold(baseDir: string, expected: Hold) {
  const file = updateHoldFile(baseDir);
  await mkdir(join(baseDir, "runtime"), { recursive: true, mode: 0o700 });
  try {
    await writeFile(file, JSON.stringify(expected), { mode: 0o600, flag: "wx" });
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST")
      throw error;
    const saved = JSON.parse(await readFile(file, "utf8"));
    if (saved.sourceCommit !== expected.sourceCommit || saved.version !== expected.version)
      throw new Error("Another host update owns the saved execution hold.");
  }
}
