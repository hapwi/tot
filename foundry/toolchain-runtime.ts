import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

export type ManagedTool = "npm" | "pnpm" | "yarn" | "bun";

export type DeclaredPackageManager = {
  name: string;
  version: string | null;
};

export type ProjectToolchainInfo = {
  declared: DeclaredPackageManager | null;
  lockManagers: Set<ManagedTool>;
  hasVitePlus: boolean;
  scriptManagers: Set<ManagedTool>;
};

type PackageManifest = {
  packageManager?: unknown;
  devEngines?: {
    packageManager?: unknown;
  };
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
  peerDependencies?: Record<string, unknown>;
  overrides?: unknown;
  resolutions?: unknown;
  scripts?: Record<string, unknown>;
};

type LockedPackage = {
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  optional?: boolean;
};

type ToolCandidate = {
  tool: ManagedTool;
  kind: "binary" | "package";
  /** Real path to the executable (binary) or package root directory (package). */
  path: string;
  /** Relative bin entry inside package root when kind === "package" (e.g. "bin/npm-cli.js"). */
  binEntry?: string;
  /** Relative bin dir inside package root when kind === "package" (e.g. "bin"). */
  binDir?: string;
  version: string | null;
  source: "bundled" | "path" | "vite-plus" | "mise" | "corepack" | "standalone";
  /** Lower rank means higher default preference when no project version is declared. */
  priority: number;
};

export type SandboxToolchain = {
  mountArgs: string[];
  envArgs: string[];
  pathValue: string;
  resolved: Partial<Record<ManagedTool, { path: string; version: string | null; source: ToolCandidate["source"] }>>;
};

export type SandboxToolchainOptions = {
  hasProjectModules: boolean;
  command?: string;
  includeAllInstalledManagers?: boolean;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
};

const EPHEMERAL_MODULE_DIRS = new Set([".vite", ".vite-temp", ".cache"]);
const MANAGED_TOOLS: readonly ManagedTool[] = ["npm", "pnpm", "yarn", "bun"];
const SEMVER_DIR_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const probedVersionCache = new Map<string, string | null>();

function readJsonObject<T extends Record<string, unknown>>(file: string): T | null {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as T;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function readRegularFile(file: string): Buffer | null {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  return readFileSync(file);
}

function parsePackageManagerSpec(raw: unknown): DeclaredPackageManager | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = /^([a-zA-Z0-9][a-zA-Z0-9._-]*)(?:@([^\s+]+))?(?:\+[^\s]+)?$/.exec(trimmed);
  if (!match) return null;
  return { name: match[1]!, version: match[2] ?? null };
}

function parseDevEnginesPackageManager(raw: unknown): DeclaredPackageManager | null {
  const item = Array.isArray(raw) ? raw[0] : raw;
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const record = item as Record<string, unknown>;
  if (typeof record.name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(record.name.trim())) return null;
  const version = typeof record.version === "string" && record.version.trim() ? record.version.trim() : null;
  return { name: record.name.trim(), version };
}

export function declaredPackageManager(pkg: PackageManifest | null) {
  return parsePackageManagerSpec(pkg?.packageManager) ??
    parseDevEnginesPackageManager(pkg?.devEngines?.packageManager);
}

function extractMentionedTools(text: string): Set<ManagedTool> {
  const found = new Set<ManagedTool>();
  if (/(?:^|[^a-zA-Z0-9._-])(?:npm|npx)(?:$|[^a-zA-Z0-9._-])/.test(text)) found.add("npm");
  if (/(?:^|[^a-zA-Z0-9._-])(?:pnpm|pnpx)(?:$|[^a-zA-Z0-9._-])/.test(text)) found.add("pnpm");
  if (/(?:^|[^a-zA-Z0-9._-])(?:yarn|yarnpkg)(?:$|[^a-zA-Z0-9._-])/.test(text)) found.add("yarn");
  if (/(?:^|[^a-zA-Z0-9._-])(?:bun|bunx)(?:$|[^a-zA-Z0-9._-])/.test(text)) found.add("bun");
  return found;
}

export function detectProjectToolchain(projectRoot: string): ProjectToolchainInfo {
  const pkg = readJsonObject<PackageManifest>(join(projectRoot, "package.json"));
  const declared = declaredPackageManager(pkg);

  const lockManagers = new Set<ManagedTool>();
  if (existsSync(join(projectRoot, "bun.lock")) || existsSync(join(projectRoot, "bun.lockb")))
    lockManagers.add("bun");
  if (existsSync(join(projectRoot, "pnpm-lock.yaml"))) lockManagers.add("pnpm");
  if (existsSync(join(projectRoot, "yarn.lock"))) lockManagers.add("yarn");
  if (existsSync(join(projectRoot, "package-lock.json")) || existsSync(join(projectRoot, "npm-shrinkwrap.json")))
    lockManagers.add("npm");

  const hasVitePlus = Boolean(pkg?.dependencies?.["vite-plus"] || pkg?.devDependencies?.["vite-plus"]);
  const scriptManagers = new Set<ManagedTool>();
  for (const value of Object.values(pkg?.scripts ?? {})) {
    if (typeof value !== "string") continue;
    for (const tool of extractMentionedTools(value)) scriptManagers.add(tool);
  }
  return { declared, lockManagers, hasVitePlus, scriptManagers };
}

function parseSemver(version: string): { major: number; minor: number; patch: number; prerelease: string | null } | null {
  const cleaned = version.trim().replace(/^v/, "").split("+")[0] ?? "";
  const match = SEMVER_DIR_RE.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

function compareSemverDesc(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return b.localeCompare(a);
  if (!pa) return 1;
  if (!pb) return -1;
  if (pa.major !== pb.major) return pb.major - pa.major;
  if (pa.minor !== pb.minor) return pb.minor - pa.minor;
  if (pa.patch !== pb.patch) return pb.patch - pa.patch;
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return -1;
  if (pb.prerelease === null) return 1;
  return pb.prerelease.localeCompare(pa.prerelease);
}

/** Returns match quality (higher is better, 0 = no match) for a candidate version against a declared spec. */
function versionMatchRank(candidateVersion: string | null, requestedSpec: string): number {
  if (!candidateVersion) return 0;
  const req = requestedSpec.trim().split("+")[0]!.replace(/^v/, "");
  const cand = candidateVersion.trim().split("+")[0]!.replace(/^v/, "");
  if (cand === req) return 4;

  // Partial prefix such as "1.4" or "10"
  if (/^\d+(?:\.\d+)?$/.test(req)) {
    if (cand.startsWith(req + ".")) return 3;
    return 0;
  }

  const candSem = parseSemver(cand);
  if (!candSem) return 0;

  if (req.startsWith("^") || req.startsWith("~")) {
    const base = parseSemver(req.slice(1));
    if (!base) return 0;
    const isAtLeast =
      candSem.major > base.major ||
      (candSem.major === base.major &&
        (candSem.minor > base.minor || (candSem.minor === base.minor && candSem.patch >= base.patch)));
    if (!isAtLeast) return 0;
    if (req.startsWith("~")) {
      return candSem.major === base.major && candSem.minor === base.minor ? 3 : 0;
    }
    if (base.major > 0) return candSem.major === base.major ? 3 : 0;
    if (base.minor > 0) return candSem.major === 0 && candSem.minor === base.minor ? 3 : 0;
    return candSem.major === 0 && candSem.minor === 0 && candSem.patch === base.patch ? 3 : 0;
  }

  return 0;
}

function isElfBinary(file: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(file, "r");
    const header = Buffer.alloc(4);
    const bytes = readSync(fd, header, 0, 4, 0);
    return bytes === 4 && header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46;
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function isExecutableFile(file: string): boolean {
  try {
    const stat = statSync(file);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function detectVitePlusRootFromShim(real: string): string | null {
  if (basename(real) !== "vp") return null;
  const binDir = dirname(real);
  if (basename(binDir) !== "bin") return null;
  const versionDir = dirname(binDir);
  const parent = dirname(versionDir);
  if (existsSync(join(parent, "package_manager"))) return parent;
  return null;
}

function isMultiCallShim(candidatePath: string, real: string): boolean {
  if (detectVitePlusRootFromShim(real)) return true;
  const normalized = candidatePath.split(sep).join("/");
  const realNormalized = real.split(sep).join("/");
  if (normalized.includes("/mise/shims/") || realNormalized.includes("/mise/shims/")) return true;
  if (realNormalized.includes("/corepack/") || normalized.includes("/corepack/")) return true;
  if (basename(real) === "volta-shim" || normalized.includes("/.volta/bin/")) return true;
  return false;
}

function probeBinaryVersion(binaryPath: string): string | null {
  try {
    const stat = statSync(binaryPath);
    const key = `${binaryPath}:${stat.mtimeMs}:${stat.size}`;
    if (probedVersionCache.has(key)) return probedVersionCache.get(key)!;
    const output = execFileSync(binaryPath, ["--version"], {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: "/usr/bin:/bin", HOME: "/tmp" },
    }).trim();
    const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output);
    const version = match?.[1] ?? null;
    probedVersionCache.set(key, version);
    return version;
  } catch {
    return null;
  }
}

function packageRootForScript(tool: ManagedTool, realScript: string): { root: string; binDir?: string; binEntry?: string } | null {
  let cursor = dirname(realScript);
  for (let depth = 0; depth < 3; depth++) {
    const pkg = readJsonObject<{ name?: unknown }>(join(cursor, "package.json"));
    if (pkg && pkg.name === tool) {
      const binDir = existsSync(join(cursor, "bin", tool)) ? "bin" : undefined;
      const relEntry = realScript.slice(cursor.length + 1);
      return { root: cursor, binDir, binEntry: relEntry };
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

function collectVitePlusStoreCandidates(
  vpHome: string,
  tool: ManagedTool,
  priority: number,
  out: ToolCandidate[],
) {
  const storeDir = join(vpHome, "package_manager", tool);
  if (!existsSync(storeDir)) return;
  let entries: string[];
  try {
    entries = readdirSync(storeDir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!SEMVER_DIR_RE.test(name)) continue;
    const pkgDir = join(storeDir, name, tool);
    if (!statSync(pkgDir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const realPkgDir = realpathSync(pkgDir);
    if (tool === "bun") {
      const nativeBin = join(realPkgDir, "bin", "bun.native");
      if (isExecutableFile(nativeBin) && isElfBinary(nativeBin)) {
        out.push({
          tool,
          kind: "binary",
          path: realpathSync(nativeBin),
          version: name,
          source: "vite-plus",
          priority,
        });
        continue;
      }
      if (isExecutableFile(join(realPkgDir, "bin", "bun"))) {
        out.push({
          tool,
          kind: "package",
          path: realPkgDir,
          binDir: "bin",
          version: name,
          source: "vite-plus",
          priority,
        });
      }
    } else if (tool === "npm") {
      if (existsSync(join(realPkgDir, "bin", "npm-cli.js"))) {
        out.push({
          tool,
          kind: "package",
          path: realPkgDir,
          binEntry: "bin/npm-cli.js",
          version: name,
          source: "vite-plus",
          priority,
        });
      }
    } else if (tool === "pnpm" || tool === "yarn") {
      if (isExecutableFile(join(realPkgDir, "bin", tool))) {
        out.push({
          tool,
          kind: "package",
          path: realPkgDir,
          binDir: "bin",
          version: name,
          source: "vite-plus",
          priority,
        });
      }
    }
  }
}

function collectMiseCandidates(
  miseDataDir: string,
  tool: ManagedTool,
  priority: number,
  out: ToolCandidate[],
) {
  const storeDir = join(miseDataDir, "installs", tool);
  if (!existsSync(storeDir)) return;
  let entries: string[];
  try {
    entries = readdirSync(storeDir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!SEMVER_DIR_RE.test(name)) continue;
    const installDir = join(storeDir, name);
    if (!statSync(installDir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const realDir = realpathSync(installDir);
    const binPath = join(realDir, "bin", tool);
    if (isExecutableFile(binPath)) {
      const realBin = realpathSync(binPath);
      if (isElfBinary(realBin)) {
        out.push({ tool, kind: "binary", path: realBin, version: name, source: "mise", priority });
      } else {
        out.push({ tool, kind: "package", path: realDir, binDir: "bin", version: name, source: "mise", priority });
      }
    }
  }
}

function collectCorepackCandidates(
  corepackHome: string,
  tool: ManagedTool,
  priority: number,
  out: ToolCandidate[],
) {
  for (const base of [join(corepackHome, "v1", tool), join(corepackHome, tool)]) {
    if (!existsSync(base)) continue;
    let entries: string[];
    try {
      entries = readdirSync(base);
    } catch {
      return;
    }
    for (const name of entries) {
      if (!SEMVER_DIR_RE.test(name)) continue;
      const versionDir = join(base, name);
      if (!statSync(versionDir, { throwIfNoEntry: false })?.isDirectory()) continue;
      const realDir = realpathSync(versionDir);
      const binScript = join(realDir, "bin", tool);
      const cjsEntry =
        tool === "pnpm" ? "bin/pnpm.cjs" : tool === "yarn" ? "bin/yarn.js" : tool === "npm" ? "bin/npm-cli.js" : null;
      if (isExecutableFile(binScript)) {
        out.push({ tool, kind: "package", path: realDir, binDir: "bin", version: name, source: "corepack", priority });
      } else if (cjsEntry && existsSync(join(realDir, cjsEntry))) {
        out.push({ tool, kind: "package", path: realDir, binEntry: cjsEntry, version: name, source: "corepack", priority });
      }
    }
  }
}

function discoverToolCandidates(
  tool: ManagedTool,
  env: NodeJS.ProcessEnv,
  nodeExecPath: string,
): ToolCandidate[] {
  const candidates: ToolCandidate[] = [];
  const home = env.HOME || homedir();
  const xdgDataHome = env.XDG_DATA_HOME || (home ? join(home, ".local/share") : null);
  const xdgCacheHome = env.XDG_CACHE_HOME || (home ? join(home, ".cache") : null);

  const seenVpHomes = new Set<string>();
  const seenMiseDirs = new Set<string>();
  const seenCorepackDirs = new Set<string>();
  let priority = 0;

  const addVpHome = (dir: string | null | undefined, rank: number) => {
    if (!dir || !existsSync(dir)) return;
    const real = realpathSync(dir);
    if (seenVpHomes.has(real)) return;
    seenVpHomes.add(real);
    collectVitePlusStoreCandidates(real, tool, rank, candidates);
  };
  const addMiseDir = (dir: string | null | undefined, rank: number) => {
    if (!dir || !existsSync(dir)) return;
    const real = realpathSync(dir);
    if (seenMiseDirs.has(real)) return;
    seenMiseDirs.add(real);
    collectMiseCandidates(real, tool, rank, candidates);
  };
  const addCorepackDir = (dir: string | null | undefined, rank: number) => {
    if (!dir || !existsSync(dir)) return;
    const real = realpathSync(dir);
    if (seenCorepackDirs.has(real)) return;
    seenCorepackDirs.add(real);
    collectCorepackCandidates(real, tool, rank, candidates);
  };

  // For npm, prefer the npm bundled with the running Node distribution by default.
  if (tool === "npm") {
    const bundled = join(dirname(dirname(realpathSync(nodeExecPath))), "lib/node_modules/npm");
    if (existsSync(join(bundled, "bin/npm-cli.js"))) {
      const realBundled = realpathSync(bundled);
      const pkg = readJsonObject<{ version?: unknown }>(join(realBundled, "package.json"));
      candidates.push({
        tool: "npm",
        kind: "package",
        path: realBundled,
        binEntry: "bin/npm-cli.js",
        version: typeof pkg?.version === "string" ? pkg.version : null,
        source: "bundled",
        priority: priority++,
      });
    }
  }

  // Respect PATH order: direct binaries keep their PATH priority, while known shims expand
  // into their managed versioned stores at that same priority position.
  for (const dir of (env.PATH ?? "").split(":")) {
    if (!isAbsolute(dir) || dir.split(sep).includes("node_modules") && basename(dir) === ".bin") continue;
    const candidatePath = join(dir, tool);
    if (!isExecutableFile(candidatePath)) continue;
    let real: string;
    try {
      real = realpathSync(candidatePath);
    } catch {
      continue;
    }

    const vpRoot = detectVitePlusRootFromShim(real);
    if (vpRoot) {
      addVpHome(vpRoot, priority++);
      continue;
    }
    const normalized = candidatePath.split(sep).join("/");
    if (normalized.includes("/mise/shims/")) {
      addMiseDir(env.MISE_DATA_DIR || (xdgDataHome ? join(xdgDataHome, "mise") : null), priority++);
      continue;
    }
    if (real.split(sep).join("/").includes("/corepack/")) {
      addCorepackDir(env.COREPACK_HOME || (xdgCacheHome ? join(xdgCacheHome, "node/corepack") : null), priority++);
      continue;
    }
    if (isMultiCallShim(candidatePath, real)) continue;

    if (isElfBinary(real)) {
      candidates.push({
        tool,
        kind: "binary",
        path: real,
        version: null,
        source: "path",
        priority: priority++,
      });
      continue;
    }

    const pkg = packageRootForScript(tool, real);
    if (pkg) {
      const manifest = readJsonObject<{ version?: unknown }>(join(pkg.root, "package.json"));
      candidates.push({
        tool,
        kind: "package",
        path: pkg.root,
        binDir: pkg.binDir,
        binEntry: pkg.binEntry,
        version: typeof manifest?.version === "string" ? manifest.version : null,
        source: "path",
        priority: priority++,
      });
    } else if (isExecutableFile(real)) {
      candidates.push({
        tool,
        kind: "binary",
        path: real,
        version: null,
        source: "path",
        priority: priority++,
      });
    }
  }

  // Standard fallback locations when Tot runs under a minimal service PATH.
  if (tool === "bun" && home) {
    const standaloneBun = join(home, ".bun/bin/bun");
    if (isExecutableFile(standaloneBun)) {
      const real = realpathSync(standaloneBun);
      if (isElfBinary(real)) {
        candidates.push({
          tool: "bun",
          kind: "binary",
          path: real,
          version: null,
          source: "standalone",
          priority: priority++,
        });
      }
    }
  }
  if (tool === "pnpm") {
    for (const standalonePnpm of [
      env.PNPM_HOME ? join(env.PNPM_HOME, "pnpm") : null,
      xdgDataHome ? join(xdgDataHome, "pnpm/pnpm") : null,
    ]) {
      if (!standalonePnpm || !isExecutableFile(standalonePnpm)) continue;
      const real = realpathSync(standalonePnpm);
      if (isElfBinary(real)) {
        candidates.push({
          tool: "pnpm",
          kind: "binary",
          path: real,
          version: null,
          source: "standalone",
          priority: priority++,
        });
      }
    }
  }

  addVpHome(env.VP_HOME, priority++);
  addVpHome(xdgDataHome ? join(xdgDataHome, "vite-plus") : null, priority++);
  addVpHome(home ? join(home, ".vite-plus") : null, priority++);
  addMiseDir(env.MISE_DATA_DIR, priority++);
  addMiseDir(xdgDataHome ? join(xdgDataHome, "mise") : null, priority++);
  addCorepackDir(env.COREPACK_HOME, priority++);
  addCorepackDir(xdgCacheHome ? join(xdgCacheHome, "node/corepack") : null, priority++);

  // Deduplicate by resolved path, keeping highest priority (lowest number).
  const deduped = new Map<string, ToolCandidate>();
  for (const candidate of candidates) {
    const existing = deduped.get(candidate.path);
    if (!existing || candidate.priority < existing.priority) {
      deduped.set(candidate.path, candidate);
    }
  }
  return [...deduped.values()];
}

export function resolveInstalledTool(
  tool: ManagedTool,
  requestedVersion: string | null,
  env: NodeJS.ProcessEnv = process.env,
  nodeExecPath: string = process.execPath,
): ToolCandidate | null {
  const candidates = discoverToolCandidates(tool, env, nodeExecPath);
  if (!candidates.length) return null;

  if (requestedVersion) {
    // Only probe standalone binary --version when we actually need to match a declared version.
    const enriched = candidates.map((candidate) =>
      candidate.version || candidate.kind !== "binary"
        ? candidate
        : { ...candidate, version: probeBinaryVersion(candidate.path) },
    );
    const scored = enriched
      .map((candidate) => ({
        candidate,
        rank: versionMatchRank(candidate.version, requestedVersion),
      }))
      .sort((a, b) => {
        if (a.rank !== b.rank) return b.rank - a.rank;
        const verCmp = compareSemverDesc(a.candidate.version, b.candidate.version);
        if (verCmp !== 0) return verCmp;
        return a.candidate.priority - b.candidate.priority;
      });
    return scored[0]!.rank > 0 ? scored[0]!.candidate : null;
  }

  // Without a declared version, follow PATH/default priority first, breaking ties inside a
  // versioned store by highest semver.
  const sorted = [...candidates].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return compareSemverDesc(a.version, b.version);
  });
  return sorted[0]!;
}

export function sandboxToolchainArgs(
  projectRoot: string,
  options: SandboxToolchainOptions,
): SandboxToolchain {
  const env = options.env ?? process.env;
  const nodeExecPath = options.execPath ?? process.execPath;
  const realNode = realpathSync(nodeExecPath);
  const info = detectProjectToolchain(projectRoot);

  const needed = new Set<ManagedTool>(["npm"]);
  if (options.includeAllInstalledManagers) {
    for (const tool of MANAGED_TOOLS) needed.add(tool);
  } else {
    if (info.declared && (MANAGED_TOOLS as readonly string[]).includes(info.declared.name)) {
      needed.add(info.declared.name as ManagedTool);
    }
    for (const tool of info.lockManagers) needed.add(tool);
    for (const tool of info.scriptManagers) needed.add(tool);
    if (options.command) {
      for (const tool of extractMentionedTools(options.command)) needed.add(tool);
    }
  }

  const mountArgs: string[] = ["--ro-bind", realNode, "/tools/node"];
  const pathDirs: string[] = [];
  if (options.hasProjectModules) pathDirs.push("/project/node_modules/.bin");
  pathDirs.push("/tools");

  const resolved: SandboxToolchain["resolved"] = {};
  for (const tool of MANAGED_TOOLS) {
    if (!needed.has(tool)) continue;
    const requestedVersion = info.declared?.name === tool ? info.declared.version : null;
    const match = resolveInstalledTool(tool, requestedVersion, env, realNode);
    if (!match) continue;
    resolved[tool] = { path: match.path, version: match.version, source: match.source };

    if (match.kind === "binary") {
      mountArgs.push("--ro-bind", match.path, `/tools/${tool}`);
      if (tool === "bun") mountArgs.push("--symlink", "/tools/bun", "/tools/bunx");
      if (tool === "yarn") mountArgs.push("--symlink", "/tools/yarn", "/tools/yarnpkg");
    } else {
      const mountDest = `/tools/lib/${tool}`;
      mountArgs.push("--ro-bind", match.path, mountDest);
      if (tool === "npm") {
        const entry = match.binEntry ?? "bin/npm-cli.js";
        mountArgs.push("--symlink", `${mountDest}/${entry}`, "/tools/npm");
        if (existsSync(join(match.path, "bin/npx-cli.js"))) {
          mountArgs.push("--symlink", `${mountDest}/bin/npx-cli.js`, "/tools/npx");
        }
      } else if (match.binDir) {
        pathDirs.push(`${mountDest}/${match.binDir}`);
      } else if (match.binEntry) {
        mountArgs.push("--symlink", `${mountDest}/${match.binEntry}`, `/tools/${tool}`);
      }
    }
  }

  pathDirs.push("/usr/bin", "/bin");
  const pathValue = pathDirs.join(":");

  const envPairs: [string, string][] = [
    ["HOME", "/tmp"],
    ["PATH", pathValue],
    ["XDG_CACHE_HOME", "/tmp/.cache"],
    ["XDG_CONFIG_HOME", "/tmp/.config"],
    ["XDG_DATA_HOME", "/tmp/.local/share"],
    ["XDG_STATE_HOME", "/tmp/.local/state"],
  ];

  if (resolved.npm) {
    envPairs.push(["npm_config_cache", "/tmp/.npm"], ["npm_config_update_notifier", "false"]);
  }
  if (resolved.pnpm) {
    envPairs.push(
      ["PNPM_CONFIG_OFFLINE", "true"],
      ["PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS", "false"],
      ["npm_config_manage_package_manager_versions", "false"],
      ["PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN", "false"],
      ["npm_config_verify_deps_before_run", "false"],
      ["PNPM_CONFIG_UPDATE_NOTIFIER", "false"],
    );
  }
  if (resolved.yarn) {
    envPairs.push(
      ["YARN_INSTALL_STATE_PATH", "/tmp/yarn-install-state.gz"],
      ["YARN_CACHE_FOLDER", "/tmp/yarn-cache"],
      ["YARN_ENABLE_TELEMETRY", "0"],
      ["YARN_ENABLE_NETWORK", "0"],
    );
  }
  if (resolved.bun) {
    envPairs.push(["BUN_INSTALL_CACHE_DIR", "/tmp/.bun-cache"]);
  }

  const envArgs = envPairs.flatMap(([key, value]) => ["--setenv", key, value]);
  return { mountArgs, envArgs, pathValue, resolved };
}

function hasInstalledModules(modulesDir: string): boolean {
  const stat = lstatSync(modulesDir, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return false;
  try {
    return readdirSync(modulesDir).some((name) => !EPHEMERAL_MODULE_DIRS.has(name));
  } catch {
    return false;
  }
}

/**
 * Prefer dependencies installed in the active preview directory over registered checkout
 * modules so unpublished projects with newly installed packages run in preview.
 */
export function previewDependencyModules(previewPath: string, sourceRoot: string): string | null {
  const previewModules = join(previewPath, "node_modules");
  if (hasInstalledModules(previewModules)) {
    return realpathSync(previewModules);
  }
  const sourceModules = join(sourceRoot, "node_modules");
  if (statSync(sourceModules, { throwIfNoEntry: false })?.isDirectory()) {
    return realpathSync(sourceModules);
  }
  return null;
}

function packageGraph(lock: string): Record<string, LockedPackage> | null {
  if (!lstatSync(lock, { throwIfNoEntry: false })?.isFile()) return null;
  try {
    const packages = JSON.parse(readFileSync(lock, "utf8"))?.packages;
    if (!packages || typeof packages !== "object" || Array.isArray(packages)) return null;
    // Root metadata includes the app version. Only the installed package graph must match.
    delete packages[""];
    return packages;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function verifyNpmInstalledGraph(
  expectedLockPath: string,
  candidateLockPath: string,
  candidateModulesDir: string,
): boolean {
  const reviewed = packageGraph(expectedLockPath);
  if (!reviewed || !isDeepStrictEqual(reviewed, packageGraph(candidateLockPath))) return false;
  return verifyNpmModulesAgainstGraph(reviewed, candidateModulesDir);
}

function verifyNpmModulesAgainstGraph(
  reviewed: Record<string, LockedPackage>,
  candidateModulesDir: string,
): boolean {
  const installed = packageGraph(join(candidateModulesDir, ".package-lock.json"));
  if (
    !installed ||
    Object.entries(reviewed).some(([path, pkg]) => !pkg.optional && !installed[path]) ||
    Object.entries(installed).some(([path, pkg]) => {
      const expected = reviewed[path];
      return (
        !expected ||
        pkg.version !== expected.version ||
        pkg.resolved !== expected.resolved ||
        pkg.integrity !== expected.integrity ||
        pkg.link !== expected.link
      );
    })
  )
    return false;
  return true;
}

function packageDependencySpec(pkg: PackageManifest | null) {
  if (!pkg) return null;
  return {
    dependencies: pkg.dependencies ?? null,
    devDependencies: pkg.devDependencies ?? null,
    optionalDependencies: pkg.optionalDependencies ?? null,
    peerDependencies: pkg.peerDependencies ?? null,
    overrides: pkg.overrides ?? null,
    resolutions: pkg.resolutions ?? null,
  };
}

function directDependencyNames(pkg: PackageManifest | null): string[] {
  if (!pkg) return [];
  const names = new Set<string>();
  for (const section of [pkg.dependencies, pkg.devDependencies]) {
    if (!section || typeof section !== "object" || Array.isArray(section)) continue;
    for (const name of Object.keys(section)) names.add(name);
  }
  return [...names];
}

function allDirectDependenciesPresent(pkg: PackageManifest | null, modulesDir: string): boolean {
  for (const name of directDependencyNames(pkg)) {
    const depPath = join(modulesDir, ...name.split("/"));
    if (!statSync(depPath, { throwIfNoEntry: false })?.isDirectory()) return false;
  }
  return true;
}

function equalRegularFiles(a: string, b: string): boolean {
  const bufA = readRegularFile(a);
  const bufB = readRegularFile(b);
  return Boolean(bufA && bufB && bufA.equals(bufB));
}

function verifyCandidateDependencies(
  snapshotDir: string,
  candidateRoot: string,
  publicationEvidence: boolean,
): string | null {
  const candidateModules = join(candidateRoot, "node_modules");
  if (!hasInstalledModules(candidateModules)) return null;

  const snapshotPkg = readJsonObject<PackageManifest>(join(snapshotDir, "package.json"));
  const candidatePkg = readJsonObject<PackageManifest>(join(candidateRoot, "package.json"));
  const info = detectProjectToolchain(snapshotDir);

  const npmLock = ["package-lock.json", "npm-shrinkwrap.json"].find((name) =>
    lstatSync(join(snapshotDir, name), { throwIfNoEntry: false })?.isFile(),
  );
  const hasPnpmLock = lstatSync(join(snapshotDir, "pnpm-lock.yaml"), { throwIfNoEntry: false })?.isFile();
  const hasYarnLock = lstatSync(join(snapshotDir, "yarn.lock"), { throwIfNoEntry: false })?.isFile();
  const bunLock = ["bun.lock", "bun.lockb"].find((name) =>
    lstatSync(join(snapshotDir, name), { throwIfNoEntry: false })?.isFile(),
  );

  const presentLocks: ManagedTool[] = [];
  if (npmLock) presentLocks.push("npm");
  if (hasPnpmLock) presentLocks.push("pnpm");
  if (hasYarnLock) presentLocks.push("yarn");
  if (bunLock) presentLocks.push("bun");

  if (presentLocks.length > 0) {
    const declaredName = info.declared?.name;
    const locksToVerify =
      declaredName && presentLocks.includes(declaredName as ManagedTool)
        ? [declaredName as ManagedTool]
        : presentLocks;

    for (const lockKind of locksToVerify) {
      if (lockKind === "npm") {
        if (!verifyNpmInstalledGraph(join(snapshotDir, npmLock!), join(candidateRoot, npmLock!), candidateModules))
          return null;
      } else if (lockKind === "pnpm") {
        const snapLock = join(snapshotDir, "pnpm-lock.yaml");
        const candLock = join(candidateRoot, "pnpm-lock.yaml");
        if (!equalRegularFiles(snapLock, candLock)) return null;
        if (snapshotPkg && !isDeepStrictEqual(packageDependencySpec(snapshotPkg), packageDependencySpec(candidatePkg)))
          return null;
        const installedPnpmLock = join(candidateModules, ".pnpm", "lock.yaml");
        if (lstatSync(installedPnpmLock, { throwIfNoEntry: false })?.isFile()) {
          if (!equalRegularFiles(snapLock, installedPnpmLock)) return null;
        } else {
          const hasModulesYaml = lstatSync(join(candidateModules, ".modules.yaml"), { throwIfNoEntry: false })?.isFile();
          if (!hasModulesYaml) return null;
          if (publicationEvidence && directDependencyNames(snapshotPkg).length > 0) return null;
        }
        if (!allDirectDependenciesPresent(snapshotPkg, candidateModules)) return null;
      } else if (lockKind === "yarn") {
        const snapLock = join(snapshotDir, "yarn.lock");
        const candLock = join(candidateRoot, "yarn.lock");
        if (!equalRegularFiles(snapLock, candLock)) return null;
        if (snapshotPkg && !isDeepStrictEqual(packageDependencySpec(snapshotPkg), packageDependencySpec(candidatePkg)))
          return null;
        const hasYarnState =
          lstatSync(join(candidateModules, ".yarn-state.yml"), { throwIfNoEntry: false })?.isFile() ||
          lstatSync(join(candidateModules, ".yarn-integrity"), { throwIfNoEntry: false })?.isFile();
        if (!hasYarnState) return null;
        if (!allDirectDependenciesPresent(snapshotPkg, candidateModules)) return null;
      } else if (lockKind === "bun") {
        const snapLock = join(snapshotDir, bunLock!);
        const candLock = join(candidateRoot, bunLock!);
        if (!equalRegularFiles(snapLock, candLock)) return null;
        if (snapshotPkg && !isDeepStrictEqual(packageDependencySpec(snapshotPkg), packageDependencySpec(candidatePkg)))
          return null;
        if (!allDirectDependenciesPresent(snapshotPkg, candidateModules)) return null;
      }
    }
    return candidateModules;
  }

  // No lockfile in snapshot: refuse unpinned modules for publication evidence, while allowing
  // normal development checks when manifest dependency specs and installed packages match.
  if (publicationEvidence) return null;
  if (!snapshotPkg || !candidatePkg) return null;
  if (!isDeepStrictEqual(packageDependencySpec(snapshotPkg), packageDependencySpec(candidatePkg))) return null;

  // Even without a snapshot lockfile, never mount a candidate whose own lockfile disagrees with its install.
  for (const candNpmLock of ["package-lock.json", "npm-shrinkwrap.json"]) {
    const graph = packageGraph(join(candidateRoot, candNpmLock));
    if (graph && !verifyNpmModulesAgainstGraph(graph, candidateModules)) return null;
  }
  const candPnpmLock = join(candidateRoot, "pnpm-lock.yaml");
  const candInstalledPnpmLock = join(candidateModules, ".pnpm", "lock.yaml");
  if (
    lstatSync(candPnpmLock, { throwIfNoEntry: false })?.isFile() &&
    lstatSync(candInstalledPnpmLock, { throwIfNoEntry: false })?.isFile() &&
    !equalRegularFiles(candPnpmLock, candInstalledPnpmLock)
  ) {
    return null;
  }

  if (!allDirectDependenciesPresent(snapshotPkg, candidateModules)) return null;
  return candidateModules;
}

export function resolveCheckDependencyModules(
  snapshotDir: string,
  candidates: readonly (string | null | undefined)[],
  options: { publicationEvidence: boolean },
): string | null {
  if (lstatSync(join(snapshotDir, "node_modules"), { throwIfNoEntry: false })) return null;
  const seen = new Set<string>();
  for (const raw of candidates) {
    if (!raw || !existsSync(raw)) continue;
    let real: string;
    try {
      real = realpathSync(raw);
    } catch {
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    const verified = verifyCandidateDependencies(snapshotDir, real, options.publicationEvidence);
    if (verified) return verified;
  }
  return null;
}

/**
 * Node bootstrap snippet used by checks to symlink read-only /runtime/node_modules entries into a
 * writable /project/node_modules tmpfs, matching preview-runner.cjs so tools like Vite and Vite+
 * can write ephemeral caches (.vite, .cache) without mutating host dependencies.
 */
export const CHECK_MODULE_OVERLAY_COMMAND =
  '/tools/node -e \'const fs=require("node:fs");for(const n of fs.readdirSync("/runtime/node_modules"))if(![".vite",".vite-temp",".cache"].includes(n))fs.symlinkSync("/runtime/node_modules/"+n,"/project/node_modules/"+n)\' && exec /bin/sh -c "$1"';
