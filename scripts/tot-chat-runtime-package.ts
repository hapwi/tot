import { cp, mkdir, readFile, realpath, symlink, lstat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { join, dirname, relative } from 'node:path';
import { pathToFileURL, type URL } from 'node:url';
import type { PathLike } from 'node:fs';

// T3's declared CLI externals, copied from the already frozen installed graph.
// No registry resolution, range selection, dependency upgrades or lifecycle scripts.
export async function packageRuntime(source: string        , server: string        , destination: PathLike          ) {
  const { selectCliRuntimeExternalDependencies, isExternalCliDependency } = await import(pathToFileURL(join(source, 'scripts/lib/cli-external-packages.ts')));
  const manifest = JSON.parse(await readFile(join(server, 'package.json'), 'utf8'));
  const roots = Object.keys(selectCliRuntimeExternalDependencies(manifest.dependencies));
  await mkdir(destination, { recursive: true });
  await cp(join(server, 'dist'), join(destination, 'dist'), { recursive: true, verbatimSymlinks: true });
  const copied = new Map(), byName = new Map();
  async function locate(name: string        , from: string|URL            ) {
    for (const search of createRequire(from).resolve.paths(name) ?? []) {
      const directory = join(search, name);
      try {
        await lstat(join(directory, 'package.json'));
        const canonical = await realpath(directory);
        if (!canonical.startsWith(join(source, 'node_modules') + '/')) throw Object.assign(new Error('A runtime dependency resolved outside the frozen workspace.'), { missing: true });
        return canonical;
      }
      catch (error) { if (!error.missing && !['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
    }
    throw Object.assign(new Error(`The frozen runtime graph has no installed ${name}.`), { missing: true });
  }
  async function stage(name: string        , from: string        , parent: string        , optional = false) {
    let directory;
    try { directory = await locate(name, from); } catch (error) { if (optional && error.missing) return; throw error; }
    const id = createHash('sha256').update(relative(source, directory)).digest('hex').slice(0, 24);
    const target = join(destination, 'node_modules/.runtime', id);
    const link = join(parent, 'node_modules', name);
    await mkdir(dirname(link), { recursive: true });
    await symlink(relative(dirname(link), target), link);
    if (copied.has(directory)) return;
    const data = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    copied.set(directory, { target, name: data.name, version: data.version });
    const matches = byName.get(data.name) ?? []; matches.push(target); byName.set(data.name, matches);
    await cp(directory, target, { recursive: true, dereference: false, verbatimSymlinks: true, filter: path => path !== join(directory, 'node_modules') });
    const dependencies = { ...data.peerDependencies, ...data.dependencies, ...data.optionalDependencies };
    for (const dependency of Object.keys(dependencies ?? {})) await stage(dependency, join(directory, 'package.json'), target, Boolean(data.optionalDependencies?.[dependency] || data.peerDependenciesMeta?.[dependency]?.optional));
  }
  for (const name of roots) await stage(name, join(server, 'package.json'), destination);
  // Hoist only an unambiguous, actually installed external, as T3's package stage does.
  for (const [name, matches] of byName) if (matches.length === 1 && isExternalCliDependency(name) && !roots.includes(name)) {
    const link = join(destination, 'node_modules', name); await mkdir(dirname(link), { recursive: true }); await symlink(relative(dirname(link), matches[0]), link);
  }
  return [...copied.values()].map(({ name, version }) => ({ name, version }));
}
