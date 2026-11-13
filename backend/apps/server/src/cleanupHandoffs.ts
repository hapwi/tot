// @effect-diagnostics nodeBuiltinImport:off - cleanup handoffs are synchronous files shared with the Tot host.
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Archive recognized handoff evidence and Vite dependency caches before native closeout. */
export async function archiveCleanupHandoffs(cwd: string, archiveRoot: string): Promise<boolean> {
  const root = join(cwd, ".tot");
  const directory = async (path: string) => (await lstat(path)).isDirectory();
  try {
    if (!(await directory(root))) return false;
    const entries = await readdir(root);
    if (!entries.length) return false;
    const files: { name: string; bytes: Buffer; digest: string }[] = [];
    const directories: { path: string; names: string[] }[] = [{ path: root, names: entries }];
    let totalBytes = 0;
    const collect = async (name: string, limit: number) => {
      const file = join(root, name);
      const stat = await lstat(file);
      if (!stat.isFile() || stat.size > limit || files.length >= 500) throw new Error("Unrecognized cleanup artifact");
      const bytes = await readFile(file);
      totalBytes += bytes.length;
      if (totalBytes > 128 * 1024 * 1024) throw new Error("Cleanup artifacts exceed archive limit");
      files.push({ name, bytes, digest: createHash("sha256").update(bytes).digest("hex") });
      return bytes;
    };
    const list = async (path: string) => {
      if (!(await directory(path))) throw new Error("Artifact directory is not regular");
      const names = await readdir(path);
      directories.push({ path, names });
      return names;
    };
    const handoffs = async (relative: string, depth = 0) => {
      if (depth > 4) throw new Error("Handoff nesting exceeds archive limit");
      for (const name of await list(join(root, relative))) {
        if (!/^[a-zA-Z0-9_.-]+$/.test(name)) throw new Error("Unknown handoff name");
        const file = join(relative, name);
        if ((await lstat(join(root, file))).isDirectory()) {
          if (!(await handoffs(file, depth + 1))) return false;
        }
        else {
          const bytes = await collect(file, 16 * 1024 * 1024);
          if (name.endsWith(".json")) {
            const value = JSON.parse(bytes.toString("utf8"));
            if (value?.kind !== "handoff-ready" || typeof value.summary !== "string") return false;
          } else if (!name.endsWith(".png") || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return false;
        }
      }
      return true;
    };
    for (const entry of entries) {
      if (entry === "handoffs") {
        if (!(await handoffs(entry))) return false;
        continue;
      }
      if (!/^[a-zA-Z0-9_.-]+-vite$/.test(entry) ||
          JSON.stringify(await list(join(root, entry))) !== '["deps"]') return false;
      const relative = join(entry, "deps");
      const names = await list(join(root, relative));
      const metadata = JSON.parse((await collect(join(relative, "_metadata.json"), 1024 * 1024)).toString("utf8"));
      if (![metadata.hash, metadata.configHash, metadata.lockfileHash, metadata.browserHash].every(value => typeof value === "string" && /^[a-f0-9]+$/.test(value)) ||
          !metadata.optimized || !metadata.chunks) return false;
      const allowed = new Set(["_metadata.json", "package.json"]);
      for (const chunk of [...Object.values(metadata.optimized), ...Object.values(metadata.chunks)] as { file?: string }[]) {
        if (typeof chunk.file !== "string" || !/^[a-zA-Z0-9_@.-]+\.js$/.test(chunk.file)) return false;
        allowed.add(chunk.file);
        allowed.add(`${chunk.file}.map`);
      }
      for (const name of names) {
        if (!allowed.has(name)) return false;
        // The recursive handoff collector shares byte limits and rejects the first unsafe entry.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        if (name !== "_metadata.json") await collect(join(relative, name), 64 * 1024 * 1024);
      }
    }
    if (!files.length) return false;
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
        !(await lstat(join(root, file.name))).isFile() ||
        !(await readFile(join(root, file.name))).equals(file.bytes)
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
    if (!(await readFile(join(destination, `${manifestId}.manifest.json`))).equals(manifest)) return false;
    for (const directory of directories)
      if (JSON.stringify(await readdir(directory.path)) !== JSON.stringify(directory.names)) return false;
    return true;
  } catch {
    return false;
  }
}
