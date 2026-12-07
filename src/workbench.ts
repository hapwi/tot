import { isRecord, errorMessage } from "./shared/json.ts";
import { isScratchWorkspace } from "./shared/scratch-workspace.ts";
import type { Dirent } from "node:fs";
import type { T3ToolOutput } from "./shared/t3-contracts.ts";
type WorkbenchStore = Pick<Store, "get">;
export type WorkspaceOptions = {
  target?: string | null;
  threadId?: string | null;
  t3?: T3;
  scope?: string | null;
  baseRef?: string | null;
};
type ChangeFile = {
  path: string;
  status: string;
  previousPath?: string;
  additions: number | null;
  deletions: number | null;
};
type LocalPreview = {
  url: string;
  port: number;
  title: string;
  source: "project-process-http";
  verified: "html";
  access: "service-host-loopback";
};
type PreviewResult = {
  protocol: "tot-project-previews-v1";
  instanceId: string | null;
  environmentId: string;
  projectId: string | null;
  scopeKey: string;
  locality: "service-host";
  servers: LocalPreview[];
  incomplete: boolean;
  unavailable?: string;
  observedAt?: string;
  expiresAt?: number;
  notice?: string;
};
import type { T3 } from "./t3.ts";
import { open, realpath, readdir, readlink } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve, relative, isAbsolute, sep, extname } from "node:path";
import { execFile } from "node:child_process";
import { availableParallelism } from "node:os";
import { promisify } from "node:util";
import { request } from "node:http";
import { createHash } from "node:crypto";
import { localWorkerConnection } from "./provider/host-source.ts";
import {
  beginRepoSnapshot,
  commitNonGitDirectory,
  commitRepoSummary,
  readValidatedRepoSummary,
  scanWorkingTreeDirectories,
  type WorkingTreeSummary,
} from "./git-working-tree-cache.ts";
import type { Store } from "./store.ts";
import { URL } from "node:url";
const exec = promisify(execFile);
const MAX_TEXT = 1024 * 1024;
const MAX_IMAGE = 16 * 1024 * 1024;
const hidden = new Set([
  ".git",
  ".t3",
  "node_modules",
  ".next",
  ".cache",
  "dist",
  "build",
  ".ssh",
  ".gnupg",
  ".aws",
  ".local",
]);
const denied = (name: string) =>
  hidden.has(name) ||
  /^\.env(?:\.|$)/i.test(name) ||
  /(?:^|[._-])(?:credentials|secrets?|private[-_]?key)(?:[._-]|$)/i.test(name) ||
  /\.(pem|key|p12|pfx|keystore)$/i.test(name) ||
  /^id_(rsa|ed25519|ecdsa)(\.|$)/.test(name);
const imageTypes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
};
function fail(message: string | undefined, status = 400): never {
  throw Object.assign(new Error(message), { status });
}
export const workbenchCapabilities = {
  files: "local-read-only",
  changes: "local-read-only",
  pullRequests: true,
  terminal: "unavailable",
  preview: "desktop-only",
  previewAutomation: "not-exposed-by-external-t3",
  limits:
    "Reads authorized registered project roots on this machine, and verified T3-reported local worktrees, not remote T3 files. Secret/runtime/build paths and symlink escapes are excluded. Text/diffs are bounded to 1 MiB. T3 continues to own agent execution and its own preview automation.",
};
function inside(root: string, target: string) {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}
export function relativePath(value = "") {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    value.includes("\0") ||
    value.includes("\\") ||
    isAbsolute(value) ||
    /^[a-z]:/i.test(value)
  )
    fail("Use a relative project path.");
  const parts = value.split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === ".." || denied(part)))
    fail("This path is outside the project browser’s allowed files.", 403);
  return parts.join("/");
}
export function authorizedProject(store: WorkbenchStore, projectId: string | null) {
  const connection = store.get("connection"),
    discovery = store.get("discovery");
  const project = discovery?.projects?.find((project) => project.id === projectId);
  const remote = store.get("environment-registry")?.remotes.some((entry) =>
    store.get(`discovery:${entry.slot}` as `discovery:env-${string}`)?.projects.some((saved) => {
      if (saved.id !== projectId) return false;
      // Import preserves the old T3 catalog for exact historical execution references.
      // A disabled, same-host registration of Tot's exact folder is not a remote checkout.
      const importedLocal =
        connection?.owner === "tot" &&
        !entry.enabled &&
        localWorkerConnection(store.get(`connection:${entry.slot}`)) &&
        project?.workspaceRoot === saved.workspaceRoot;
      return !importedLocal;
    }),
  );
  if (remote)
    fail(
      "This project is on another computer or has an ambiguous checkout. Its files, Git changes and changelog are not available in Tot.",
      403,
    );
  if (!connection || discovery?.environmentId !== connection.environmentId)
    fail("Refresh the T3 connection before browsing project files.", 403);
  if (!localWorkerConnection(connection))
    fail(
      "Project files and Git views require T3 on the Tot host. Remote T3 filesystem paths are unavailable here.",
      403,
    );
  if (!project?.workspaceRoot || !isAbsolute(project.workspaceRoot))
    fail("This project has no authorized local root.", 403);
  return { ...project, workspaceRoot: project.workspaceRoot };
}
async function workspace(
  store: WorkbenchStore,
  projectId: string | null,
  options: WorkspaceOptions = {},
) {
  const project = authorizedProject(store, projectId);
  let threadId = options.threadId;
  if (options.target && options.target !== "checkout") {
    if (!options.target.startsWith("thread:")) fail("Choose an available workspace target.");
    const requested = options.target.slice(7);
    if (threadId && threadId !== requested) fail("Workspace target and thread disagree.");
    threadId = requested;
  }
  if (options.target === "checkout" && threadId)
    fail("Choose either checkout or a thread workspace.");
  let root;
  try {
    root = await realpath(project.workspaceRoot);
  } catch {
    fail("This project is not available on the Tot host.", 404);
  }
  let scope = "project-root";
  if (threadId) {
    if (!options.t3 || typeof threadId !== "string" || threadId.length > 1000)
      fail("This thread workspace cannot be verified.");
    const { thread } = await options.t3.call("t3_thread_read", {
      threadId,
      limit: 1,
      maxCharsPerItem: 1,
      runLimit: 1,
    });
    if (thread.projectId !== projectId) fail("This thread belongs to a different project.", 403);
    authorizedProject(store, projectId);
    if (thread.worktreePath) {
      let actual;
      try {
        actual = await realpath(thread.worktreePath);
      } catch {
        fail("This agent workspace is no longer available on the Tot host.", 404);
      }
      const { stdout } = await git(root, ["worktree", "list", "--porcelain", "-z"]);
      const candidates = stdout
        .split("\0")
        .filter((part) => part.startsWith("worktree "))
        .map((part) => part.slice(9));
      const registered = await Promise.all(
        candidates.map((path) => realpath(path).catch(() => null)),
      );
      if (!registered.includes(actual))
        fail("This thread is not bound to a registered local project worktree.", 403);
      if (actual !== root) {
        root = actual;
        scope = "thread-worktree";
      }
    }
  }
  if (authorizedProject(store, projectId).workspaceRoot !== project.workspaceRoot)
    fail("The authorized project root changed. Refresh before browsing.", 403);
  return {
    scope,
    projectId: project.id,
    ...(threadId ? { threadId } : {}),
    root,
    observedAt: new Date().toISOString(),
  };
}
async function projectPath(
  store: WorkbenchStore,
  projectId: string | null,
  requestedPath?: string,
  options?: WorkspaceOptions,
) {
  const selected = await workspace(store, projectId, options);
  const path = relativePath(requestedPath);
  let target;
  try {
    target = await realpath(resolve(selected.root, path));
  } catch {
    fail("This project path is not available on the Tot host.", 404);
  }
  if (!inside(selected.root, target) || relative(selected.root, target).split(sep).some(denied))
    fail("Symlinks cannot escape the authorized project or expose excluded files.", 403);
  return { root: selected.root, target, path, projectId: selected.projectId, workspace: selected };
}
export async function projectFiles(
  store: WorkbenchStore,
  projectId: string | null,
  path = "",
  options: WorkspaceOptions = {},
) {
  const location = await projectPath(store, projectId, path, options);
  let entries: Dirent[];
  try {
    entries = await readdir(location.target, { withFileTypes: true });
  } catch {
    fail("Choose an available project directory.", 404);
  }
  entries = entries.filter(
    (entry) => !denied(entry.name) && (entry.isDirectory() || entry.isFile()),
  );
  entries.sort(
    (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
  );
  return {
    projectId,
    path: location.path,
    workspace: location.workspace,
    entries: entries.slice(0, 500).map((entry) => ({
      name: entry.name,
      path: [location.path, entry.name].filter(Boolean).join("/"),
      kind: entry.isDirectory() ? "directory" : "file",
    })),
    truncated: entries.length > 500,
  };
}
function matchesRevision(ifNoneMatch: string | null | undefined, revision: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch
    .split(",")
    .some((tag) => tag.trim().replace(/^W\//, "").replace(/^"|"$/g, "") === revision);
}

async function fileBytes(
  store: WorkbenchStore,
  projectId: string | null,
  path: string,
  options: WorkspaceOptions,
  ifNoneMatch?: string | null,
) {
  const location = await projectPath(store, projectId, path, options);
  const handle = await open(
    location.target,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    // macOS exposes the opened vnode path through lsof instead of procfs.
    const actual = process.platform === "darwin"
      ? (await exec("/usr/sbin/lsof", ["-a", "-p", String(process.pid), "-d", String(handle.fd), "-F0n"],
          { timeout: 3000 })).stdout.split("\0").find(field => field.startsWith("n/"))?.slice(1)
      : await realpath(`/proc/self/fd/${handle.fd}`);
    if (!actual || !inside(location.root, actual) || relative(location.root, actual).split(sep).some(denied))
      fail("This file moved outside the project.", 403);
    const stat = await handle.stat();
    if (!stat.isFile()) fail("Choose a regular file.");
    const revision = `${stat.mtimeMs}:${stat.size}`;
    if (matchesRevision(ifNoneMatch, revision)) {
      return {
        ...location,
        sizeBytes: stat.size,
        revision,
        mimeType: imageTypes[extname(location.path).toLowerCase()],
        bytes: Buffer.alloc(0),
        truncated: false,
        notModified: true as const,
      };
    }
    const mimeType = imageTypes[extname(location.path).toLowerCase()];
    const limit = mimeType ? MAX_IMAGE : MAX_TEXT;
    if (mimeType && stat.size > limit) fail("This image exceeds the 16 MiB project preview limit.");
    const bytes = Buffer.alloc(Math.min(stat.size, limit));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return {
      ...location,
      sizeBytes: stat.size,
      revision,
      mimeType,
      bytes: bytes.subarray(0, bytesRead),
      truncated: stat.size > bytesRead,
      notModified: false as const,
    };
  } finally {
    await handle.close();
  }
}
export async function projectFile(
  store: WorkbenchStore,
  projectId: string | null,
  path: string,
  options: WorkspaceOptions = {},
  ifNoneMatch?: string | null,
) {
  const file = await fileBytes(store, projectId, path, options, ifNoneMatch);
  if (file.notModified) {
    return {
      notModified: true as const,
      revision: file.revision,
    };
  }
  const base = {
    projectId,
    path: file.path,
    sizeBytes: file.sizeBytes,
    truncated: file.truncated,
    revision: file.revision,
    workspace: file.workspace,
  };
  if (file.mimeType)
    return {
      ...base,
      kind: "image" as const,
      mimeType: file.mimeType,
      url: `/api/workbench/content?${new URLSearchParams({ projectId: file.projectId, path: file.path, ...(file.workspace.threadId ? { threadId: file.workspace.threadId } : {}) })}`,
    };
  if (file.bytes.includes(0)) return { ...base, kind: "unsupported" as const };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes, {
      stream: file.truncated,
    });
    return { ...base, kind: "text" as const, text, lineCount: text ? text.split("\n").length : 0 };
  } catch {
    return { ...base, kind: "unsupported" as const };
  }
}
export async function projectContent(
  store: WorkbenchStore,
  projectId: string | null,
  path: string,
  options: WorkspaceOptions = {},
) {
  const file = await fileBytes(store, projectId, path, options);
  if (!file.mimeType) fail("Only project images can be read through this route.");
  return { bytes: file.bytes, mimeType: file.mimeType };
}
const git = (root: string, args: string[]) =>
  exec("git", ["-C", root, "-c", "core.fsmonitor=false", "--literal-pathspecs", ...args], {
    timeout: 5000,
    maxBuffer: MAX_TEXT + 65536,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
/** Read a committed tree from the registered repository without switching its checkout. */
export async function projectRevisionFile(store: WorkbenchStore, projectId: string, revision: string, requested: string, list: boolean) {
  const { root } = await workspace(store, projectId);
  const path = relativePath(requested);
  const release = /^v\d+\.\d+\.\d+$/.test(revision);
  if (!release && !/^[a-f0-9]{40}$/.test(revision)) fail("Use a local stable release tag or full commit SHA.");
  const ref = release ? "refs/tags/" + revision : revision;
  const commit = (await git(root, ["rev-parse", "--verify", ref + "^{commit}"])).stdout.trim();
  const directory = list ? path : path.split("/").slice(0, -1).join("/");
  const tree = commit + ":./" + directory;
  const entries = (await git(root, ["ls-tree", "-z", tree])).stdout.split("\0").flatMap(line => {
    const match = /^(\d+) (\w+) ([a-f0-9]+)\t([\s\S]+)$/.exec(line);
    if (!match || denied(match[4]!) || !["040000", "100644", "100755"].includes(match[1]!)) return [];
    return [{ name: match[4]!, kind: match[2] === "tree" ? "directory" : "file", object: match[3]! }];
  });
  if (list) return { path, commit, entries: entries.slice(0, 500).map(({ name, kind }) => ({ name, kind })), truncated: entries.length > 500 };
  const file = entries.find(entry => entry.name === path.split("/").at(-1) && entry.kind === "file");
  if (!file) fail("Choose a tracked text file at this revision.");
  if (Number((await git(root, ["cat-file", "-s", file.object])).stdout) > MAX_TEXT) fail("File exceeds the project reader size limit.");
  const text = (await git(root, ["cat-file", "blob", file.object])).stdout;
  if (text.includes("\0")) fail("Choose a text file.");
  return { path, commit, text, truncated: false };
}
function statusName(xy: string) {
  if (xy === "??") return "untracked";
  if (xy.includes("U") || ["AA", "DD"].includes(xy)) return "conflicted";
  if (xy.includes("R")) return "renamed";
  if (xy.includes("C")) return "copied";
  if (xy.includes("D")) return "deleted";
  if (xy.includes("A")) return "added";
  return "modified";
}
async function baseRevision(root: string, requested?: string | null) {
  let ref = requested;
  if (!ref) {
    try {
      ref = (
        await git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])
      ).stdout.trim();
    } catch {
      ref = "main";
    }
  }
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,300}$/.test(ref) || ref.includes("..") || ref.endsWith("/"))
    fail("Choose an existing named base branch.");
  const refs = (await git(root, ["for-each-ref", "--format=%(refname:short)"])).stdout.split("\n");
  if (!refs.includes(ref)) fail("The selected base branch is unavailable.", 404);
  const sha = (await git(root, ["rev-parse", "--verify", `${ref}^{commit}`])).stdout.trim();
  const mergeBase = (await git(root, ["merge-base", sha, "HEAD"])).stdout.trim();
  return { ref, mergeBase };
}
function numstat(text: string) {
  const result = new Map<string, { additions: number | null; deletions: number | null }>(),
    parts = text.split("\0");
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i]);
    if (!match) continue;
    let path = match[3];
    if (!path) {
      i++;
      path = parts[++i];
    }
    result.set(path, {
      additions: match[1] === "-" ? null : Number(match[1]),
      deletions: match[2] === "-" ? null : Number(match[2]),
    });
  }
  return result;
}
export async function projectChanges(
  store: WorkbenchStore,
  projectId: string | null,
  path: string | null | undefined = null,
  options: WorkspaceOptions = {},
) {
  const location = await projectPath(store, projectId, "", options);
  const scope = options.scope ?? "working-tree";
  if (!["working-tree", "branch"].includes(scope)) fail("Choose branch or working-tree changes.");
  const requested = path == null ? null : relativePath(path);
  const base = scope === "branch" ? await baseRevision(location.root, options.baseRef) : null;
  const range = base ? [base.mergeBase, "HEAD"] : ["HEAD"];
  const [{ stdout: status }, { stdout: branch }, { stdout: counts }] = await Promise.all([
    git(
      location.root,
      base
        ? [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--name-status",
            "-z",
            "--find-renames",
            ...range,
          ]
        : ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    ),
    git(location.root, ["branch", "--show-current"]),
    requested == null
      ? git(location.root, ["diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z", ...range])
      : Promise.resolve({ stdout: "" }),
  ]);
  const parts = status.split("\0").filter(Boolean),
    files: ChangeFile[] = [],
    stats = numstat(counts);
  for (let i = 0; i < parts.length; i++) {
    let xy, file, previousPath;
    if (base) {
      xy = parts[i];
      file = parts[++i];
      if (/^[RC]/.test(xy)) {
        previousPath = file;
        file = parts[++i];
      }
    } else {
      xy = parts[i].slice(0, 2);
      file = parts[i].slice(3);
      if (/[RC]/.test(xy)) previousPath = parts[++i];
    }
    try {
      relativePath(file);
      if (previousPath) relativePath(previousPath);
    } catch {
      continue;
    }
    files.push({
      path: file,
      status: statusName(xy),
      ...(previousPath ? { previousPath } : {}),
      ...(stats.get(file) ?? { additions: null, deletions: null }),
    });
  }
  const result: {
    projectId: string | null;
    workspace: Awaited<ReturnType<typeof workspace>>;
    target: string;
    scope: string;
    branch: string;
    baseRef: string | null;
    headRef: string;
    files: ChangeFile[];
    truncated: boolean;
    generatedAt: string;
    diff?: string;
    binary?: boolean;
  } = {
    projectId,
    workspace: location.workspace,
    target: location.workspace.threadId ? `thread:${location.workspace.threadId}` : "checkout",
    scope,
    branch: branch.trim() || "(detached)",
    baseRef: base?.ref ?? null,
    headRef: "HEAD",
    files: files.slice(0, 1000),
    truncated: files.length > 1000,
    generatedAt: new Date().toISOString(),
  };
  if (requested != null) {
    const selected = files.find((file) => file.path === requested);
    if (!selected) fail("Choose a changed file from this workspace.");
    if (selected.status === "untracked")
      result.diff = "Untracked file. Open Files to inspect its contents.";
    else {
      let diff;
      try {
        ({ stdout: diff } = await git(location.root, [
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          "--unified=3",
          "--src-prefix=a/",
          "--dst-prefix=b/",
          ...range,
          "--",
          ...new Set(
            [selected.previousPath, requested].filter(
              (path): path is string => typeof path === "string",
            ),
          ),
        ]));
      } catch (error) {
        if (isRecord(error) && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          diff = typeof error.stdout === "string" ? error.stdout : "";
          result.truncated = true;
        } else throw error;
      }
      result.diff = diff.slice(0, MAX_TEXT);
      result.truncated ||= diff.length > MAX_TEXT;
      result.binary = /^Binary files |^GIT binary patch/m.test(diff);
    }
  }
  return result;
}
export async function projectTargets(store: WorkbenchStore, t3: T3, projectId: string | null) {
  const selected = await workspace(store, projectId);
  const { stdout: branch } = await git(selected.root, ["branch", "--show-current"]);
  let baseRef: string | null = null;
  try {
    baseRef = (await baseRevision(selected.root)).ref;
  } catch {}
  const targets: {
    id: string;
    kind: string;
    title: string;
    branch: string;
    baseRef: string | null;
    dirty: null;
    workspace: Awaited<ReturnType<typeof workspace>>;
    threadId?: string;
  }[] = [
    {
      id: "checkout",
      kind: "checkout",
      title: "Project checkout",
      branch: branch.trim() || "(detached)",
      baseRef,
      dirty: null,
      workspace: selected,
    },
  ];
  let cursor: number | null = 0;
  do {
    const page: T3ToolOutput<"t3_thread_list"> = await t3.call("t3_thread_list", {
      projectId,
      statuses: ["preparing", "queued", "starting", "running", "waiting"],
      includeSubagents: true,
      limit: 100,
      cursor,
    });
    const active = page.threads.filter((thread: { status: string }) =>
      ["preparing", "queued", "starting", "running", "waiting"].includes(thread.status),
    );
    // Each thread's worktree and branch resolve concurrently, a few git processes at a time; the
    // targets are then kept in thread order, once per worktree, exactly as before.
    const resolved = await mapLimit(active, 6, async (thread) => {
      try {
        const location = await workspace(store, projectId, { t3, threadId: thread.threadId });
        if (location.scope !== "thread-worktree") return null;
        const { stdout } = await git(location.root, ["branch", "--show-current"]);
        return { thread, location, branch: stdout.trim() || "(detached)" };
      } catch {
        /* Unreadable/stale targets are never presented as available. */
        return null;
      }
    });
    for (const entry of resolved) {
      if (!entry || targets.some((target) => target.workspace.root === entry.location.root))
        continue;
      targets.push({
        id: `thread:${entry.thread.threadId}`,
        kind: "thread",
        threadId: entry.thread.threadId,
        title: entry.thread.title,
        branch: entry.branch,
        baseRef,
        dirty: null,
        workspace: entry.location,
      });
    }
    cursor = page.nextCursor;
  } while (cursor != null && cursor < 300);
  return { targets, truncated: cursor != null };
}
/** Maps with at most `limit` calls in flight, keeping results in input order. */
async function mapLimit<T, R>(items: T[], limit: number, map: (item: T) => Promise<R>) {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        // This is one worker of mapLimit; serial iteration enforces its explicit concurrency bound.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        results[index] = await map(items[index]);
      }
    }),
  );
  return results;
}

export async function projectServers(store: WorkbenchStore, projectId: string | null) {
  const location = await projectPath(store, projectId, "");
  const connection = store.get("connection");
  if (!connection) fail("The project connection is unavailable.", 403);
  const environmentId = connection.environmentId;
  const scopeKey = createHash("sha256")
    .update(JSON.stringify([environmentId, projectId, location.root]))
    .digest("hex");
  const result: PreviewResult = {
    protocol: "tot-project-previews-v1",
    instanceId: store.get("pairing:instanceId"),
    environmentId,
    projectId,
    scopeKey,
    locality: "service-host",
    servers: [],
    incomplete: false,
  };
  if ((store.get("discovery")?.projects?.length ?? 0) > 128)
    return {
      ...result,
      incomplete: true,
      unavailable:
        "Project inventory exceeds the bounded local inspection limit. Enter a preview address manually.",
    };
  let stdout;
  try {
    ({ stdout } = await exec("ss", ["-H", "-ltnp"], { timeout: 3000, maxBuffer: MAX_TEXT }));
  } catch {
    return { ...result, unavailable: "Local listening-process inspection is unavailable." };
  }
  const roots = await Promise.all(
    (store.get("discovery")?.projects ?? [])
      .slice(0, 128)
      .filter((project) => project.id !== projectId && isAbsolute(project.workspaceRoot ?? ""))
      .map((project) =>
        project.workspaceRoot ? realpath(project.workspaceRoot).catch(() => null) : null,
      ),
  );
  const nested = roots.filter(
    (root): root is string =>
      root !== null && root !== location.root && inside(location.root, root),
  );
  const owned = async (pid: string) => {
    try {
      const cwd = await readlink(`/proc/${pid}/cwd`);
      return inside(location.root, cwd) && !nested.some((root) => inside(root, cwd));
    } catch {
      return false;
    }
  };
  const t3Endpoint = new URL(connection.endpoint ?? "http://127.0.0.1:3773");
  const candidates = new Map<string, { url: string; port: number; pid: string }>(),
    blocked = new Set([
      Number(process.env.TOT_PORT ?? 4317),
      Number(t3Endpoint.port || (t3Endpoint.protocol === "https:" ? 443 : 80)),
    ]);
  const lines = stdout.trim().split("\n");
  result.incomplete = lines.length > 1000 || (store.get("discovery")?.projects?.length ?? 0) > 128;
  let unsupported = false;
  const listeners = lines.slice(0, 1000).flatMap((line) => {
    const address = line.trim().split(/\s+/)[3],
      port = Number(address?.split(":").at(-1));
    return address && port && !blocked.has(port)
      ? [{ address, port, pids: Array.from(line.matchAll(/pid=(\d+)/g), (match) => match[1]) }]
      : [];
  });
  // Each listener's working directory is an independent /proc read, so check them together.
  const ownedPids = new Set(
    await Promise.all(
      [...new Set(listeners.flatMap((listener) => listener.pids))].map(async (pid) =>
        (await owned(pid)) ? pid : null,
      ),
    ),
  );
  for (const { address, port, pids } of listeners) {
    for (const pid of pids) {
      if (!ownedPids.has(pid)) continue;
      const bind = address.slice(0, address.lastIndexOf(":")).replace(/^\[|\]$/g, "");
      const host = ["*", "0.0.0.0"].includes(bind)
        ? "127.0.0.1"
        : ["::", "::1"].includes(bind)
          ? "[::1]"
          : /^127(?:\.\d{1,3}){3}$/.test(bind)
            ? bind
            : null;
      if (!host) {
        unsupported = true;
        result.incomplete = true;
        continue;
      }
      const url = `http://${host}:${port}/`;
      if (!candidates.has(url)) candidates.set(url, { url, port, pid });
    }
  }
  const pending = [...candidates.values()].slice(0, 16);
  result.incomplete ||= candidates.size > 16;
  // Four fixed workers bound both concurrent connections and total discovery time.
  await Promise.all(
    Array.from({ length: Math.min(4, pending.length) }, async () => {
      while (pending.length) {
        const candidate = pending.shift();
        if (!candidate) break;
        const verified = await previewHtml(candidate.url);
        if (verified === "html" && (await owned(candidate.pid)))
          result.servers.push({
            url: candidate.url,
            port: candidate.port,
            title: `Web preview :${candidate.port}`,
            source: "project-process-http",
            verified: "html",
            access: "service-host-loopback",
          });
        else {
          unsupported = true;
          if (verified === "unknown") result.incomplete = true;
        }
      }
    }),
  );
  const current = await projectPath(store, projectId, "");
  if (store.get("connection")?.environmentId !== environmentId || current.root !== location.root)
    fail("The project connection changed. Refresh previews.", 409);
  result.servers.sort((a, b) => a.port - b.port || a.url.localeCompare(b.url));
  result.observedAt = new Date().toISOString();
  result.expiresAt = Date.now() + 10000;
  if (unsupported)
    result.notice =
      "Some project listeners could not be verified as local HTTP pages. HTTPS, redirects, API-only listeners and non-loopback bindings may need a manual address.";
  if (result.incomplete)
    result.notice =
      "Some listeners could not be inspected completely. Choose a verified page or enter an address; automatic opening is disabled.";
  return result;
}

function previewHtml(url: string | URL) {
  return new Promise<"html" | "other" | "unknown">((resolve) => {
    let settled = false;
    const finish = (value: "html" | "other" | "unknown") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
      req.destroy();
    };
    const req = request(
      url,
      {
        method: "GET",
        agent: false,
        maxHeaderSize: 16384,
        headers: { accept: "text/html,application/xhtml+xml", "accept-encoding": "identity" },
      },
      (response) => {
        const html = /^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(
          response.headers["content-type"] ?? "",
        );
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          finish("unknown");
          return;
        }
        if (!html || status < 200 || status >= 300) {
          finish("other");
          return;
        }
        let bytes = 0;
        response.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > 65536) finish("html");
        });
        response.on("end", () => finish("html"));
        response.on("error", () => finish("unknown"));
      },
    );
    const timer = setTimeout(() => finish("unknown"), 800);
    req.on("error", () => finish("unknown"));
    req.end();
  });
}

/** Bounded filename discovery. File reads still pass through projectFile's containment and size gates. */
export async function projectChangelogs(
  store: WorkbenchStore,
  projectId: string | null,
  options: WorkspaceOptions & {
    includeFile?: boolean;
    preferredPath?: string | null;
    ifNoneMatch?: string | null;
  } = {},
) {
  const location = await projectPath(store, projectId, "", options);
  const conventional =
    /^(?:change[-_ ]?logs?|history|release[-_ ]?notes)(?:[._-][a-z0-9._-]+)?\.(?:md|markdown|mdown)$/i;
  const skip = new Set(["vendor", "out", "coverage", "target", "tmp", "temp"]);
  const queue = [{ path: "", depth: 0 }],
    files: string[] = [];
  let visited = 0,
    examined = 0,
    truncated = false;
  while (queue.length && visited < 80 && examined < 4000 && files.length < 40) {
    const dir = queue.shift()!;
    visited++;
    const actual = await realpath(resolve(location.root, dir.path));
    if (!inside(location.root, actual) || relative(location.root, actual).split(sep).some(denied))
      continue;
    const entries = await readdir(actual, { withFileTypes: true });
    for (const entry of entries) {
      if (++examined > 4000) {
        truncated = true;
        break;
      }
      if (denied(entry.name) || entry.name.startsWith(".") || skip.has(entry.name)) continue;
      const path = [dir.path, entry.name].filter(Boolean).join("/");
      if (entry.isFile() && conventional.test(entry.name)) files.push(path);
      else if (entry.isDirectory() && dir.depth < 3) queue.push({ path, depth: dir.depth + 1 });
      if (files.length >= 40) {
        truncated = true;
        break;
      }
    }
    if (dir.depth === 0 && files.length) break;
  }
  authorizedProject(store, projectId);
  files.sort(
    (a, b) =>
      Number(b === "CHANGELOG.md") - Number(a === "CHANGELOG.md") ||
      a.split("/").length - b.split("/").length ||
      a.localeCompare(b),
  );
  const base = {
    projectId,
    files,
    truncated: truncated || Boolean(queue.length && !files.some((path) => !path.includes("/"))),
    workspace: location.workspace,
  };
  if (!options.includeFile || !files.length) return base;
  const selectedPath =
    options.preferredPath && files.includes(options.preferredPath)
      ? options.preferredPath
      : files[0]!;
  try {
    const loaded = await projectFile(
      store,
      projectId,
      selectedPath,
      options,
      options.preferredPath === selectedPath ? options.ifNoneMatch : null,
    );
    if ("notModified" in loaded) {
      return {
        ...base,
        filePath: selectedPath,
        fileUnchanged: true as const,
        fileRevision: loaded.revision,
      };
    }
    return {
      ...base,
      filePath: selectedPath,
      file: loaded,
    };
  } catch {
    // Let the client fall back to its normal /api/workbench/file error reporting path.
    return base;
  }
}

/** Projects whose id also appears on another computer or an ambiguous local checkout. */
function remoteExcludedProjectIds(
  store: WorkbenchStore,
  connection: ReturnType<WorkbenchStore["get"]> & { owner?: string } | null,
  projectsById: ReadonlyMap<string, { workspaceRoot?: string }>,
) {
  const excluded = new Set<string>();
  const remotes = store.get("environment-registry")?.remotes ?? [];
  for (const entry of remotes) {
    const savedProjects = store.get(`discovery:${entry.slot}` as `discovery:env-${string}`)?.projects;
    if (!savedProjects?.length) continue;
    const localRemote =
      connection?.owner === "tot" &&
      !entry.enabled &&
      localWorkerConnection(store.get(`connection:${entry.slot}`));
    for (const saved of savedProjects) {
      const current = projectsById.get(saved.id);
      const importedLocal = localRemote && current?.workspaceRoot === saved.workspaceRoot;
      if (!importedLocal) excluded.add(saved.id);
    }
  }
  return excluded;
}

function summarizeWorkingTreeChanges(status: string, counts: string) {
  const parts = status.split("\0").filter(Boolean);
  const stats = numstat(counts);
  let totalFiles = 0;
  let additions = 0;
  let deletions = 0;
  for (let i = 0; i < parts.length; i++) {
    const xy = parts[i]!.slice(0, 2);
    const file = parts[i]!.slice(3);
    let previousPath: string | undefined;
    if (/[RC]/.test(xy)) previousPath = parts[++i];
    try {
      relativePath(file);
      if (previousPath) relativePath(previousPath);
    } catch {
      continue;
    }
    totalFiles++;
    if (totalFiles <= 1000) {
      const stat = stats.get(file);
      if (stat) {
        additions += stat.additions ?? 0;
        deletions += stat.deletions ?? 0;
      }
    }
  }
  return { additions, deletions, truncated: totalFiles > 1000 };
}

function numstatAllowedTotals(text: string) {
  const parts = text.split("\0");
  let entries = 0;
  let additions = 0;
  let deletions = 0;
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i]!);
    if (!match) continue;
    let file = match[3]!;
    let previousPath: string | undefined;
    if (!file) {
      previousPath = parts[++i];
      file = parts[++i] ?? "";
    }
    try {
      relativePath(file);
      if (previousPath) relativePath(previousPath);
    } catch {
      continue;
    }
    entries++;
    if (match[1] !== "-") additions += Number(match[1]);
    if (match[2] !== "-") deletions += Number(match[2]);
  }
  return { entries, additions, deletions };
}

async function inspectProjectWorkingTreeSummary(root: string): Promise<WorkingTreeSummary> {
  const cached = await readValidatedRepoSummary(root);
  if (cached) return cached;

  const snapshot = beginRepoSnapshot(root);
  let counts: string;
  try {
    ({ stdout: counts } = await git(root, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--numstat",
      "-z",
      "HEAD",
    ]));
  } catch (error) {
    if (
      /not a git repository/i.test(
        isRecord(error) && typeof error.stderr === "string"
          ? error.stderr
          : errorMessage(error),
      )
    ) {
      commitNonGitDirectory(root);
      return { kind: "non-git" };
    }
    throw error;
  }
  const totals = numstatAllowedTotals(counts);
  if (!(totals.additions || totals.deletions)) {
    const clean: Extract<WorkingTreeSummary, { kind: "git" }> = {
      kind: "git",
      additions: 0,
      deletions: 0,
      truncated: false,
    };
    await commitRepoSummary(root, snapshot, clean, null);
    return clean;
  }

  // If the entire non-denied working tree plus diff entries cannot exceed 1,000 files,
  // truncation is impossible and git status --untracked-files=all is unnecessary.
  const dirScan =
    totals.entries <= 1000
      ? scanWorkingTreeDirectories(root, denied, 1000 - totals.entries)
      : null;
  if (dirScan) {
    const summary: Extract<WorkingTreeSummary, { kind: "git" }> = {
      kind: "git",
      additions: totals.additions,
      deletions: totals.deletions,
      truncated: false,
    };
    await commitRepoSummary(root, snapshot, summary, dirScan.directories);
    return summary;
  }

  const { stdout: status } = await git(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]);
  return { kind: "git", ...summarizeWorkingTreeChanges(status, counts) };
}

/** Bounded, read-only inventory of authorized project checkouts with textual changes. */
export async function changedProjects(store: WorkbenchStore) {
  const connection = store.get("connection"),
    discovery = store.get("discovery");
  if (!connection || discovery?.environmentId !== connection.environmentId)
    fail("Refresh the T3 connection before browsing project changes.", 403);
  const localConnection = localWorkerConnection(connection);
  const eligible = discovery.projects.filter(
    (project) => !isScratchWorkspace(project.workspaceRoot),
  );
  const projects = eligible.slice(0, 100),
    items: {
      projectId: string;
      title: string;
      additions: number;
      deletions: number;
      truncated: boolean;
    }[] = [],
    unavailable: { projectId: string; title: string; error: string }[] = [],
    nonGit: { projectId: string; title: string }[] = [];
  const projectsById = new Map(discovery.projects.map((project) => [project.id, project]));
  const excludedIds = remoteExcludedProjectIds(store, connection, projectsById);
  const concurrency = Math.min(projects.length, Math.max(4, Math.min(16, availableParallelism())));
  let index = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (index < projects.length) {
        const project = projects[index++];
        try {
          if (excludedIds.has(project.id))
            fail(
              "This project is on another computer or has an ambiguous checkout. Its files, Git changes and changelog are not available in Tot.",
              403,
            );
          if (!localConnection)
            fail(
              "Project files and Git views require T3 on the Tot host. Remote T3 filesystem paths are unavailable here.",
              403,
            );
          if (!project.workspaceRoot || !isAbsolute(project.workspaceRoot))
            fail("This project has no authorized local root.", 403);
          let root: string;
          try {
            root = await realpath(project.workspaceRoot);
          } catch {
            fail("This project is not available on the Tot host.", 404);
          }
          const changes = await inspectProjectWorkingTreeSummary(root);
          if (changes.kind === "non-git") nonGit.push({ projectId: project.id, title: project.title });
          else if (changes.additions || changes.deletions)
            items.push({
              projectId: project.id,
              title: project.title,
              additions: changes.additions,
              deletions: changes.deletions,
              truncated: changes.truncated,
            });
        } catch (error) {
          if (
            /not a git repository/i.test(
              isRecord(error) && typeof error.stderr === "string"
                ? error.stderr
                : errorMessage(error),
            )
          )
            nonGit.push({ projectId: project.id, title: project.title });
          else
            unavailable.push({
              projectId: project.id,
              title: project.title,
              error:
                isRecord(error) && error.status
                  ? errorMessage(error)
                  : "Could not read this project’s changes. Check that its folder and Git repository are accessible.",
            });
        }
      }
    }),
  );
  if (store.get("connection")?.environmentId !== connection.environmentId)
    fail("The project environment changed.", 403);
  return {
    items: items.sort((a, b) => a.title.localeCompare(b.title)),
    unavailable,
    nonGit,
    truncated: eligible.length > 100,
    scope: "working-tree",
  };
}
