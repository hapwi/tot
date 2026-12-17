import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";

const retention = 72 * 60 * 60 * 1000;

// Bundled backend render caches have a random parent and a flat ssr/ hash directory.
// Never recursively delete tmp. It also contains persistent browser profiles.
export async function pruneChatTemporaryCache(root: string, now = Date.now()) {
  const cutoff = now - retention;
  let removed = 0;
  if (!(await lstat(root)).isDirectory()) return removed;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[\w-]{21}$/.test(entry.name)) continue;
    const parent = join(root, entry.name);
    const cache = join(parent, "ssr");
    try {
      const children = await readdir(parent, { withFileTypes: true });
      if (children.length !== 1 || children[0]?.name !== "ssr" || !children[0].isDirectory()) continue;
      const oldDirectory = async (path: string) => {
        const stat = await lstat(path);
        return stat.isDirectory() && stat.mtimeMs < cutoff;
      };
      if (!(await oldDirectory(parent)) || !(await oldDirectory(cache))) continue;
      const files = await readdir(cache, { withFileTypes: true });
      if (!files.every((file) => file.isFile() && /^[a-f0-9]{40}$/.test(file.name))) continue;
      const paths = files.map((file) => join(cache, file.name));
      let recent = false;
      // Limit outstanding filesystem requests even on a host with months of old caches.
      for (let i = 0; i < paths.length; i += 16) {
        const stats = await Promise.all(paths.slice(i, i + 16).map((path) => lstat(path)));
        if (stats.some((stat) => !stat.isFile() || stat.mtimeMs >= cutoff)) {
          recent = true;
          break;
        }
      }
      if (recent || !(await oldDirectory(parent)) || !(await oldDirectory(cache))) continue;
      for (let i = 0; i < paths.length; i += 16)
        await Promise.all(paths.slice(i, i + 16).map((path) => unlink(path)));
      await rmdir(cache);
      await rmdir(parent);
      removed++;
    } catch {
      // A changed or busy entry can be reconsidered on the next pass.
    }
  }
  return removed;
}
