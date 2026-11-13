// @effect-diagnostics nodeBuiltinImport:off - provider homes are prepared synchronously before the provider process starts.
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Builds a provider home for Tot's coordinator that links only the named entries of the user's
 * home (login, session history, binaries, admin policy) and nothing else, so the user's personal
 * instructions and memories are not implicitly loaded into Tot. Callers explicitly select any
 * shared extension folders and synchronize only their native extension settings separately.
 *
 * A provider writes its login through the link. If an older version replaced the link with a
 * refreshed file instead, that newer login is moved back to the user's home before relinking, so a
 * rotated token is never lost.
 */
export function prepareIsolatedProviderHome(input: {
  readonly isolatedHome: string;
  readonly sharedHome: string;
  readonly linked: ReadonlyArray<string>;
  /** Linked folders created in the user's home when missing, so history stays in one place. */
  readonly sharedDirectories?: ReadonlyArray<string>;
  readonly loginFiles?: ReadonlyArray<string>;
  /** Keep older Tot-local caches beside the new shared link without overwriting their files. */
  readonly migrateDirectories?: ReadonlyArray<string>;
  /**
   * Shared files linked by name pattern, for names that carry a version. A local copy Tot's
   * provider made before is set aside with its journal files rather than overwritten.
   */
  readonly linkedPatterns?: ReadonlyArray<RegExp>;
}): string {
  const shared = path.resolve(input.sharedHome);
  const home = path.resolve(input.isolatedHome);
  const canonical = (value: string) => fs.existsSync(value) ? fs.realpathSync(value) : value;
  if (canonical(home) === canonical(shared)) throw new Error("Tot's isolated provider home must differ from the user's.");
  const logins = new Set(input.loginFiles ?? []);
  const migrated = new Set(input.migrateDirectories);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const directory of input.sharedDirectories ?? [])
    fs.mkdirSync(path.join(shared, directory), { recursive: true });

  for (const name of input.linked) {
    const local = path.join(home, name);
    const target = path.join(shared, name);
    const stat = fs.lstatSync(local, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      if (fs.readlinkSync(local) === target) continue;
      fs.rmSync(local, { force: true });
    } else if (stat?.isDirectory() && migrated.has(name)) {
      fs.renameSync(local, path.join(home, `.tot-local-${name}-${randomUUID()}`));
    } else if (stat && logins.has(name)) {
      const sharedStat = fs.statSync(target, { throwIfNoEntry: false });
      if (!sharedStat || stat.mtimeMs > sharedStat.mtimeMs) {
        const staged = `${target}.tot-${process.pid}`;
        fs.copyFileSync(local, staged);
        fs.chmodSync(staged, 0o600);
        fs.renameSync(staged, target);
      }
      fs.rmSync(local, { force: true });
    } else if (stat) {
      // A local entry the provider made before the link existed keeps its data; leave it.
      continue;
    }
    if (!fs.existsSync(target)) continue;
    fs.symlinkSync(target, local);
  }

  const patterns = input.linkedPatterns ?? [];
  const sharedEntries = patterns.length && fs.existsSync(shared) ? fs.readdirSync(shared) : [];
  for (const name of sharedEntries) {
    if (!patterns.some((pattern) => pattern.test(name))) continue;
    const local = path.join(home, name);
    const target = path.join(shared, name);
    const stat = fs.lstatSync(local, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      if (fs.readlinkSync(local) === target) continue;
      fs.rmSync(local, { force: true });
    } else if (stat) {
      const aside = `.tot-local-${name}-${randomUUID()}`;
      for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        const file = path.join(home, `${name}${suffix}`);
        if (fs.existsSync(file)) fs.renameSync(file, path.join(home, `${aside}${suffix}`));
      }
    }
    fs.symlinkSync(target, local);
  }
  return home;
}
