import { ownerRequestId } from "./request-owner.ts";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, sep } from "node:path";
import { acceptedRun } from "./accepted-runs.ts";
import { workById } from "./coordinator-source.ts";
import { localWorkerConnection } from "./provider/host-source.ts";
import { pullRequestIdentity } from "./pull-requests.ts";
import { isExplicitLink } from "./task-pull-requests.ts";
import { taskRows } from "./task-lifecycle.ts";
import { taskSubject } from "./worker-facts.ts";
import type { Store } from "./store.ts";
import type { T3 } from "./t3.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";

const MiB = 1024 * 1024;
// T3's supported attachment bounds: images up to 10 MiB, other files up to 50 MiB, and at most
// four files in one message here.
export const KINDS: Record<string, { mimeType: string; type: "image" | "file"; max: number }> = {
  ".png": { mimeType: "image/png", type: "image", max: 10 * MiB },
  ".jpg": { mimeType: "image/jpeg", type: "image", max: 10 * MiB },
  ".jpeg": { mimeType: "image/jpeg", type: "image", max: 10 * MiB },
  ".webp": { mimeType: "image/webp", type: "image", max: 10 * MiB },
  ".gif": { mimeType: "image/gif", type: "image", max: 10 * MiB },
  ".mp4": { mimeType: "video/mp4", type: "file", max: 50 * MiB },
  ".webm": { mimeType: "video/webm", type: "file", max: 50 * MiB },
  ".mov": { mimeType: "video/quicktime", type: "file", max: 50 * MiB },
  ".pdf": { mimeType: "application/pdf", type: "file", max: 50 * MiB },
  ".txt": { mimeType: "text/plain", type: "file", max: 10 * MiB },
  ".md": { mimeType: "text/markdown", type: "file", max: 10 * MiB },
  ".log": { mimeType: "text/plain", type: "file", max: 10 * MiB },
  ".json": { mimeType: "application/json", type: "file", max: 10 * MiB },
  ".csv": { mimeType: "text/csv", type: "file", max: 10 * MiB },
  ".diff": { mimeType: "text/plain", type: "file", max: 10 * MiB },
  ".patch": { mimeType: "text/plain", type: "file", max: 10 * MiB },
};
export const MAX_FILES = 4;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export interface ProofFile {
  /** A private Tot-owned copy of exactly the bytes that were validated. */
  path: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  type: "image" | "file";
  sha256: string;
  sourcePath: string;
}
export interface ProofPost {
  post(input: { messageId: string; text: string; files: ProofFile[] }): Promise<void>;
}
export interface ProofRecord {
  taskId: string;
  result: { environmentId: string; threadId: string; runId: string; itemId: string | null };
  pullRequest: string | null;
  files: Omit<ProofFile, "path">[];
  phase: "pending" | "posted";
  recordedAt: string;
  postedAt?: string;
  error?: string;
}

function imageBytesMatch(mimeType: string, bytes: Buffer) {
  if (mimeType === "image/png")
    return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mimeType === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mimeType === "image/webp")
    return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  return /^GIF8[79]a/.test(bytes.toString("ascii", 0, 6));
}
const safeName = (value: string) =>
  Array.from(value, (c) => (c.charCodeAt(0) < 32 || c === "/" || c === "\\" ? "_" : c))
    .join("")
    .slice(0, 120);

/** Validates one absolute file inside the allowed roots and keeps a private copy of its exact bytes. */
export function stageFile(
  path: string,
  roots: string[],
  directory: string,
  outside = "That file is outside the worker's checkout.",
  kinds: Record<string, { mimeType: string; type: "image" | "file"; max: number }> = KINDS,
): ProofFile {
  const kind = kinds[extname(path).toLowerCase()];
  if (!isAbsolute(path) || !kind)
    throw new Error(
      kinds === KINDS
        ? "Proof must be an absolute path to an image, video, PDF, text or log file."
        : "That file type can't be shared in chat.",
    );
  const real = realpathSync(path);
  if (!roots.some((root) => real.startsWith(root + sep))) throw new Error(outside);
  const info = statSync(real);
  if (!info.isFile() || !info.size || info.size > kind.max)
    throw new Error(`Proof files must be non-empty and within ${kind.max / MiB} MiB.`);
  const bytes = readFileSync(real);
  if (kind.type === "image" && !imageBytesMatch(kind.mimeType, bytes))
    throw new Error("The image bytes do not match their format.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const copy = join(directory, `${sha256}${extname(real).toLowerCase()}`);
  try {
    writeFileSync(copy, bytes, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!readFileSync(copy).equals(bytes)) writeFileSync(copy, bytes, { mode: 0o600 });
  }
  return {
    path: copy,
    name: safeName(basename(real)),
    mimeType: kind.mimeType,
    sizeBytes: bytes.length,
    type: kind.type,
    sha256,
    sourcePath: real,
  };
}

/**
 * Puts proof from an accepted worker's checkout in Tot Chat as normal native attachments, tied to
 * the exact task and result, and to a pull request only when that task was explicitly linked to
 * it. It reads only files inside the exact worker thread's own worktree or its authorized project
 * root, within T3's size bounds, and records where every byte came from. It grants nothing.
 */
export type ProofInput = Omit<TotToolArguments["tot_attach_proof"], "result"> & {
  /** A worker naming its own run has no item id to give; the run itself is then the result. */
  result: { threadId: string; runId: string; itemId?: string };
};
export async function attachProof(
  store: Store,
  t3: T3,
  input: ProofInput,
  post: ProofPost,
  directory: string,
) {
  const canonical = ownerRequestId(store, input.taskId);
  if (!workById(store, canonical)) throw new Error("Choose an existing canonical task.");
  const paths = input.paths ?? [];
  if (!paths.length || paths.length > MAX_FILES || paths.some((path) => typeof path !== "string"))
    throw new Error(`Give between 1 and ${MAX_FILES} absolute file paths.`);
  const caption =
    typeof input.caption === "string" ? input.caption.replace(/\s+/g, " ").trim() : "";
  if (caption.length > 300) throw new Error("Keep the caption to 300 characters.");
  const connection = t3.connection();
  const { threadId, runId, itemId } = input.result ?? ({} as Partial<typeof input.result>);
  if (!connection || !localWorkerConnection(connection) || !threadId || !runId)
    throw new Error("Proof needs the exact accepted result on this machine's connected T3.");
  const ids = [canonical, ...taskRows(store, canonical).map((row) => row.id)];
  const accepted = acceptedRun(store, ids, {
    environmentId: connection.environmentId,
    threadId,
    runId,
  });
  if (!accepted?.projectId)
    throw new Error("That result is not an accepted worker run of this task.");
  const project = store.get("discovery")?.projects.find((item) => item.id === accepted.projectId);
  if (!project) throw new Error("That worker's project is no longer authorized.");
  // The result must exist exactly as named, and names the checkout the proof may come from.
  const read = await t3.call("t3_thread_read", {
    threadId,
    ...(itemId ? { itemId } : {}),
    limit: 1,
    runLimit: 50,
    maxCharsPerItem: 1,
  });
  const item = itemId ? read.items?.find((entry) => entry.itemId === itemId) : null;
  if (
    read.thread?.threadId !== threadId ||
    read.thread.projectId !== accepted.projectId ||
    (itemId
      ? !item || item.runId !== runId || item.sourceThreadId !== threadId
      : !read.recentRuns?.some((run) => run.runId === runId))
  )
    throw new Error("The named result does not belong to that worker run.");
  let pullRequest: string | null = null;
  if (input.prUrl) {
    const url = new URL(input.prUrl);
    const match = url.pathname.match(/^\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/);
    if (!match) throw new Error("Give the pull request URL.");
    pullRequest = pullRequestIdentity({
      url: url.href,
      host: url.host,
      repository: match[1],
      number: Number(match[2]),
    });
    if (!isExplicitLink(store, pullRequest, canonical))
      throw new Error("Link that pull request to the request that owns this work with tot_result link-pr first.");
  }
  const roots = [project.workspaceRoot, read.thread.worktreePath]
    .filter((root): root is string => typeof root === "string" && isAbsolute(root))
    .flatMap((root) => {
      try {
        return [realpathSync(root)];
      } catch {
        return [];
      }
    });
  if (!roots.length) throw new Error("The worker's checkout is not a local directory.");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const files = paths.map((path) => stageFile(path, roots, directory));
  const messageId = `tot-proof:${hash([canonical, connection.environmentId, threadId, runId, itemId ?? null, files.map((f) => f.sha256)]).slice(0, 40)}`;
  const key = `proof-attachment:${messageId}` as const;
  const saved = store.get<ProofRecord>(key);
  if (saved?.phase === "posted") return { posted: messageId, files: saved.files.length };
  const record: ProofRecord = {
    taskId: canonical,
    result: { environmentId: connection.environmentId, threadId, runId, itemId: itemId ?? null },
    pullRequest,
    files: files.map(({ path: _path, ...rest }) => rest),
    phase: "pending",
    recordedAt: saved?.recordedAt ?? new Date().toISOString(),
  };
  store.set(key, record);
  const { project: projectTitle, title } = taskSubject(store, canonical, accepted.projectId);
  const text = [
    `**Proof** · ${[projectTitle, title].filter(Boolean).join(": ")}`,
    ...(caption ? ["", caption] : []),
    "",
    ...files.map((file) => `- ${file.name} (${Math.max(1, Math.round(file.sizeBytes / 1024))} KB)`),
    ...(pullRequest && input.prUrl ? ["", `Pull request: ${input.prUrl}`] : []),
  ].join("\n");
  try {
    await post.post({ messageId, text, files });
  } catch (error) {
    store.set(key, { ...record, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
  store.set(key, { ...record, phase: "posted", postedAt: new Date().toISOString() });
  return { posted: messageId, files: files.length };
}
