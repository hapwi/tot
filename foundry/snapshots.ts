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
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import type { Store } from "../src/store.ts";

export const resetBaseKey = (environment: string, project: string) =>
  "foundry-main-base:" + JSON.stringify([environment, project]);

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
  if (parts.length === 1) {
    chunk(store, parts[0]!);
    return parts[0]!;
  }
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
  if (file) return file;
  // A single chunk is already keyed by the digest of the complete file.
  const size = store.statement("SELECT length(bytes) AS size FROM project_file_chunks WHERE hash=?").get(id)?.size;
  if (typeof size !== "number") throw new Error("Missing project file version.");
  return { parts: [id], lengths: [size], size };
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
function readBytes(store: Store, file: ReturnType<typeof object>, offset: number, length: number) {
  const size = Math.min(length, file.size - offset);
  if (!size) return Buffer.alloc(0);
  const end = offset + size;
  let pos = 0;
  const parts: Buffer[] = [];
  for (const [i, hash] of file.parts.entries()) {
    if (pos < offset) {
      const partSize = file.lengths?.[i] ?? store
        .statement("SELECT length(bytes) AS size FROM project_file_chunks WHERE hash=?")
        .get(hash)?.size;
      if (typeof partSize !== "number") throw new Error("Missing project file chunk.");
      if (pos + partSize <= offset) {
        pos += partSize;
        continue;
      }
    }
    const bytes = chunk(store, hash);
    const start = Math.max(0, offset - pos);
    if (bytes.length > start) parts.push(bytes.subarray(start, end - pos));
    pos += bytes.length;
    if (pos >= end) break;
  }
  if (pos < end) throw new Error("Incomplete project file version.");
  return Buffer.concat(parts, size);
}
export function readVersion(store: Store, id: string | null, offset = 0) {
  if (id === null) return { text: null, size: 0 };
  const file = object(store, id);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size)
    throw new Error("Invalid byte offset.");
  const bytes = readBytes(store, file, offset, chunkSize),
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
export function readTextVersion(store: Store, id: string, maxBytes: number) {
  const file = object(store, id);
  if (file.size > maxBytes) return null;
  const bytes = readBytes(store, file, 0, file.size);
  const text = bytes.toString("utf8");
  return text.includes("\0") || !Buffer.from(text).equals(bytes) ? null : text;
}
export function readCompactVersion(
  store: Store,
  id: string | null,
  offset?: unknown,
  length?: unknown,
) {
  const file = id === null ? null : object(store, id);
  const size = file?.size ?? 0;
  if (offset === undefined && length === undefined) return { size };

  const start = offset === undefined ? 0 : offset;
  if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 || start > size)
    throw new Error("Invalid byte offset.");
  const limit = length === undefined ? 16 * 1024 : length;
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > chunkSize)
    throw new Error("Use a byte length from 1 to " + chunkSize + ".");
  const bytes = file ? readBytes(store, file, start, limit) : Buffer.alloc(0);
  const nextOffset = start + bytes.length;
  return {
    size,
    encoding: "base64" as const,
    data: bytes.toString("base64"),
    offset: start,
    nextOffset,
    eof: nextOffset === size,
  };
}
type SnapshotDelta = Omit<ProjectSnapshot, "files"> & { changed: Entry[]; removed: string[] };
type PackedSnapshot = Omit<ProjectSnapshot, "files"> & { packedFiles: string };
type StoredSnapshot = ProjectSnapshot | SnapshotDelta | PackedSnapshot;
const maxDeltaDepth = 32;
const byPath = (a: Entry, b: Entry) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

function loadManifest(store: Store, id: string) {
  const deltas: SnapshotDelta[] = [];
  let record = store.get<StoredSnapshot>("project-version:snapshot:" + id);
  while (record && "changed" in record) {
    if (!record.parent || deltas.length >= maxDeltaDepth) throw new Error("Invalid snapshot delta chain.");
    deltas.push(record);
    record = store.get<StoredSnapshot>("project-version:snapshot:" + record.parent);
  }
  if (!record) throw new Error("Unknown project snapshot.");
  const files: Entry[] = "files" in record ? record.files :
    JSON.parse(inflateRawSync(Buffer.from(record.packedFiles, "base64")).toString("utf8"));
  const latest = deltas[0] ?? record;
  const { parent, createdAt, reason, actor, runId } = latest;
  const snapshot: ProjectSnapshot = { parent, createdAt, reason, actor, runId, files };
  if (deltas.length) {
    const tree = new Map(files.map((file) => [file.path, file]));
    for (const delta of deltas.reverse()) {
      for (const name of delta.removed) tree.delete(name);
      for (const file of delta.changed) tree.set(file.path, file);
    }
    snapshot.files = [...tree.values()].sort(byPath);
  }
  return { snapshot, depth: deltas.length };
}

/** Entries physically present in this record. Parent records are traced separately during cleanup. */
export function storedSnapshotEntries(store: Store, id: string): Entry[] {
  const record = store.get<StoredSnapshot>("project-version:snapshot:" + id);
  if (!record) throw new Error("Unknown project snapshot.");
  if ("changed" in record) return record.changed;
  return "files" in record ? record.files : JSON.parse(inflateRawSync(Buffer.from(record.packedFiles, "base64")).toString("utf8"));
}

export function snapshotRecord(store: Store, id: string) {
  return loadManifest(store, id).snapshot;
}
export function saveSnapshot(store: Store, snap: ProjectSnapshot, scope?: { projectId: string; environmentId: string }) {
  snap.createdAt = new Date().toISOString();
  snap.files.sort(byPath);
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
  const { files, ...metadata } = snap;
  let stored: StoredSnapshot = snap;
  const fullManifest = JSON.stringify(files);
  const fullSize = Buffer.byteLength(fullManifest);
  if (snap.parent) {
    const base = loadManifest(store, snap.parent);
    if (base.depth < maxDeltaDepth) {
      const previous = new Map(base.snapshot.files.map((file) => [file.path, file]));
      const changed = files.filter((file) => {
        const before = previous.get(file.path);
        previous.delete(file.path);
        return before?.blob !== file.blob || before.mode !== file.mode;
      });
      const delta = { changed, removed: [...previous.keys()] };
      if (Buffer.byteLength(JSON.stringify(delta)) < fullSize / 2) stored = { ...metadata, ...delta };
    }
  }
  if (stored === snap && fullSize >= 4096) {
    const packedFiles = deflateRawSync(fullManifest).toString("base64");
    if (packedFiles.length < fullSize) stored = { ...metadata, packedFiles };
  }
  store.set("project-version:snapshot:" + id, scope ? { ...stored, projectId: scope.projectId, environmentId: scope.environmentId } : stored);
  return id;
}
// A preview scan only compares content. Pass a store when importing an actual version.
export function importFile(store: Store | null, root: string, path: string, buffer?: Buffer): Entry {
  const filename = join(root, projectPath(path));
  if (realpathSync.native(dirname(filename)) !== dirname(filename) || !lstatSync(filename).isFile())
    throw new Error("Select regular files in the project.");
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const start = fstatSync(fd, { bigint: true });
    const parts: string[] = [];
    const hash = store ? null : createHash("sha256");
    const buf = buffer ?? Buffer.allocUnsafe(chunkSize);
    for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) {
      const bytes = buf.subarray(0, n);
      if (store) parts.push(putChunk(store, bytes));
      else hash!.update(bytes);
    }
    const end = fstatSync(fd, { bigint: true });
    if (start.ctimeNs !== end.ctimeNs || start.size !== end.size)
      throw new Error("Source changed during import: " + path);
    return { path, mode: Number(start.mode & 0o777n), blob: store ? fileObject(store, parts) : hash!.digest("hex") };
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

/** Default managed teams share the tracked working files, including local edits. */
export function importTrackedFiles(store: Store, root: string, includeUntracked = false) {
  const options = { cwd: root, timeout: 15000, maxBuffer: 16 * 1024 * 1024,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))), GIT_CEILING_DIRECTORIES: dirname(root), LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"] };
  const untracked = ["--others", "--exclude-standard", ...[
    "node_modules/", "dist/", "build/", "coverage/", ".next/", ".cache/", ".turbo/", ".convex/",
    ".env", ".env.*", ".npmrc", ".envrc", ".netrc", "*.pem", "*.key", "*.p8",
  ].map((pattern) => "--exclude=" + pattern)];
  const args = ["ls-files", "--cached", ...(includeUntracked ? untracked : []), "-z", "--", "."];
  let listing: Buffer;
  try {
    listing = execFileSync("git", ["--no-optional-locks", ...args], options);
  } catch (error) {
    if (!/not a git repository/i.test(String((error as { stderr?: Buffer }).stderr)))
      throw new Error("Could not read the registered project's files.", { cause: error });
    // Use Git's ignore-file matching without initializing or changing the user's folder.
    const metadata = mkdtempSync(join(tmpdir(), "tot-source-"));
    try {
      execFileSync("git", ["init", "--quiet", "--bare", "--template=", metadata], options);
      listing = execFileSync("git", ["--git-dir", metadata, "--work-tree", root,
        "ls-files", ...untracked, "-z", "--", "."], options);
    } finally {
      rmSync(metadata, { recursive: true, force: true });
    }
  }
  const paths = listing.toString("utf8");
  if (!Buffer.from(paths).equals(listing)) throw new Error("Git source paths must be UTF-8.");
  const files: Entry[] = [];
  for (const name of new Set(paths.split("\0").filter(Boolean))) {
    const path = projectPath(name);
    if (lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile())
      files.push(importFile(store, root, path));
  }
  return files;
}

export function importCommit(store: Store, root: string, commit: string, paths: string[], trackedOnly = false): Entry[] {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error("Provide the full Git commit ID.");
  const git = (args: string[], io?: { input: string; output?: number }) =>
    execFileSync("git", ["--no-optional-locks", "--no-replace-objects", "-C", root, ...args], {
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
        GIT_ALLOW_PROTOCOL: "",
        GIT_NO_LAZY_FETCH: "1",
      },
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      input: io?.input,
      stdio: [io ? "pipe" : "ignore", io?.output ?? "pipe", "pipe"],
    });
  let listed: Buffer;
  try {
    listed = git(["ls-tree", "-r", "-l", "-z", commit + "^{commit}", "--", "."]);
  } catch {
    throw new Error("The pinned source commit is not available in the registered repository: " + commit);
  }
  const listing = listed.toString("utf8");
  if (!Buffer.from(listing).equals(listed)) throw new Error("Git source paths must be UTF-8.");
  const requested = new Set(paths);
  const matched = new Set<string>();
  const blobs = new Map<string, { size: number; object?: string }>();
  const files: { path: string; oid: string; mode: number }[] = [];
  for (const record of listing.split("\0").slice(0, -1)) {
    const tab = record.indexOf("\t");
    const path = record.slice(tab + 1);
    let selected = !requested.size;
    for (
      let prefix = requested.size ? path : "";
      prefix;
      prefix = prefix.substring(0, prefix.lastIndexOf("/"))
    ) {
      if (!requested.has(prefix)) continue;
      matched.add(prefix);
      selected = true;
    }
    if (!selected) continue;
    projectPath(path);
    const [mode, type, oid, length] = record.slice(0, tab).split(/ +/);
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
      if (trackedOnly) continue;
      throw new Error("Pinned source supports regular files only: " + path);
    }
    const size = Number(length);
    if (!oid || !Number.isSafeInteger(size) || size < 0) throw new Error("Invalid Git tree entry.");
    if (!blobs.has(oid)) blobs.set(oid, { size });
    files.push({ path, oid, mode: mode === "100755" ? 0o755 : 0o644 });
  }
  for (const path of requested)
    if (!matched.has(path)) throw new Error("Source path not found at " + commit + ": " + path);

  const input = ["info " + commit, ...Array.from(blobs.keys(), (oid) => "contents " + oid)].join("\n") + "\n";
  const header = (oid: string, size: number) => oid + " blob " + size + "\n";
  const importBatch = (read: (size: number) => Buffer) => {
    // ls-tree also accepts annotated tags. Verify the supplied ID itself in the same Git process.
    const prefix = commit + " commit ";
    if (read(prefix.length).toString("ascii") !== prefix)
      throw new Error("The source ID must identify an exact Git commit.");
    let digits = 0;
    for (let byte = read(1)[0]; byte !== 10; byte = read(1)[0]) {
      if (byte === undefined || byte < 48 || byte > 57 || ++digits > 20)
        throw new Error("Invalid Git commit header.");
    }
    if (!digits) throw new Error("Invalid Git commit header.");
    if (!files.length && !trackedOnly) throw new Error("The pinned source contains no selected regular files.");
    for (const [oid, blob] of blobs) {
      const expected = header(oid, blob.size);
      if (read(expected.length).toString("utf8") !== expected)
        throw new Error("Cannot read pinned Git blob: " + oid);
      const parts: string[] = [];
      for (let remaining = blob.size; remaining > 0; remaining -= chunkSize) {
        const bytes = read(Math.min(remaining, chunkSize));
        if (bytes.length !== Math.min(remaining, chunkSize)) throw new Error("Incomplete Git source batch.");
        parts.push(putChunk(store, bytes));
      }
      blob.object = fileObject(store, parts);
      if (read(1)[0] !== 10) throw new Error("Invalid Git source batch.");
    }
    return files.map(({ path, oid, mode }) => ({ path, mode, blob: blobs.get(oid)!.object! }));
  };
  let batchSize = 0;
  for (const [oid, blob] of blobs) batchSize += header(oid, blob.size).length + blob.size + 1;
  if (batchSize <= 4 * 1024 * 1024) {
    const bytes = git(["cat-file", "--batch-command"], { input });
    let offset = 0;
    return importBatch((size) => {
      const start = offset;
      offset += size;
      return bytes.subarray(start, offset);
    });
  }
  // Large imports spool to disk so a repository never has to fit in a subprocess buffer.
  const temp = mkdtempSync(join(store.directory, "project-import-"));
  try {
    const fd = openSync(join(temp, "objects"), "wx+", 0o600);
    try {
      git(["cat-file", "--batch-command"], { input, output: fd });
      const buffer = Buffer.allocUnsafe(chunkSize);
      let offset = 0;
      return importBatch((size) => {
        for (let pos = 0; pos < size;) {
          const count = readSync(fd, buffer, pos, size - pos, offset);
          if (!count) throw new Error("Incomplete Git source batch.");
          pos += count;
          offset += count;
        }
        return buffer.subarray(0, size);
      });
    } finally {
      closeSync(fd);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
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
function writeFiles(store: Store, files: readonly Entry[], path: string) {
  for (const file of files) {
    const dest = join(path, projectPath(file.path));
    mkdirSync(dirname(dest), { recursive: true });
    writeSnapshotFile(store, file, dest);
  }
}
export function materialize(store: Store, id: string, root: string) {
  const path = mkdtempSync(join(root, "review-"));
  try {
    writeFiles(store, snapshotRecord(store, id).files, path);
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
    const sides = [base, head].map((id) => snapshotRecord(store, id).files);
    const byPath = sides.map((files) => new Map(files.map((file) => [file.path, file])));
    const changed = new Set([...byPath[0]!.keys(), ...byPath[1]!.keys()].filter((name) => {
      const before = byPath[0]!.get(name), after = byPath[1]!.get(name);
      return before?.blob !== after?.blob || ((before?.mode ?? 0) & 0o111) !== ((after?.mode ?? 0) & 0o111);
    }));
    // Untouched paths are identical on both sides and cannot contribute to a Git patch.
    // Keep deletions, additions and mode changes so Git still builds the exact binary diff.
    const trees = sides.map((files, i) => {
      const delta = files.filter((file) => changed.has(file.path));
      const dir = join(temp, String(i));
      mkdirSync(dir);
      writeFiles(store, delta, dir);
      git(["read-tree", "--empty"], dir);
      for (const file of delta) {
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
