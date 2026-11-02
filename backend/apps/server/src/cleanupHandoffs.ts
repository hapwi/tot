import { createHash } from "node:crypto";
import { lstat, readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Retain exact handoff bytes outside a delivered checkout before its ignored files can be removed. */
export async function archiveCleanupHandoffs(cwd: string, archiveRoot: string): Promise<boolean> {
  const root = join(cwd, ".tot");
  const directory = async (path: string) => (await lstat(path)).isDirectory();
  try {
    if (!(await directory(root))) return false;
    const entries = await readdir(root);
    if (entries.length !== 1 || entries[0] !== "handoffs") return false;
    const handoffs = join(root, "handoffs");
    if (!(await directory(handoffs))) return false;
    const names = await readdir(handoffs);
    if (!names.length || names.length > 50) return false;
    const files: { name: string; bytes: Buffer; digest: string }[] = [];
    for (const name of names) {
      if (!/^[a-zA-Z0-9_.-]+\.json$/.test(name)) return false;
      const file = join(handoffs, name);
      const stat = await lstat(file);
      if (!stat.isFile() || stat.size > 1024 * 1024) return false;
      const bytes = await readFile(file);
      const value = JSON.parse(bytes.toString("utf8"));
      if (value?.kind !== "handoff-ready" || typeof value.summary !== "string") return false;
      files.push({ name, bytes, digest: createHash("sha256").update(bytes).digest("hex") });
    }
    const checkout = createHash("sha256").update(cwd).digest("hex");
    const destination = join(archiveRoot, checkout);
    await mkdir(destination, { recursive: true, mode: 0o700 });
    for (const file of files) {
      const saved = join(destination, `${file.digest}.json`);
      await writeFile(saved, file.bytes, { flag: "wx", mode: 0o600 }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
      if (
        !(await readFile(saved)).equals(file.bytes) ||
        !(await readFile(join(handoffs, file.name))).equals(file.bytes)
      )
        return false;
    }
    const manifest = Buffer.from(
      JSON.stringify({ checkout: cwd, files: files.map(({ name, digest }) => ({ name, digest })) }),
    );
    const manifestId = createHash("sha256").update(manifest).digest("hex");
    await writeFile(join(destination, `${manifestId}.manifest.json`), manifest, {
      flag: "wx",
      mode: 0o600,
    }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    return (
      JSON.stringify(await readdir(handoffs)) === JSON.stringify(names) &&
      JSON.stringify(await readdir(root)) === JSON.stringify(entries)
    );
  } catch {
    return false;
  }
}
