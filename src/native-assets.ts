import { existsSync, type PathLike, readdirSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

/**
 * Resolves a /code/ path in the activated native client. Routes get index.html. An open client keeps
 * importing the hashed chunks of the build it booted from; T3 treats a missing chunk as a stale deploy
 * and reloads the whole frame, so retained immutable packages keep serving their own hashed assets.
 * A missing asset is null (404), never HTML in place of a script.
 */
export function nativeAssetPath(directory: string        , packagesDir: PathLike        , name: string        )                {
  const root = resolve(directory), path = resolve(root, name || 'index.html');
  if (!path.startsWith(root + sep)) throw new Error('Invalid native client asset path.');
  if (!extname(path)) return join(root, 'index.html');
  if (existsSync(path)) return path;
  if (!/^assets\/[\w-][\w.-]*\.(?:js|css|woff2|wasm|svg|png)$/.test(name)) return null;
  try { return readdirSync(packagesDir).map(entry => join(packagesDir, entry, name)).find(existsSync) ?? null; } catch { return null; }
}
