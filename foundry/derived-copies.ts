import { createHash } from "node:crypto";
import { closeSync, constants, lstatSync, openSync, readdirSync, readSync, realpathSync,
  renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Store } from "../src/store.ts";
import { listGroups } from "./groups.ts";
import { readCompactVersion, snapshotRecord, type ProjectSnapshot } from "./snapshots.ts";
import type { Board } from "./workspace.ts";

// `materialize` writes `review-XXXXXX` copies of immutable snapshots into the managed checkout.
// Nothing removed them, and any entry blocks retirement and discard.
export const copyName = /^(?:\.reclaim-)?review-[A-Za-z0-9]{6}$/;
const live = new Map<string, AbortController | undefined>();

/** A check holds its copy so a concurrent cleanup cannot delete it out from under the sandbox. */
export function holdDerivedCopy(path: string, controller?: AbortController) {
  live.set(path, controller);
  return () => void live.delete(path);
}

export function workspaceCheckInUse(checkout: string) {
  return [...live.keys()].some((path) => dirname(path) === checkout);
}

export function stopWorkspaceChecks(checkout: string) {
  for (const [path, controller] of live) if (dirname(path) === checkout) controller?.abort();
}

type Scanned = { files: Map<string, { mode: number; size: number }>; bytes: number };
export type Reclaimed = { removed: number; bytes: number; kept: { name: string; reason: string }[] };

function scan(root: string): Scanned | null {
  const files = new Map<string, { mode: number; size: number }>();
  let bytes = 0;
  const walk = (dir: string, prefix: string): boolean => {
    const names = readdirSync(dir);
    if (prefix && !names.length) return false;
    for (const name of names) {
      const path = join(dir, name), stat = lstatSync(path);
      bytes += stat.blocks * 512;
      const relative = prefix + name;
      if (stat.isDirectory()) {
        if (!walk(path, relative + "/")) return false;
      } else if (stat.isFile() && stat.nlink === 1) {
        files.set(relative, { mode: stat.mode & 0o777, size: stat.size });
      } else return false;
    }
    return true;
  };
  bytes += lstatSync(root).blocks * 512;
  return walk(root, "") ? { files, bytes } : null;
}

function sha256(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const hash = createHash("sha256"), buffer = Buffer.alloc(1 << 20);
    for (let n; (n = readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, n));
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

/** Every snapshot this workspace could have materialized: its history and its review groups. */
function candidates(store: Store, board: Board) {
  const ids = new Set<string>();
  for (let cursor: string | null = board.head; cursor && !ids.has(cursor) && ids.size < 5000;) {
    ids.add(cursor);
    cursor = store.get<ProjectSnapshot>("project-version:snapshot:" + cursor)?.parent ?? null;
  }
  for (const group of listGroups(store, board)) ids.add(group.snapshot);
  return [...ids].flatMap((id) => {
    try {
      return [snapshotRecord(store, id)];
    } catch {
      return [];
    }
  });
}

const fileSize = (store: Store, blob: string) =>
  readCompactVersion(store, blob).size;

function matchesSnapshot(store: Store, root: string, scanned: Scanned, snapshots: ProjectSnapshot[]) {
  const shaped = snapshots.filter((snapshot) => snapshot.files.length === scanned.files.size &&
    snapshot.files.every((file) => {
      const found = scanned.files.get(file.path);
      return found?.mode === file.mode && found.size === fileSize(store, file.blob);
    }));
  if (!shaped.length) return false;
  const hashes = new Map<string, string>();
  const hashOf = (path: string) => {
    if (!hashes.has(path)) hashes.set(path, sha256(join(root, path)));
    return hashes.get(path);
  };
  return shaped.some((snapshot) => snapshot.files.every((file) => hashOf(file.path) === file.blob));
}

/**
 * Delete review copies in a finished managed checkout when every byte matches a snapshot of the
 * same workspace. A copy with edits, extra entries, links, or an active check is kept.
 * Callers decide whether the workspace is finished and idle before calling this.
 */
export function reclaimDerivedCopies(store: Store, board: Board): Reclaimed {
  const result: Reclaimed = { removed: 0, bytes: 0, kept: [] };
  const checkout = board.checkout;
  const stat = lstatSync(checkout, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isDirectory() || realpathSync(checkout) !== checkout ||
      `${stat.dev}:${stat.ino}` !== board.directoryIdentity) return result;
  let snapshots: ProjectSnapshot[] | null = null;
  for (const name of readdirSync(checkout)) {
    if (!copyName.test(name)) continue;
    const original = join(checkout, name);
    const keep = (reason: string) => result.kept.push({ name, reason });
    if (live.has(original)) {
      keep("A check is still using this copy.");
      continue;
    }
    const entry = lstatSync(original);
    if (!entry.isDirectory()) {
      keep("This entry is not a directory created by Foundry.");
      continue;
    }
    // Move it out of reach of path-based writers before the final byte comparison.
    const aside = name.startsWith(".reclaim-") ? original
      : join(checkout, ".reclaim-" + name);
    if (aside !== original) {
      if (lstatSync(aside, { throwIfNoEntry: false })) {
        keep("A previous cleanup of this copy did not finish.");
        continue;
      }
      renameSync(original, aside);
    }
    const restore = (reason: string) => {
      // Never rename over a new copy that took the original name meanwhile.
      if (aside !== original && !lstatSync(original, { throwIfNoEntry: false })) renameSync(aside, original);
      keep(reason);
    };
    try {
      const moved = lstatSync(aside);
      if (moved.dev !== entry.dev || moved.ino !== entry.ino) {
        restore("This copy was replaced during cleanup.");
        continue;
      }
      const scanned = scan(aside);
      snapshots ??= candidates(store, board);
      if (!scanned || !matchesSnapshot(store, aside, scanned, snapshots)) {
        restore("This copy has changes that are not saved in the workspace history.");
        continue;
      }
      rmSync(aside, { recursive: true });
      result.removed++;
      result.bytes += scanned.bytes;
    } catch (error) {
      if (lstatSync(aside, { throwIfNoEntry: false })) restore("Could not verify this copy.");
      else throw error;
    }
  }
  return result;
}
