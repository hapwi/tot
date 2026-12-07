import { lstatSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";

export type WorkingTreeSummary = {
  additions: number;
  deletions: number;
  truncated: boolean;
};

type StatStamp = {
  exists: boolean;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
  mode: number;
};

type PathStamp = {
  path: string;
  stamp: StatStamp;
};

type CachedRepoSummary = {
  summary: WorkingTreeSummary;
  meta: PathStamp[];
  headContent: string;
  trackedFiles: PathStamp[];
  directories: PathStamp[] | null;
};

const MAX_CACHE_ENTRIES = 128;
const MAX_INDEX_ENTRIES = 8000;
const MAX_TRACKED_DIRS = 400;
const RACY_WINDOW_MS = 25;
const LSTAT_YIELD_CHUNK = 250;

const repoCache = new Map<string, CachedRepoSummary>();

function readStamp(path: string): StatStamp {
  const st: Stats | undefined = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return { exists: false, mtimeMs: 0, ctimeMs: 0, size: 0, ino: 0, mode: 0 };
  return {
    exists: true,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    size: st.size,
    ino: st.ino,
    mode: st.mode,
  };
}

function sameStamp(a: StatStamp, b: StatStamp): boolean {
  return (
    a.exists === b.exists &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs &&
    a.size === b.size &&
    a.ino === b.ino &&
    a.mode === b.mode
  );
}

function isRacy(stamp: StatStamp, observedAtMs: number): boolean {
  if (!stamp.exists) return false;
  return stamp.mtimeMs >= observedAtMs - RACY_WINDOW_MS || stamp.ctimeMs >= observedAtMs - RACY_WINDOW_MS;
}

function resolveGitDirs(root: string): { gitDir: string; commonDir: string } | null {
  const dotGit = join(root, ".git");
  const st = lstatSync(dotGit, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isDirectory()) return { gitDir: dotGit, commonDir: dotGit };
  if (!st.isFile()) return null;
  try {
    const content = readFileSync(dotGit, "utf8");
    const match = /^gitdir:\s*(.+)$/m.exec(content);
    if (!match) return null;
    const gitDir = resolve(root, match[1]!.trim());
    let commonDir = gitDir;
    const commonFile = join(gitDir, "commondir");
    if (lstatSync(commonFile, { throwIfNoEntry: false })?.isFile()) {
      const rel = readFileSync(commonFile, "utf8").trim();
      if (rel) commonDir = resolve(gitDir, rel);
    }
    return { gitDir, commonDir };
  } catch {
    return null;
  }
}

/**
 * Parses standard Git index v2/v3 tracked paths without spawning git.
 * Returns null for unsupported index versions, merge stages, submodules, sparse/intent-to-add
 * entries, or very large indexes so callers fall back to git directly.
 */
export function parseGitIndexPaths(buf: Buffer): string[] | null {
  if (buf.length < 12) return null;
  if (buf[0] !== 0x44 || buf[1] !== 0x49 || buf[2] !== 0x52 || buf[3] !== 0x43) return null; // "DIRC"
  const version = buf.readUInt32BE(4);
  if (version !== 2 && version !== 3) return null;
  const count = buf.readUInt32BE(8);
  if (count > MAX_INDEX_ENTRIES) return null;
  const paths: string[] = [];
  let offset = 12;
  for (let i = 0; i < count; i++) {
    if (offset + 62 > buf.length) return null;
    const entryStart = offset;
    const mode = buf.readUInt32BE(offset + 24);
    // Submodule gitlink (0160000): inner repo edits are invisible to parent lstat.
    if ((mode & 0o170000) === 0o160000) return null;
    const flags = buf.readUInt16BE(offset + 60);
    // Non-zero merge stage means conflicted index; defer to git.
    if ((flags & 0x3000) !== 0) return null;
    let headerLen = 62;
    if (version === 3 && (flags & 0x4000) !== 0) {
      if (offset + 64 > buf.length) return null;
      const extFlags = buf.readUInt16BE(offset + 62);
      // Skip-worktree (0x4000) or intent-to-add (0x2000): defer to git.
      if ((extFlags & 0x6000) !== 0) return null;
      headerLen = 64;
    }
    const nameStart = offset + headerLen;
    const nameEnd = buf.indexOf(0, nameStart);
    if (nameEnd < 0) return null;
    paths.push(buf.subarray(nameStart, nameEnd).toString("utf8"));
    const entryLen = nameEnd - entryStart;
    offset = entryStart + ((entryLen >> 3) + 1) * 8;
  }
  return paths;
}

function captureGitMeta(root: string): { meta: PathStamp[]; headContent: string; indexPath: string } | null {
  const dirs = resolveGitDirs(root);
  if (!dirs) return null;
  const headPath = join(dirs.gitDir, "HEAD");
  const indexPath = join(dirs.gitDir, "index");
  const packedRefsPath = join(dirs.commonDir, "packed-refs");
  const configPath = join(dirs.commonDir, "config");
  const excludePath = join(dirs.commonDir, "info", "exclude");
  let headContent: string;
  try {
    headContent = readFileSync(headPath, "utf8");
  } catch {
    return null;
  }
  const paths = [headPath, indexPath, packedRefsPath, configPath, excludePath];
  const refMatch = /^ref:\s*(.+)$/m.exec(headContent);
  if (refMatch) {
    paths.push(join(dirs.commonDir, refMatch[1]!.trim()));
  }
  return {
    meta: paths.map((path) => ({ path, stamp: readStamp(path) })),
    headContent,
    indexPath,
  };
}

/**
 * Walks non-denied directories in a repo to bound total file count and collect directory mtimes.
 * Returns null if the repo exceeds the bounded file or directory limits.
 */
export function scanWorkingTreeDirectories(
  root: string,
  isDenied: (name: string) => boolean,
  maxFiles: number,
): { fileCount: number; directories: PathStamp[] } | null {
  const directories: PathStamp[] = [];
  const queue = [root];
  let fileCount = 0;
  while (queue.length > 0) {
    const dir = queue.pop()!;
    if (directories.length >= MAX_TRACKED_DIRS) return null;
    const dirStamp = readStamp(dir);
    if (!dirStamp.exists) return null;
    directories.push({ path: dir, stamp: dirStamp });
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (isDenied(entry.name)) continue;
      if (entry.isDirectory()) {
        queue.push(join(dir, entry.name));
      } else {
        fileCount++;
        if (fileCount > maxFiles) return null;
      }
    }
  }
  return { fileCount, directories };
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolvePromise) => setImmediate(resolvePromise));
}

async function stampsUnchanged(entries: readonly PathStamp[]): Promise<boolean> {
  for (let i = 0; i < entries.length; i++) {
    if (i > 0 && i % LSTAT_YIELD_CHUNK === 0) await yieldEventLoop();
    const entry = entries[i]!;
    if (!sameStamp(entry.stamp, readStamp(entry.path))) return false;
  }
  return true;
}

/**
 * Validates a cached working-tree summary against live filesystem and git metadata stats.
 * Returns the cached summary only if every git ref/index/config, every tracked file, and
 * (for dirty repos) every non-denied directory matches its exact stat stamp.
 */
export async function readValidatedRepoSummary(root: string): Promise<WorkingTreeSummary | null> {
  const cached = repoCache.get(root);
  if (!cached) return null;
  for (const entry of cached.meta) {
    if (!sameStamp(entry.stamp, readStamp(entry.path))) {
      repoCache.delete(root);
      return null;
    }
  }
  if (!(await stampsUnchanged(cached.trackedFiles))) {
    repoCache.delete(root);
    return null;
  }
  if (cached.directories && !(await stampsUnchanged(cached.directories))) {
    repoCache.delete(root);
    return null;
  }
  // Refresh LRU order
  repoCache.delete(root);
  repoCache.set(root, cached);
  return cached.summary;
}

export type RepoSnapshotHandle = {
  meta: PathStamp[];
  headContent: string;
  trackedFiles: PathStamp[];
  observedAtMs: number;
};

/**
 * Captures pre-git filesystem stamps so a subsequent commit to cache can reject torn reads
 * (any modification occurring concurrently with git) and racy-git timestamps.
 */
export async function captureRepoSnapshot(root: string): Promise<RepoSnapshotHandle | null> {
  const observedAtMs = Date.now();
  const captured = captureGitMeta(root);
  if (!captured) return null;
  for (const entry of captured.meta) {
    if (isRacy(entry.stamp, observedAtMs)) return null;
  }
  let indexBuf: Buffer;
  try {
    indexBuf = readFileSync(captured.indexPath);
  } catch {
    return null;
  }
  const relPaths = parseGitIndexPaths(indexBuf);
  if (!relPaths) return null;
  const trackedFiles: PathStamp[] = [];
  for (let i = 0; i < relPaths.length; i++) {
    if (i > 0 && i % LSTAT_YIELD_CHUNK === 0) await yieldEventLoop();
    const absPath = join(root, relPaths[i]!);
    const stamp = readStamp(absPath);
    if (isRacy(stamp, observedAtMs)) return null;
    trackedFiles.push({ path: absPath, stamp });
  }
  return {
    meta: captured.meta,
    headContent: captured.headContent,
    trackedFiles,
    observedAtMs,
  };
}

/**
 * Stores a verified summary in the bounded LRU cache only if no file changed while git ran
 * and no directory timestamp falls inside the racy-git window.
 */
export async function commitRepoSummary(
  root: string,
  handle: RepoSnapshotHandle | null,
  summary: WorkingTreeSummary,
  directories: PathStamp[] | null,
): Promise<void> {
  if (!handle) return;
  if (directories) {
    const now = Date.now();
    for (const dir of directories) {
      if (isRacy(dir.stamp, now)) return;
    }
  }
  // Confirm nothing mutated while git was executing (prevents caching torn reads).
  for (const entry of handle.meta) {
    if (!sameStamp(entry.stamp, readStamp(entry.path))) return;
  }
  if (!(await stampsUnchanged(handle.trackedFiles))) return;
  if (repoCache.size >= MAX_CACHE_ENTRIES && !repoCache.has(root)) {
    const oldest = repoCache.keys().next().value;
    if (oldest !== undefined) repoCache.delete(oldest);
  }
  repoCache.set(root, {
    summary,
    meta: handle.meta,
    headContent: handle.headContent,
    trackedFiles: handle.trackedFiles,
    directories,
  });
}

export function clearRepoSummaryCache(): void {
  repoCache.clear();
}
