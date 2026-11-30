// Tot's source of truth is SQLite. A snapshot points to immutable file objects, each made up
// of bounded chunks. Working directories are disposable copies made for review and export.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  readdirSync,
  fstatSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import type { Store } from "../src/store.ts";

export const chunkSize = 192 * 1024;
type Entry = { path: string; blob: string; mode: number };
export type ProjectSnapshot = {
  createdAt?: string;
  parent: string | null;
  files: Entry[];
  reason: string;
  actor: string;
  runId: string;
};
const digest = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
export function projectPath(path: unknown): string {
  if (
    typeof path !== "string" ||
    !path ||
    path.length > 1024 ||
    path.includes("\\") ||
    !path
      .split("/")
      .every(
        (part) =>
          part &&
          !/[\x00-\x1f:]/.test(part) &&
          !/[. ]$/.test(part) &&
          ![".", "..", ".git"].includes(part.toLowerCase()),
      )
  )
    throw new Error("Choose an exact project-relative path outside Git metadata.");
  return path;
}
function chunk(store: Store, id: string) {
  const row = store.statement("SELECT bytes FROM project_file_chunks WHERE hash=?").get(id);
  if (!(row?.bytes instanceof Uint8Array)) throw new Error("Missing project file chunk.");
  const bytes = Buffer.from(row.bytes);
  if (digest(bytes) !== id) throw new Error("Corrupt project file chunk.");
  return bytes;
}
export function putChunk(store: Store, bytes: Buffer) {
  if (bytes.length > chunkSize) throw new Error("Use smaller chunks.");
  const id = digest(bytes);
  store
    .statement("INSERT OR IGNORE INTO project_file_chunks(hash,bytes) VALUES (?,?)")
    .run(id, bytes);
  return id;
}
export function fileObject(store: Store, parts: string[]) {
  const hash = createHash("sha256");
  let size = 0;
  const lengths = [];
  for (const part of parts) {
    const bytes = chunk(store, part);
    lengths.push(bytes.length);
    size += bytes.length;
    hash.update(bytes);
  }
  const id = hash.digest("hex");
  if (!store.get("project-version:file:" + id))
    store.set("project-version:file:" + id, { parts, lengths, size });
  return id;
}
function object(store: Store, id: string) {
  const file = store.get<{ parts: string[]; lengths?: number[]; size: number }>(
    "project-version:file:" + id,
  );
  if (!file) throw new Error("Missing project file version.");
  return file;
}
export function gitFileOid(store: Store, id: string, algorithm: "sha1" | "sha256") {
  const file = object(store, id);
  const hash = createHash(algorithm).update("blob " + file.size + "\0");
  for (const part of file.parts) hash.update(chunk(store, part));
  return hash.digest("hex");
}
export function saveBytes(store: Store, bytes: Buffer) {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize)
    parts.push(putChunk(store, bytes.subarray(i, i + chunkSize)));
  return fileObject(store, parts);
}
export function readVersion(store: Store, id: string | null, offset = 0) {
  if (id === null) return { text: null, size: 0 };
  const file = object(store, id);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size)
    throw new Error("Invalid byte offset.");
  let pos = 0,
    remaining = chunkSize;
  const parts: Buffer[] = [];
  for (const [i, hash] of file.parts.entries()) {
    const length = file.lengths?.[i];
    if (length !== undefined && pos + length <= offset) {
      pos += length;
      continue;
    }
    const bytes = chunk(store, hash);
    if (pos + bytes.length > offset) {
      const start = Math.max(0, offset - pos);
      const part = bytes.subarray(start, start + remaining);
      parts.push(part);
      remaining -= part.length;
    }
    pos += bytes.length;
    if (!remaining) break;
  }
  const bytes = Buffer.concat(parts),
    text = bytes.toString("utf8");
  return file.size <= chunkSize &&
    offset === 0 &&
    !text.includes("\0") &&
    Buffer.from(text).equals(bytes)
    ? { size: file.size, text }
    : {
        size: file.size,
        encoding: "base64",
        data: bytes.toString("base64"),
        offset,
        nextOffset: offset + bytes.length,
      };
}
export function snapshotRecord(store: Store, id: string) {
  const snapshot = store.get<ProjectSnapshot>("project-version:snapshot:" + id);
  if (!snapshot) throw new Error("Unknown project snapshot.");
  return snapshot;
}
export function saveSnapshot(store: Store, snap: ProjectSnapshot) {
  snap.createdAt = new Date().toISOString();
  snap.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const seen = new Set<string>();
  for (const file of snap.files) {
    const name = projectPath(file.path).normalize("NFC").toLowerCase();
    if (seen.has(name)) throw new Error("Conflicting project path: " + file.path);
    seen.add(name);
  }
  for (const name of seen) {
    const parts = name.split("/");
    parts.pop();
    while (parts.length) {
      if (seen.has(parts.join("/"))) throw new Error("A file overlaps a project directory.");
      parts.pop();
    }
  }
  const id = digest(JSON.stringify(snap));
  store.set("project-version:snapshot:" + id, snap);
  return id;
}
export function importFile(store: Store, root: string, path: string): Entry {
  const filename = join(root, projectPath(path));
  if (realpathSync(dirname(filename)) !== dirname(filename) || !lstatSync(filename).isFile())
    throw new Error("Select regular files in the project.");
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const start = fstatSync(fd, { bigint: true });
    const parts: string[] = [];
    const buf = Buffer.alloc(chunkSize);
    for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;)
      parts.push(putChunk(store, buf.subarray(0, n)));
    const end = fstatSync(fd, { bigint: true });
    if (start.ctimeNs !== end.ctimeNs || start.size !== end.size)
      throw new Error("Source changed during import: " + path);
    return { path, mode: Number(start.mode & 0o777n), blob: fileObject(store, parts) };
  } finally {
    closeSync(fd);
  }
}
/** A directory seed includes its regular files, without traversing Git metadata or symlinks. */
export function importPaths(store: Store, root: string, paths: unknown[]) {
  const entries = new Map<string, Entry>();
  function visit(path: string) {
    const dir = join(root, projectPath(path));
    if (realpathSync(dirname(dir)) !== dirname(dir))
      throw new Error("Choose a directory without symlinks.");
    if (lstatSync(dir).isDirectory()) {
      for (const name of readdirSync(dir).sort()) {
        if (name.toLowerCase() !== ".git") visit(path + "/" + name);
      }
    } else if (!entries.has(path)) entries.set(path, importFile(store, root, path));
  }
  for (const path of paths) visit(projectPath(path));
  return [...entries.values()];
}
export function writeSnapshotFile(store: Store, file: Entry, dest: string) {
  const fd = openSync(dest, "wx", file.mode);
  try {
    for (const part of object(store, file.blob).parts) writeFileSync(fd, chunk(store, part));
    fchmodSync(fd, file.mode);
  } finally {
    closeSync(fd);
  }
}
function writeTree(store: Store, id: string, path: string) {
  for (const file of snapshotRecord(store, id).files) {
    const dest = join(path, projectPath(file.path));
    mkdirSync(dirname(dest), { recursive: true });
    writeSnapshotFile(store, file, dest);
  }
}
export function materialize(store: Store, id: string, root: string) {
  const path = mkdtempSync(join(root, "review-"));
  try {
    writeTree(store, id, path);
    return path;
  } catch (e) {
    rmSync(path, { recursive: true, force: true });
    throw e;
  }
}
export function exportPatch(store: Store, base: string, head: string, root: string) {
  const temp = mkdtempSync(join(store.directory, "project-export-"));
  const git = (args: string[], cwd: string, output?: number) =>
    execFileSync("git", args, {
      cwd,
      env: {
        PATH: process.env.PATH,
        ...(args[0] !== "init" ? { GIT_DIR: join(temp, "git"), GIT_WORK_TREE: cwd } : {}),
        GIT_INDEX_FILE: join(temp, "index"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      stdio: ["ignore", output ?? "pipe", "pipe"],
      encoding: "utf8",
    });
  const path = join(root, "review-" + randomUUID() + ".patch");
  try {
    git(["init", "--bare", "-q", join(temp, "git")], temp);
    const trees = [base, head].map((id, i) => {
      const dir = join(temp, String(i));
      mkdirSync(dir);
      writeTree(store, id, dir);
      git(["read-tree", "--empty"], dir);
      for (const file of snapshotRecord(store, id).files) {
        const blob = git(
          ["hash-object", "-w", "--no-filters", "--", join(dir, file.path)],
          dir,
        ).trim();
        git(
          [
            "update-index",
            "--add",
            "--cacheinfo",
            (file.mode & 0o111 ? "100755" : "100644") + "," + blob + "," + file.path,
          ],
          dir,
        );
      }
      return git(["write-tree"], dir).trim();
    });
    const fd = openSync(path, "wx", 0o600);
    try {
      git(
        [
          "diff-tree",
          "-r",
          "-p",
          "--binary",
          "--full-index",
          "--no-ext-diff",
          "--no-textconv",
          ...trees,
        ],
        temp,
        fd,
      );
    } catch (e) {
      rmSync(path, { force: true });
      throw e;
    } finally {
      closeSync(fd);
    }
    return path;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
