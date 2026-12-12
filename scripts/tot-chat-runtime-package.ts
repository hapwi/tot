import { cp, mkdir, readFile, realpath, symlink, lstat } from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { join, dirname, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "../src/shared/json.ts";
import { assertNoInlineSourceMap, sourceFile } from "./packaged-source-maps.ts";

// T3's declared CLI externals, copied from the already frozen installed graph.
// No registry resolution, range selection, dependency upgrades or lifecycle scripts.
export async function packageRuntime(
  source: string,
  server: string,
  destination: string,
  totLicense: string,
  target = { platform: String(process.platform), arch: String(process.arch) },
) {
  const { selectCliRuntimeExternalDependencies, isExternalCliDependency } = (await import(
    pathToFileURL(join(source, "scripts/lib/cli-external-packages.ts")).href
  )) as {
    selectCliRuntimeExternalDependencies: (
      dependencies: Record<string, string>,
    ) => Record<string, string>;
    isExternalCliDependency: (name: string) => boolean;
  };
  const manifest = await readPackage(join(server, "package.json"));
  const roots = Object.keys(selectCliRuntimeExternalDependencies(manifest.dependencies));
  await mkdir(destination, { recursive: true });
  await cp(totLicense, join(destination, "LICENSE"));
  await cp(join(source, "LICENSE"), join(destination, "LICENSE.upstream"));
  await cp(
    join(server, "node_modules/@anthropic-ai/claude-agent-sdk/LICENSE.md"),
    join(destination, "Claude-Agent-SDK-LICENSE.md"),
  );
  await cp(join(server, "dist"), join(destination, "dist"), {
    recursive: true,
    verbatimSymlinks: true,
    filter: async (path) => {
      if (sourceFile.test(path)) return false;
      if (/\.(?:[cm]?js|css)$/i.test(path) && (await lstat(path)).isFile())
        assertNoInlineSourceMap(relative(server, path), await readFile(path));
      return true;
    },
  });
  const copied = new Map<string, { target: string; name: string; version: string }>(),
    byName = new Map<string, string[]>();
  async function locate(name: string, from: string | URL) {
    for (const search of createRequire(from).resolve.paths(name) ?? []) {
      const directory = join(search, name);
      try {
        await lstat(join(directory, "package.json"));
        const canonical = await realpath(directory);
        if (!canonical.startsWith(join(source, "node_modules") + "/"))
          throw Object.assign(
            new Error("A runtime dependency resolved outside the frozen workspace."),
            { missing: true },
          );
        return canonical;
      } catch (error) {
        if (
          !isRecord(error) ||
          (!error.missing && !["ENOENT", "ENOTDIR"].includes(String(error.code)))
        )
          throw error;
      }
    }
    throw Object.assign(new Error(`The frozen runtime graph has no installed ${name}.`), {
      missing: true,
    });
  }
  async function stage(
    name: string,
    from: string,
    parent: string,
    optional = false,
  ): Promise<void> {
    let directory;
    try {
      directory = await locate(name, from);
    } catch (error) {
      if (optional && isRecord(error) && error.missing) return;
      throw error;
    }
    const data = await readPackage(join(directory, "package.json"));
    if (!supportsTarget(data.os, target.platform) || !supportsTarget(data.cpu, target.arch)) {
      if (optional) return;
      throw new Error(
        `Required runtime dependency ${name} cannot run on ${target.platform}-${target.arch}.`,
      );
    }
    const id = createHash("sha256").update(relative(source, directory)).digest("hex").slice(0, 24);
    const staged = join(destination, "node_modules/.runtime", id);
    const link = join(parent, "node_modules", name);
    await mkdir(dirname(link), { recursive: true });
    await symlink(relative(dirname(link), staged), link);
    if (copied.has(directory)) return;
    copied.set(directory, { target: staged, name: data.name, version: data.version });
    const matches = byName.get(data.name) ?? [];
    matches.push(staged);
    byName.set(data.name, matches);
    await cp(directory, staged, {
      recursive: true,
      dereference: false,
      verbatimSymlinks: true,
      filter: (path) => {
        const [parent, name] = relative(directory, path).split(sep);
        if (parent === "node_modules" || sourceFile.test(path)) return false;
        if (data.name !== "node-pty") return true;
        if (parent === "prebuilds" && name) return name === `${target.platform}-${target.arch}`;
        return target.platform === "win32" || parent !== "third_party" || name !== "conpty";
      },
    });
    const dependencies = {
      ...data.peerDependencies,
      ...data.dependencies,
      ...data.optionalDependencies,
    };
    for (const dependency of Object.keys(dependencies ?? {}))
      await stage(
        dependency,
        join(directory, "package.json"),
        staged,
        Boolean(
          data.optionalDependencies?.[dependency] ||
          data.peerDependenciesMeta?.[dependency]?.optional,
        ),
      );
  }
  for (const name of roots) await stage(name, join(server, "package.json"), destination);
  // Hoist only an unambiguous, actually installed external, as T3's package stage does.
  for (const [name, matches] of byName)
    if (matches.length === 1 && isExternalCliDependency(name) && !roots.includes(name)) {
      const link = join(destination, "node_modules", name);
      await mkdir(dirname(link), { recursive: true });
      await symlink(relative(dirname(link), matches[0]), link);
    }
  return [...copied.values()].map(({ name, version }) => ({ name, version }));
}

/** npm allow/deny lists can specify only negatives, e.g. ["!win32"]. */
function supportsTarget(values: string[], target: string) {
  if (values.includes(`!${target}`)) return false;
  return (
    values.includes(target) || values.includes("any") || values.every((v) => v.startsWith("!"))
  );
}

interface PackageManifest {
  name: string;
  version: string;
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional?: boolean }>;
  os: string[];
  cpu: string[];
}
async function readPackage(path: string): Promise<PackageManifest> {
  const value: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.version !== "string")
    throw new Error("The frozen runtime package manifest is incomplete.");
  const dependencies = (key: string): Record<string, string> => {
    const entries = value[key] ?? {};
    if (!isRecord(entries) || Object.values(entries).some((entry) => typeof entry !== "string"))
      throw new Error("Invalid frozen runtime dependencies.");
    return entries as Record<string, string>;
  };
  const meta = value.peerDependenciesMeta ?? {};
  const platforms = (key: "os" | "cpu") => {
    const entries = value[key] ?? [];
    if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== "string"))
      throw new Error(`Invalid runtime dependency ${key} restrictions.`);
    return entries as string[];
  };
  if (
    !isRecord(meta) ||
    Object.values(meta).some(
      (entry) =>
        !isRecord(entry) || (entry.optional !== undefined && typeof entry.optional !== "boolean"),
    )
  )
    throw new Error("Invalid frozen runtime peer dependency metadata.");
  return {
    name: value.name,
    version: value.version,
    dependencies: dependencies("dependencies"),
    peerDependencies: dependencies("peerDependencies"),
    optionalDependencies: dependencies("optionalDependencies"),
    peerDependenciesMeta: meta as PackageManifest["peerDependenciesMeta"],
    os: platforms("os"),
    cpu: platforms("cpu"),
  };
}
