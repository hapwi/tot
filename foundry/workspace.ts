import {
  approvedPreview,
  previewStatus,
  updatePreview,
  queuePreview,
  previewQueue,
} from "./preview.ts";
import { managedCloseout, retireWorkspace } from "./retirement.ts";
import { checkedGroup, groupRecord, listGroups, planGroups } from "./groups.ts";
import { shipmentScopeMismatch, type PublicationAuthorization, type TrustedHostPublicationRequest } from "./publication.ts";
import { assertSeparateManagedWorkspace } from "../backend/packages/shared/src/totManagedWorkspace.ts";
import {
  chunkSize,
  projectPath,
  saveBytes,
  putChunk,
  fileObject,
  readVersion,
  readCompactVersion,
  readTextVersion,
  importCommit,
  importPaths,
  importTrackedFiles,
  snapshotRecord,
  saveSnapshot,
  materialize,
  exportPatch,
} from "./snapshots.ts";
import { contributorSlot } from "../backend/packages/shared/src/totProjectGuidance.ts";
// Managed teams integrate immutable snapshots. Existing linked worktrees retain their apply journal.
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Store } from "../src/store.ts";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const maxBytes = 256 * 1024;
const git = (cwd: string, args: string[]) =>
  execFileSync("git", ["--no-optional-locks", "-C", cwd, ...args], {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
export type WorkspaceActor = {
  environmentId: string;
  originId: string;
  managedRoot?: string;
  ownerTitle?: string | null;
  projectId: string;
  checkout: string;
  root: string;
  threadId: string;
  runId: string;
  parentId: string | null;
  /** Host-verified project bot review scope, never set from tool arguments. */
  reviewBot?: string;
};
type Version = { blob: string | null; threadId: string; runId: string; at: string };
type DraftBase = { base: string | null; mode: number; versions: Version[] };
type FileDraft = DraftBase & {
  path: string;
  upload?: { base: string | null; parts: string[]; size: number };
  previous?: DraftBase[];
};
type SourceSeed = { paths: string[]; commit?: string; tracked?: true; workingTree?: true };
type Completion = { outcome: "reviewed" | "withdrawn"; evidence: string; runId: string; at: string };
export type Assignment = {
  id: string;
  title: string;
  stream?: string;
  dependsOn?: string[];
  brief?: string; // Older assignments used their title as the entire brief.
  files: FileDraft[];
  status: "assigned" | "editing" | "ready" | "applying" | "integrated" | "withdrawn";
  threadId?: string;
  evidence?: string;
  decision?: string;
  handedOff?: { runId: string; at: string };
  integrated?: { snapshot?: string; threadId: string; runId: string; at: string };
  dispatchSession?: string;
  self?: true;
  imported?: { workspace: string; assignment: string; revision: number };
  /** A withdrawn assignment in this workspace whose saved proposals this one continues. */
  sourceId?: string;
  target?: string;
  taskId?: string;
  progress?: { text: string; runId: string; at: string };
};
export type Board = {
  originId: string;
  projectId: string;
  environmentId: string;
  projectBot: string;
  initialSnapshot?: string;
  source?: SourceSeed;
  forkedFrom?: { workspace: string; snapshot: string };
  exportBase?: string;
  directoryIdentity: string;
  owner: string;
  checkout: string;
  branch: string;
  head: string;
  index: string;
  revision: number;
  assignments: Assignment[];
  gitHistory?: { head: string; index: string; evidence: string; runId: string; at: string }[];
  completed?: Completion;
  withdrawalHistory?: Completion[];
  reviewHistory?: (Completion & { snapshot: string })[];
};
export const boardKey = (environmentId: string, checkout: string) =>
  `shared-project-work:${hash(JSON.stringify([environmentId, checkout]))}`;
export const contributorKey = (owner: string, checkout: string, id: string) =>
  "tot-team-" + hash(JSON.stringify([owner, checkout, id])).slice(0, 32);
const timestamp = () => new Date().toISOString();
function label(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error("Provide a bounded, nonempty description.");
  return value.trim();
}
function filePath(root: string, path: string) {
  if (
    typeof path !== "string" ||
    path.length > 240 ||
    !path
      .split("/")
      .every(
        (part) =>
          /^[a-zA-Z0-9_.@$()\[\] -]+$/.test(part) &&
          ![".", "..", ".git"].includes(part.toLowerCase()) &&
          !part.endsWith(".") &&
          !part.endsWith(" "),
      )
  )
    throw new Error("Use an exact relative file path without Git metadata or traversal.");
  const target = join(root, path);
  if (realpathSync(dirname(target)) !== dirname(target))
    throw new Error("Choose an existing directory without symlinks.");
  return target;
}
function snapshot(root: string, path: string) {
  const target = filePath(root, path);
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return { blob: null, text: null, mode: 0o644 };
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes)
    throw new Error("Shared edits support regular UTF-8 files up to 256 KiB.");
  const bytes = readFileSync(target),
    text = bytes.toString("utf8");
  if (text.includes("\0") || !Buffer.from(text).equals(bytes))
    throw new Error("Choose a UTF-8 text file.");
  return { blob: hash(bytes), text, mode: stat.mode & 0o777 };
}
const lastBlob = (file: FileDraft) =>
  file.versions.length ? file.versions[file.versions.length - 1]!.blob : file.base;
function gitState(root: string) {
  const branch = git(root, ["symbolic-ref", "--short", "HEAD"]).trim();
  const defaults = git(root, ["for-each-ref", "--format=%(symref)", "refs/remotes"])
    .split("\n")
    .filter(Boolean);
  if (
    ["main", "master"].includes(branch) ||
    defaults.some(
      (ref) => ref.startsWith("refs/remotes/") && ref.split("/").slice(3).join("/") === branch,
    )
  )
    throw new Error("Choose a feature branch for shared work. The default branch is protected.");
  return {
    head: git(root, ["rev-parse", "--verify", "HEAD"]).trim(),
    branch,
    index: hash(git(root, ["ls-files", "--stage", "-z"])),
  };
}
function assertGitIdle(board: Board) {
  const admin = git(board.checkout, ["rev-parse", "--absolute-git-dir"]).trim();
  if (
    [
      "index.lock",
      "HEAD.lock",
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-merge",
      "rebase-apply",
      "sequencer",
    ].some((name) => existsSync(resolve(admin, name)))
  )
    throw new Error("A Git operation is in progress. Finish it before integrating this handoff.");
}
function assertGit(board: Board) {
  assertGitIdle(board);
  const observed = gitState(board.checkout);
  if (
    observed.branch !== board.branch ||
    observed.head !== board.head ||
    observed.index !== board.index
  )
    throw new Error(
      "The checkout branch, HEAD or staged files changed. Reconcile the local Git state before integration.",
    );
}
function visible(board: Board) {
  return {
    ...board,
    directoryIdentity: undefined,
    index: undefined,
    assignments: board.assignments.map(({ dispatchSession, brief: _brief, ...task }) => ({
      ...task,
      dispatch: task.threadId ? "accepted" : dispatchSession ? "unconfirmed" : "not-started",
      files: task.files.map((file) => ({
        path: file.path,
        base: file.base,
        version: lastBlob(file),
        edits: file.versions.length,
      })),
    })),
  };
}
export function storedBoard(store: Store, environment: string, checkout: string) {
  const board = store.get<Board>(boardKey(environment, checkout));
  if (!board) throw new Error("Workspace is unavailable.");
  return board;
}
export function teamSummary(store: Store, environment: string, checkout?: string | null) {
  const board = checkout && store.get<Board>(boardKey(environment, checkout));
  return board ? visible(board) : null;
}

export function projectTeams(store: Store, environment: string, projectId: string, bot: string) {
  return store
    .statement(`SELECT value FROM settings WHERE key GLOB 'shared-project-work:*'
    AND json_extract(value,'$.environmentId') = ? AND json_extract(value,'$.projectId') = ?
    AND json_extract(value,'$.projectBot') = ?
    ORDER BY json_extract(value,'$.completed') IS NOT NULL, rowid DESC`)
    .all(environment, projectId, bot)
    .map((row) => visible(JSON.parse(String(row.value)) as Board));
}

/** A sealed or shipping review is not editable. An unpublished local review can receive a correction. */
export function canContinueReview(store: Store, board: Pick<Board, "environmentId" | "projectId" |
    "checkout" | "originId" | "head" | "initialSnapshot" | "completed">) {
  if (!board.initialSnapshot || board.completed?.outcome !== "reviewed") return false;
  const preview = previewStatus(store, board);
  return !preview?.pending && !preview?.approved &&
    !listGroups(store, board).some((group) => group.preparations || group.pullRequests.length);
}

type WorkspaceMessage = { from: string; assignment?: string; to?: string; text: string; at: string };
export const discussionPrefix = (environment: string, checkout: string) =>
  `shared-project-message:${hash(JSON.stringify([environment, checkout]))}:`;

type DiscussionMessage = WorkspaceMessage & { cursor: number };
type EarlierDiscussion = { messages: DiscussionMessage[]; before: number | null };
type LaterDiscussion = { messages: DiscussionMessage[]; nextAfter: number; hasMore: boolean };

export function workspaceDiscussion(
  store: Store, environment: string, checkout: string, before?: unknown,
): EarlierDiscussion;
export function workspaceDiscussion(
  store: Store, environment: string, checkout: string, before: unknown, after: number,
): LaterDiscussion;
export function workspaceDiscussion(
  store: Store, environment: string, checkout: string, before?: unknown, after?: unknown,
): EarlierDiscussion | LaterDiscussion;
export function workspaceDiscussion(
  store: Store, environment: string, checkout: string, before?: unknown, after?: unknown,
): EarlierDiscussion | LaterDiscussion {
  if (before !== undefined && (typeof before !== "number" || !Number.isSafeInteger(before) || before < 1))
    throw new Error("Use the before cursor from the previous page of messages.");
  if (after !== undefined && (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0))
    throw new Error("Use zero or the nextAfter cursor from the previous page of messages.");
  if (before !== undefined && after !== undefined)
    throw new Error("Choose either before or after for discussion pagination.");
  const sql = after === undefined
    ? "SELECT rowid AS cursor, value FROM settings WHERE key GLOB ? AND rowid < ? ORDER BY rowid DESC LIMIT 13"
    : "SELECT rowid AS cursor, value FROM settings WHERE key GLOB ? AND rowid > ? ORDER BY rowid ASC LIMIT 13";
  const rows = store.statement(sql).all(
    discussionPrefix(environment, checkout) + "*",
    after ?? before ?? Number.MAX_SAFE_INTEGER,
  );
  const messages = rows.slice(0, 12).map((row) => ({
    ...(JSON.parse(String(row.value)) as WorkspaceMessage),
    cursor: Number(row.cursor),
  }));
  const hasMore = rows.length > 12;
  if (after !== undefined) return { messages, nextAfter: messages.at(-1)?.cursor ?? after, hasMore };
  return { messages: messages.reverse(), before: hasMore ? messages[0].cursor : null };
}

/** Use recorded work to name boards opened before the owner supplied a title. */
export function projectTeamTitle(board: {
  branch: string;
  checkout: string;
  owner: string;
  assignments: readonly { title: string; status: string }[];
}) {
  const title = board.branch.trim();
  if (title && title !== "Project workspace") return title;
  const task = board.assignments.find((item) =>
    item.title.trim() && !["integrated", "withdrawn"].includes(item.status),
  ) ?? board.assignments.find((item) => item.title.trim());
  if (task) return task.title.trim();
  const request = /%3Adelegate-task%3A([a-z][a-z0-9_-]{2,100})$/i.exec(board.owner)?.[1];
  if (request && !/^[a-f0-9-]{24,}$/i.test(request)) return request.replace(/[-_]+/g, " ");
  return `Workspace ${board.checkout.split("/").at(-1)?.slice(0, 8)}`;
}

/** Compact activity for the project picker, including pending reviews after a worker settles. */
export function projectTeamActivity(store: Store, projectId: string, ownerThreads: string[]) {
  const env = store.get("chat-t3-runtime")?.environmentId;
  if (!env) return [];
  return ownerThreads.flatMap((bot) =>
    projectTeams(store, env, projectId, bot)
      .filter((board) => !board.completed)
      .map((board) => ({
        owner: board.owner,
        title: projectTeamTitle(board),
        revision: board.revision,
        assignments: board.assignments.filter((task) =>
          ["assigned", "editing", "ready", "applying"].includes(task.status),
        ).map((task) => ({
          id: task.id,
          title: task.title,
          status: task.status,
          provider: task.target
            ? (JSON.parse(task.target)?.providerInstanceId as string | undefined)
            : undefined,
          threadId: task.threadId,
          files: task.files.map((file) => ({ path: file.path, edits: file.edits })),
          detail: task.evidence ?? task.progress?.text ?? task.decision,
        })),
      })),
  );
}

export function isManagedTeamRoot(managedRoot: string | undefined, root: string) {
  return !!managedRoot && dirname(root) === managedRoot && /^[0-9a-f]{64}$/.test(root.split("/").at(-1)!);
}

export class PublicationPreviewRequired extends Error {
  constructor() {
    super("Approve this exact selection in Foundry preview before preparing publication.");
  }
}

export function sharedProjectWork(
  store: Store,
  actor: WorkspaceActor,
  args: Record<string, unknown>,
  remoteCommit: string | null = null,
  trustedRequest: TrustedHostPublicationRequest | null = null,
) {
  const action = args.action;
  if (actor.reviewBot && (!args.group || typeof args.group !== "string" ||
      args.workspace !== undefined ||
      !["reconcile-publication", "materialize", "update-preview", "recover-preview", "prepare-publication"].includes(String(action))))
    throw new Error("Project bots can only recover, check or prepare an exact Foundry review.");
  if (action === "close" && args.retire === true)
    return retireWorkspace(store, actor, args, boardKey(actor.environmentId, actor.checkout),
      label(args.evidence, 2000));
  const root = realpathSync(actor.checkout),
    key = boardKey(actor.environmentId, root);
  const compact = args.format === "compact";
  const managed = isManagedTeamRoot(actor.managedRoot, root);
  if (managed) assertSeparateManagedWorkspace(actor.root, root);
  const sibling = (board: Board, allowReviewedFork = false) => {
    if (typeof args.workspace !== "string") throw new Error("Select a workspace from workspaces.");
    const other = store.get<Board>(boardKey(actor.environmentId, args.workspace));
    if (
      !other ||
      !other.initialSnapshot ||
      (other.originId !== board.originId &&
        !(
          allowReviewedFork &&
          other.completed?.outcome === "reviewed" &&
          args.snapshot === other.head
        )) ||
      other.projectBot !== board.projectBot ||
      other.projectId !== board.projectId
    )
      throw new Error("The workspace is outside this team request.");
    return other;
  };
  const currentFile = (board: Board, path: string) => {
    if (!board.initialSnapshot) return snapshot(root, path);
    projectPath(path);
    const file = snapshotRecord(store, board.head).files.find((f) => f.path === path);
    return { blob: file?.blob ?? null, mode: file?.mode ?? 0o644, text: null };
  };
  const load = () => {
    const board = store.get<Board>(key);
    if (!board || board.projectId !== actor.projectId || board.originId !== actor.originId ||
        (actor.reviewBot && (!managed || actor.reviewBot !== board.projectBot)))
      throw new Error("Open a team in this isolated checkout first.");
    const stat = lstatSync(root, { bigint: true });
    if (board.directoryIdentity !== `${stat.dev}:${stat.ino}`)
      throw new Error(
        "The shared checkout was replaced. Retain its recorded work for reconciliation.",
      );
    return board;
  };
  const save = (board: Board) => {
    board.revision++;
    store.set(key, board);
    store.set("act-as-revision", randomUUID());
  };
  const lead = (board: Board) => {
    if (board.owner !== actor.threadId && !actor.reviewBot)
      throw new Error("Only the integration owner can make this decision.");
  };
  const revision = (board: Board) => {
    if (args.revision !== board.revision)
      throw new Error("The team changed. Read status and review the current revision.");
  };
  const taskOf = (board: Board) => {
    const task = board.assignments.find((item) => item.id === args.id);
    if (!task) throw new Error("Choose a recorded assignment.");
    return task;
  };
  if (action === "open") {
    const projectBot = actor.parentId;
    if (
      contributorSlot(actor.threadId) ||
      !projectBot ||
      !projectBot.startsWith("tot-project-bot:")
    )
      throw new Error("Only a project bot's isolated integration worker can open a team.");
    if (!managed) {
      if (args.sourceCommit !== undefined)
        throw new Error("A pinned source requires a Tot-managed workspace.");
      const projectRoot = realpathSync(actor.root);
      const entries = git(projectRoot, ["worktree", "list", "--porcelain", "-z"]).split("\0\0");
      if (
        root === projectRoot ||
        !entries.slice(1).some((entry) => entry.split("\0")[0] === "worktree " + root)
      )
        throw new Error("Choose a linked project checkout separate from the normal checkout.");
    }
    if (args.source !== undefined && (!["working-tree", "remote-default"].includes(String(args.source)) || !managed ||
        args.sourceCommit !== undefined || args.workspace !== undefined || args.snapshot !== undefined))
      throw new Error("Choose a managed working tree, a pinned commit or a sibling snapshot.");
    const fork = managed && args.workspace !== undefined;
    const explicitSeed = managed && (args.paths !== undefined || args.sourceCommit !== undefined || args.source !== undefined);
    if (fork && explicitSeed) throw new Error("Choose a sibling snapshot or a source selection.");
    if (managed && !fork && args.snapshot !== undefined)
      throw new Error("A snapshot selection requires a sibling workspace.");
    if (managed && args.paths !== undefined && !Array.isArray(args.paths))
      throw new Error("Select exact files to seed this workspace.");
    if (args.source === "remote-default" && !remoteCommit && (!store.get<Board>(key) || args.paths !== undefined))
      throw new Error("Open the remote default branch without a path selection.");
    const commit = args.sourceCommit ?? remoteCommit ?? undefined;
    if (
      commit !== undefined &&
      (typeof commit !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commit))
    )
      throw new Error("Provide the full Git commit ID for the pinned source.");
    const seed: SourceSeed = {
      paths:
        managed && Array.isArray(args.paths) ? [...new Set(args.paths.map(projectPath))].sort() : [],
      ...(commit === undefined ? {} : { commit: commit.toLowerCase() }),
      ...(!commit && !fork && managed && args.paths === undefined ? { workingTree: true as const } : {}),
      ...(managed && !fork && (!explicitSeed || (args.source !== undefined && args.paths === undefined)) ? { tracked: true as const } : {}),
    };
    const seedSnapshot = (parent: string | null) => {
      const sourceRoot = realpathSync(actor.root);
      const files = seed.commit
        ? importCommit(store, sourceRoot, seed.commit, seed.paths, seed.tracked)
        : seed.tracked ? importTrackedFiles(store, sourceRoot, seed.workingTree) : importPaths(store, sourceRoot, seed.paths);
      if (parent && seed.workingTree && !files.length && !snapshotRecord(store, parent).files.length)
        return parent;
      return saveSnapshot(store, {
        parent,
        reason:
          (parent ? "Reseed workspace" : "Initial import") +
          (seed.commit ? " from " + seed.commit : ""),
        actor: actor.threadId,
        runId: actor.runId,
        files,
      }, actor);
    };
    return store.transaction(() => {
      if (store.get<Board>(key)) {
        const old = load();
        lead(old);
        if ((!explicitSeed && !fork) || (args.source === "remote-default" && old.source?.commit && !remoteCommit)) return visible(old);
        if (args.source === "remote-default" && !remoteCommit) throw new Error("Open a new workspace for a different source.");
        if (fork) {
          if (
            old.forkedFrom &&
            old.forkedFrom.workspace === args.workspace &&
            (args.snapshot === undefined || args.snapshot === old.forkedFrom.snapshot)
          )
            return visible(old);
          throw new Error("Open a fresh managed workspace to fork a different snapshot.");
        }
        if (seed.workingTree && old.source?.tracked && !old.source.commit && args.revision === undefined)
          return visible(old);
        if (
          JSON.stringify(seed) === JSON.stringify(old.source) &&
          !(args.revision !== undefined && (old.completed?.outcome === "withdrawn" ||
            (seed.workingTree && old.initialSnapshot && !snapshotRecord(store, old.initialSnapshot).files.length)))
        )
          return visible(old);
        if (
          !old.initialSnapshot ||
          old.head !== old.initialSnapshot ||
          old.forkedFrom ||
          old.assignments.length ||
          previewStatus(store, old) ||
          (old.completed && old.completed.outcome !== "withdrawn")
        )
          throw new Error(
            "Keep the existing source and recorded work. Open a fresh managed workspace for a different source.",
          );
        if (!seed.commit && !seed.tracked && !seed.paths.length)
          throw new Error("Provide source paths or a pinned commit to reseed this workspace.");
        revision(old);
        const next = seedSnapshot(old.head);
        if (next === old.head && !old.completed && JSON.stringify(seed) === JSON.stringify(old.source)) return visible(old);
        if (!old.completed) {
          const previous = snapshotRecord(store, old.head).files;
          const expanded = new Map(snapshotRecord(store, next).files.map((file) => [file.path, file]));
          if (previous.length && (old.source?.commit !== seed.commit || previous.some((file) => {
            const after = expanded.get(file.path);
            return after?.blob !== file.blob || after.mode !== file.mode;
          }))) throw new Error("Keep the existing source and recorded work. An expanded import must retain every existing file and its mode.");
        }
        old.initialSnapshot = old.head = next;
        old.source = seed;
        if (old.completed) {
          (old.withdrawalHistory ??= []).push(old.completed);
          delete old.completed;
        }
        save(old);
        return visible(old);
      }
      const stat = lstatSync(root, { bigint: true });
      const board: Board = {
        directoryIdentity: `${stat.dev}:${stat.ino}`,
        projectId: actor.projectId,
        originId: actor.originId,
        environmentId: actor.environmentId,
        projectBot,
        owner: actor.threadId,
        checkout: root,
        ...(managed
          ? {
              head: "",
              branch: args.title === undefined
                ? actor.ownerTitle?.trim().slice(0, 160) || "Project workspace"
                : label(args.title, 160),
              index: "",
            }
          : gitState(root)),
        revision: 0,
        assignments: [],
      };
      if (fork) {
        const source = sibling(board, true);
        if (args.snapshot !== undefined && args.snapshot !== source.head)
          throw new Error("The source snapshot changed. Review its current head.");
        board.initialSnapshot = board.head = source.head;
        board.exportBase = source.exportBase ?? source.initialSnapshot;
        board.forkedFrom = { workspace: source.checkout, snapshot: source.head };
      } else if (managed) {
        board.initialSnapshot = board.head = seedSnapshot(null);
        board.source = seed;
      }
      save(board);
      return visible(board);
    });
  }
  const member = (board: Board) => {
    if (actor.threadId === board.owner) return;
    if (
      actor.parentId !== board.owner ||
      !board.assignments.some(
        (task) =>
          contributorKey(board.owner, board.checkout, task.id) ===
            contributorSlot(actor.threadId) &&
          (!task.threadId || task.threadId === actor.threadId),
      )
    )
      throw new Error("This thread is outside the team.");
  };
  const publicationSource = (local: Board) => {
    if (args.workspace === undefined) return local;
    if (local.forkedFrom?.workspace !== args.workspace || local.head !== local.forkedFrom.snapshot)
      throw new Error(
        "Use a fresh fork of the exact reviewed workspace to recover its publication groups.",
      );
    const source = store.get<Board>(boardKey(actor.environmentId, local.forkedFrom.workspace));
    if (
      !source ||
      source.projectId !== local.projectId ||
      source.projectBot !== local.projectBot ||
      source.head !== local.head ||
      source.completed?.outcome !== "reviewed"
    )
      throw new Error("The reviewed publication source changed.");
    return source;
  };
  if (action === "preview-status" || action === "update-preview" || action === "recover-preview") {
    const board = load();
    if (action === "preview-status") {
      member(board);
      return {
        preview: previewStatus(store, publicationSource(board)),
        waiting: previewQueue(store, publicationSource(board)),
      };
    }
    lead(board);
    revision(board);
    return { preview: updatePreview(store, board, actor.root, args, actor.runId) };
  }
  if (action === "plan-publication" || action === "trace-group") {
    return store.transaction(() => {
      const board = load();
      member(board);
      if (action === "trace-group") {
        if (args.group === undefined)
          return { groups: listGroups(store, publicationSource(board)) };
        const source = publicationSource(board);
        const group = groupRecord(store, source, args.group);
        return { trace: { board: source, id: group.id } };
      }
      lead(board);
      revision(board);
      return planGroups(
        store,
        publicationSource(board),
        args.ids,
        actor.runId,
        args.together,
        args.evidence,
      );
    });
  }
  if (action === "publication-status" || action === "prepare-publication" ||
      action === "reconcile-publication") {
    const board = load();
    lead(board);
    if (!board.initialSnapshot) throw new Error("Choose a Tot-managed workspace.");
    if (action === "publication-status")
      return { publication: { kind: "status" as const, root: actor.root } };
    revision(board);
    const source = publicationSource(board);
    if (action === "reconcile-publication") {
      const group = groupRecord(store, source, args.group, true);
      if (!managed || (!group.reconciledFrom && source.completed?.outcome !== "reviewed"))
        throw new Error("Choose a finished managed workspace or its exact reviewed fork.");
      if (args.snapshot !== group.snapshot || typeof args.token !== "string")
        throw new Error("Supply the exact group snapshot and live publication token.");
      return { publication: {
        kind: "reconcile" as const, board, source, group: group.id, root: actor.root,
        token: args.token, snapshot: group.snapshot,
      } };
    }
    const group = args.group === undefined ? null : checkedGroup(store, source, args.group);
    if (!group && board.assignments.some((a) => a.stream || a.dependsOn?.length))
      throw new Error("Plan the selected streams and review each group before preparation.");
    if (!group && board.completed?.outcome !== "reviewed")
      throw new Error("Finish the local review before preparing publication.");
    const base = group?.base ?? board.exportBase ?? board.initialSnapshot;
    const head = group?.snapshot ?? board.head;
    if (args.snapshot !== undefined && args.snapshot !== head)
      throw new Error("Choose the exact current publication snapshot.");
    const paths = group && source.assignments
      .filter((task) => group.assignments.includes(task.id))
      .flatMap((task) => task.files.map((file) => file.path));
    const scope = {
      snapshot: head,
      combinedSnapshot: source.head,
      revision: board.revision,
      sourceRevision: source.revision,
    };
    const token = typeof args.token === "string" ? args.token : null;
    if (group?.reconciledFrom && group.reconciledFrom.token !== token)
      throw new Error("The remote base moved after reconciliation. Reconcile again before preparation.");
    if (trustedRequest?.scope) {
      const work = group && (group.contributions ??
        source.assignments.filter((task) => group.assignments.includes(task.id)));
      const mismatch = !group || !work ? "no exact review group was chosen"
        : !group.reconciledFrom && base !== source.initialSnapshot
          ? "it also carries earlier workspace changes"
          : shipmentScopeMismatch(trustedRequest.scope, work);
      if (mismatch)
        throw new Error("The user's release instruction names only " + JSON.stringify(trustedRequest.scope.ship) +
          ". This group cannot use it because " + mismatch + ". Choose the group for exactly that work. No Git changes were made.");
    }
    let preview: ReturnType<typeof approvedPreview> | undefined;
    let authorization: PublicationAuthorization;
    const botRequest = actor.reviewBot && trustedRequest?.route === "project-bot" &&
      trustedRequest.owner === actor.threadId && trustedRequest.projectId === board.projectId &&
      trustedRequest.environmentId === board.environmentId && trustedRequest.runId === actor.runId;
    if (botRequest && token && group?.exactCheckSnapshots && args.snapshot === group.snapshot &&
        (board.completed?.outcome === "reviewed" || group.reconciledFrom)) {
      // Existing visual approval can provide sibling-group provenance, but is not needed.
      try { preview = approvedPreview(store, source, group.id); } catch { /* optional */ }
      authorization = { ...trustedRequest!, ...scope, kind: "trusted-host-request",
        group: group.id, checkBasis: group.checkBasis, token };
    } else if (
      managed && group && group.exactCheckSnapshots &&
      source.checkout === board.checkout && board.completed?.outcome === "reviewed" &&
      args.snapshot === group.snapshot && token && !previewStatus(store, source)?.approved
    ) {
      if (
        !trustedRequest ||
        trustedRequest.originId !== board.originId ||
        trustedRequest.projectId !== board.projectId ||
        trustedRequest.environmentId !== board.environmentId ||
        trustedRequest.owner !== board.owner ||
        trustedRequest.runId !== actor.runId
      )
        throw new PublicationPreviewRequired();
      authorization = {
        ...trustedRequest,
        ...scope,
        kind: "trusted-host-request",
        group: group.id,
        checkBasis: group.checkBasis,
        token,
      };
    } else {
      preview = approvedPreview(store, source, group?.id);
      authorization = {
        ...scope,
        kind: "preview-approval",
        group: group?.id ?? null,
        checkBasis: group?.checkBasis ?? null,
        token,
      };
    }
    return {
      publication: {
        kind: "prepare" as const,
        root: actor.root,
        workspace: root,
        base,
        head,
        inherited: group?.reconciledFrom ? base : source.initialSnapshot!,
        group: group?.id,
        groupCheckout: group ? source.checkout : undefined,
        paths,
        preview,
        authorization,
        token,
      },
    };
  }
  if (action === "materialize" || action === "export") {
    // Pin the reviewed immutable objects before doing filesystem IO. Other processes can keep
    // proposing changes while a large snapshot is being written.
    const board = load();
    lead(board);
    revision(board);
    if (!board.initialSnapshot) throw new Error("Choose a Tot-managed workspace.");
    if (action === "materialize" && args.group !== undefined) {
      const group = groupRecord(store, publicationSource(board), args.group, true);
      if (args.snapshot !== undefined && args.snapshot !== group.snapshot)
        throw new Error("Choose this publication group's exact snapshot.");
      return { snapshot: group.snapshot, path: materialize(store, group.snapshot, root) };
    }
    const id = args.snapshot ?? board.head;
    if (typeof id !== "string") throw new Error("Choose a snapshot from history.");
    if (action === "export") {
      if (board.completed?.outcome !== "reviewed" || id !== board.head)
        throw new Error("Finish the review before exporting the current project snapshot.");
      const base = board.exportBase ?? board.initialSnapshot;
      const preview = approvedPreview(store, board);
      return { base, snapshot: id, preview, path: exportPatch(store, base, id, root) };
    }
    for (
      let cursor: string | null = board.head;
      cursor;
      cursor = snapshotRecord(store, cursor).parent
    ) {
      if (cursor === id) return { snapshot: id, path: materialize(store, id, root) };
    }
    throw new Error("Choose a snapshot in this workspace history.");
  }
  // Persist the selected versions before touching the filesystem. Once accepted, a replay uses
  // exactly those versions, even if the process stopped between two file replacements.
  if (action === "integrate" && !managed)
    store.transaction(() => {
      const board = load();
      lead(board);
      const task = taskOf(board);
      if (task.status === "applying" || task.status === "integrated") return;
      revision(board);
      assertGit(board);
      if (
        board.completed ||
        task.status !== "ready" ||
        board.assignments.some((item) => item.status === "applying")
      )
        throw new Error("Choose a ready handoff after the current integration finishes.");
      for (const file of task.files) {
        const current = snapshot(root, file.path);
        if (current.blob !== file.base || current.mode !== file.mode)
          throw new Error(
            `Conflict in ${file.path}. Read the working file and draft, then revise against its observed hash.`,
          );
      }
      task.status = "applying";
      save(board);
    });
  return store.transaction(() => {
    const board = load();
    member(board);
    if (action === "discuss") {
      if (board.completed) throw new Error("This workspace is closed.");
      const text = label(args.text, 2000);
      if (args.id !== undefined) taskOf(board);
      const to = args.id as string | undefined;
      const messageKey = discussionPrefix(actor.environmentId, root) + hash(JSON.stringify([actor.threadId, actor.runId, to, text]));
      if (!store.get(messageKey))
        store.set(messageKey, {
          from: actor.threadId,
          assignment: board.assignments.find((item) => item.threadId === actor.threadId)?.id,
          to, text, at: timestamp(),
        } satisfies WorkspaceMessage);
      return { posted: true };
    }
    if (action === "discussion")
      return workspaceDiscussion(store, actor.environmentId, root, args.before, args.after);
    if (action === "status") {
      if (compact && board.initialSnapshot && args.sinceRevision === board.revision)
        return { revision: board.revision, snapshot: board.head, unchanged: true as const };
      return {
        ...visible(board),
        ...(board.initialSnapshot ? { snapshot: board.head } : { git: gitState(root) }),
      };
    }
    if (action === "workspaces")
      return {
        workspaces: projectTeams(
          store,
          board.environmentId,
          board.projectId,
          board.projectBot,
        ).filter((b) => b.originId === board.originId),
      };
    if (["history", "tree", "restore"].includes(String(action))) {
      if (!board.initialSnapshot) throw new Error("Choose a Tot-managed workspace.");
      const history: {
        id: string;
        reason: string;
        actor: string;
        runId: string;
        createdAt?: string;
      }[] = [];
      for (let id: string | null = board.head; id;) {
        const snap = snapshotRecord(store, id);
        history.push({
          id,
          reason: snap.reason,
          actor: snap.actor,
          runId: snap.runId,
          createdAt: snap.createdAt,
        });
        id = snap.parent;
      }
      if (action === "history") return { history };
      const id = args.snapshot ?? board.head;
      if (typeof id !== "string" || !history.some((s) => s.id === id))
        throw new Error("Choose a snapshot in this workspace history.");
      if (action === "tree") return { snapshot: id, files: snapshotRecord(store, id).files };
      lead(board);
      revision(board);
      if (
        board.completed ||
        board.assignments.some((task) => !["integrated", "withdrawn"].includes(task.status))
      )
        throw new Error("Resolve outstanding work in an open workspace before restoring.");
      board.head = saveSnapshot(store, {
        parent: board.head,
        actor: actor.threadId,
        runId: actor.runId,
        reason: "Restore " + id + " · " + label(args.evidence, 2000),
        files: snapshotRecord(store, id).files,
      }, actor);
      save(board);
      return visible(board);
    }
    const owner = board.owner === actor.threadId;
    if (action === "inspect") {
      const path = label(args.path, 1024);
      const file = currentFile(board, path);
      if (compact && board.initialSnapshot) {
        if (args.version !== undefined && args.version !== file.blob)
          throw new Error("The working file version changed. Inspect its current metadata.");
        return {
          path,
          blob: file.blob,
          mode: file.mode,
          snapshot: board.head,
          ...readCompactVersion(store, file.blob, args.offset, args.length),
        };
      }
      return board.initialSnapshot
        ? { ...file, ...readVersion(store, file.blob, Number(args.offset ?? 0)) }
        : file;
    }
    if (action === "read") {
      const source = args.workspace === undefined ? board : sibling(board);
      const task = taskOf(source);
      if (args.path === undefined)
        return {
          id: task.id,
          title: task.title,
          brief: task.brief ?? task.title,
          paths: task.files.map((file) => file.path),
        };
      const file = task.files.find((entry) => entry.path === args.path);
      if (!file) throw new Error("Choose a file in this assignment.");
      const proposal = lastBlob(file);
      const version = args.version === undefined ? proposal : args.version;
      if (
        version !== proposal &&
        ![file, ...(file.previous ?? [])].some(
          (draft) =>
            draft.base === version || draft.versions.some((entry) => entry.blob === version),
        )
      )
        throw new Error("Choose a version from this file’s recorded history.");
      if (compact && source.initialSnapshot) {
        const selected = readCompactVersion(
          store,
          typeof version === "string" ? version : null,
          args.offset,
          args.length,
        );
        const { blob, mode } = currentFile(source, file.path);
        return {
          path: file.path,
          base: file.base,
          proposal,
          version,
          mode: file.mode,
          edits: file.versions.length,
          snapshot: source.head,
          working: {
            blob,
            mode,
            size: blob === version ? selected.size : readCompactVersion(store, blob).size,
          },
          ...(file.upload ? { upload: { base: file.upload.base, size: file.upload.size } } : {}),
          ...selected,
        };
      }
      if (source.initialSnapshot)
        return {
          ...file,
          upload: file.upload && { size: file.upload.size, base: file.upload.base },
          version,
          ...readVersion(
            store,
            typeof version === "string" ? version : null,
            Number(args.offset ?? 0),
          ),
          working: currentFile(source, file.path),
        };
      const content = (blob: string | null) =>
        blob === null ? null : store.get<string>(`shared-work-blob:${blob}`);
      return {
        ...file,
        baseText: content(file.base),
        text: content(typeof version === "string" ? version : null),
        version,
        working: snapshot(root, file.path),
      };
    }
    if (action === "continue") {
      lead(board);
      if (!board.completed) return visible(board);
      revision(board);
      if (!managed || args.snapshot !== board.head || !canContinueReview(store, board))
        throw new Error("Continue only an unpublished local review at its exact managed snapshot.");
      (board.reviewHistory ??= []).push({ ...board.completed, snapshot: board.head });
      delete board.completed;
      save(board);
      return visible(board);
    }
    if (board.completed) {
      if (owner && action === "finish" && board.completed.outcome === "reviewed")
        return visible(board);
      if (owner && action === "close" && board.completed.outcome === "withdrawn")
        return { ...visible(board), ...(managed && managedCloseout(store, key, board)) };
      if (action === "assign" && owner && board.initialSnapshot &&
          board.completed.outcome === "withdrawn" && !board.assignments.length && !board.forkedFrom &&
          board.head === board.initialSnapshot && !previewStatus(store, board))
        throw new Error(`This workspace was withdrawn before anyone was assigned. Call open with revision ${board.revision} and the intended sourceCommit or paths, then retry assign.`);
      throw new Error("This team's local review is complete.");
    }
    if (action === "import-handoff") {
      lead(board);
      revision(board);
      if (!board.initialSnapshot) throw new Error("Choose a Tot-managed destination.");
      const source = sibling(board);
      if (source.checkout === root || source.revision !== args.sourceRevision)
        throw new Error("Review the current revision of the other workspace.");
      const from = source.assignments.find((t) => t.id === args.sourceId);
      if (!from || !["ready", "integrated"].includes(from.status))
        throw new Error("Choose a handed-off assignment.");
      if (board.assignments.some((t) => t.id === args.id))
        throw new Error("Choose a fresh destination assignment ID.");
      sharedProjectWork(store, actor, {
        action: "assign",
        id: args.id,
        title: from.title,
        brief: from.brief ?? from.title,
        paths: from.files.map((f) => f.path),
      });
      const dest = load(),
        task = taskOf(dest);
      for (const file of task.files) {
        const original = from.files.find((f) => f.path === file.path)!;
        if (file.base !== original.base || file.mode !== original.mode)
          throw new Error(
            "Handoff base conflicts with " +
              file.path +
              ". Preserve both versions and request a revised proposal.",
          );
      }
      Object.assign(task, {
        status: "ready",
        files: from.files,
        handedOff: from.handedOff,
        evidence: from.evidence,
        threadId: from.threadId,
        target: from.target,
        imported: { workspace: source.checkout, assignment: from.id, revision: source.revision },
      });
      queuePreview(store, dest, task.id, actor.runId);
      save(dest);
      return visible(dest);
    }
    if (action === "assign") {
      lead(board);
      const id = label(args.id, 64),
        title = label(args.title, 1000);
      const self = args.self === true;
      if (self && (!board.initialSnapshot || args.target !== undefined))
        throw new Error("Self-assignment is for the owner of a managed workspace and does not take a worker target.");
      if (!/^[a-zA-Z0-9_-]+$/.test(id) || !Array.isArray(args.paths) || args.paths.length < 1)
        throw new Error("Choose a stable assignment ID and at least one exact path.");
      if (!board.initialSnapshot && args.paths.length > 32)
        throw new Error("Linked checkout assignments support up to 32 exact paths.");
      const paths = args.paths.map((path) =>
        board.initialSnapshot ? projectPath(path) : label(path, 240),
      );
      const prior = board.assignments.find((item) => item.id === id);
      const sourceId = args.sourceId === undefined ? prior?.sourceId : args.sourceId;
      const source = sourceId === undefined ? undefined : board.assignments.find((t) => t.id === sourceId);
      if (sourceId !== undefined && (!source || source === prior || source.status !== "withdrawn" || source.imported))
        throw new Error("Continue a withdrawn assignment recorded in this workspace.");
      const stream = args.stream === undefined ? (prior ?? source)?.stream : label(args.stream, 120);
      const deps = args.dependsOn ?? (prior ?? source)?.dependsOn ?? [];
      if (
        !Array.isArray(deps) ||
        deps.some(
          (dependency) =>
            typeof dependency !== "string" ||
            dependency === id ||
            !board.assignments.some((t) => t.id === dependency && t.status !== "withdrawn"),
        )
      )
        throw new Error("Choose existing prerequisite assignment IDs.");
      const dependsOn = [...new Set<string>(deps)].sort();
      const basis = prior ?? source;
      const brief = basis && args.brief === undefined ? (basis.brief ?? basis.title) : args.brief;
      if (typeof brief !== "string" || !brief.trim() || brief.length > 64000)
        throw new Error("Provide the contributor's complete brief (up to 64,000 characters).");
      const changed = !prior ||
        stream !== prior.stream ||
        JSON.stringify(dependsOn) !== JSON.stringify(prior.dependsOn ?? []) ||
        prior.title !== title ||
        (prior.brief ?? prior.title) !== brief ||
        Boolean(prior.self) !== self ||
        prior.sourceId !== sourceId ||
        JSON.stringify(prior.files.map((f) => f.path)) !== JSON.stringify(paths);
      if (prior?.imported || (changed && prior &&
        (prior.status !== "assigned" || prior.dispatchSession || prior.threadId || prior.taskId)))
        throw new Error("That assignment already has an owner or recorded work. Continue the existing assignment.");
      if (changed) {
        const seen = new Set<string>();
        const pending = [...dependsOn];
        while (pending.length) {
          const dependency = pending.pop()!;
          if (dependency === id) throw new Error("Assignments cannot depend on each other in a cycle.");
          if (seen.has(dependency)) continue;
          seen.add(dependency);
          pending.push(...(board.assignments.find((item) => item.id === dependency)?.dependsOn ?? []));
        }
        const exact = new Map<string, string>();
        const parents = new Map<string, string>();
        function claim(path: string, owner: string) {
          const key = path.normalize("NFC").toLowerCase();
          const tokens = key.split("/");
          let ancestor = "";
          let holder = exact.get(key) ?? parents.get(key);
          for (const part of tokens.slice(0, -1)) {
            ancestor = ancestor ? ancestor + "/" + part : part;
            holder ??= exact.get(ancestor);
            parents.set(ancestor, owner);
          }
          if (holder) throw new Error(path + " overlaps assignment " + holder + ".");
          exact.set(key, owner);
        }
        for (const active of board.assignments) {
          if (active === prior || active.status === "integrated" || active.status === "withdrawn") continue;
          for (const file of active.files) claim(file.path, active.id);
        }
        const manifest = board.initialSnapshot && snapshotRecord(store, board.head);
        const entries = manifest ? new Map(manifest.files.map((f) => [f.path, f])) : null;
        const files: FileDraft[] = [];
        for (const path of paths) {
          claim(path, id);
          const entry = entries?.get(path);
          const { text, blob, mode } = entries
            ? { text: null, blob: entry?.blob ?? null, mode: entry?.mode ?? 0o644 }
            : snapshot(root, path);
          if (blob && !board.initialSnapshot) store.set(`shared-work-blob:${blob}`, text);
          files.push({ path, base: blob, mode, versions: [] });
        }
        // A stopped contributor's saved versions carry forward only onto the exact base they edited.
        for (const saved of source?.files ?? []) {
          if (lastBlob(saved) === saved.base) continue;
          const file = files.find((f) => f.path === saved.path);
          if (!file) throw new Error(`Include ${saved.path} to continue its saved proposal.`);
          if (file.base !== saved.base || file.mode !== saved.mode)
            throw new Error(
              `${saved.path} changed after ${sourceId} was withdrawn. Assign it without sourceId and read the withdrawn versions.`,
            );
          file.versions = saved.versions.map((version) => ({ ...version }));
        }
        const assignment: Assignment = {
          id, title, brief, stream, dependsOn, files, status: "assigned", ...(self ? { self: true } : {}),
          ...(sourceId === undefined ? {} : { sourceId: sourceId as string }),
        };
        if (prior) board.assignments[board.assignments.indexOf(prior)] = assignment;
        else board.assignments.push(assignment);
        save(board);
      }
      if (self) return visible(board);
      return {
        assignment: { id, title, brief, paths },
        clientRequestId: contributorKey(board.owner, board.checkout, id),
      };
    }
    if (action === "reconcile") {
      lead(board);
      revision(board);
      if (board.initialSnapshot) throw new Error("Managed snapshots have no Git index.");
      assertGitIdle(board);
      const now = gitState(root);
      if (
        now.branch !== board.branch ||
        !args.git ||
        typeof args.git !== "object" ||
        !Object.entries(now).every(([key, value]) => Reflect.get(args.git as object, key) === value)
      )
        throw new Error("Return to the team branch and supply the exact Git state from status.");
      (board.gitHistory ??= []).push({
        head: board.head,
        index: board.index,
        evidence: label(args.evidence, 2000),
        runId: actor.runId,
        at: timestamp(),
      });
      board.head = now.head;
      board.index = now.index;
      save(board);
      return visible(board);
    }
    if (action === "close") {
      lead(board);
      revision(board);
      if (board.assignments.some((item) => item.status !== "withdrawn"))
        throw new Error("Withdraw outstanding work or finish the integrated review.");
      board.completed = {
        outcome: "withdrawn",
        evidence: label(args.evidence, 2000),
        runId: actor.runId,
        at: timestamp(),
      };
      save(board);
      return { ...visible(board), ...(managed && managedCloseout(store, key, board)) };
    }
    if (action === "finish") {
      lead(board);
      revision(board);
      if (!board.initialSnapshot) assertGit(board);
      if (
        (!board.forkedFrom && !board.assignments.some((task) => task.status === "integrated")) ||
        board.assignments.some((item) => !["integrated", "withdrawn"].includes(item.status))
      )
        throw new Error("Resolve or explicitly withdraw every outstanding assignment first.");
      if (!board.initialSnapshot) {
        const files = new Map<string, FileDraft>();
        for (const task of board.assignments.filter((item) => item.status === "integrated"))
          for (const file of task.files) files.set(file.path, file);
        for (const file of files.values()) {
          const current = currentFile(board, file.path);
          if (current.blob !== lastBlob(file) || current.mode !== file.mode)
            throw new Error(
              `The integrated file ${file.path} changed. Review the working checkout.`,
            );
        }
      }
      board.completed = {
        outcome: "reviewed",
        evidence: label(args.evidence, 2000),
        runId: actor.runId,
        at: timestamp(),
      };
      save(board);
      return visible(board);
    }
    const task = taskOf(board);
    if (action === "integrate") {
      lead(board);
      if (task.status === "integrated") return visible(board);
      if (board.initialSnapshot) {
        revision(board);
        if (
          task.dependsOn?.some(
            (id) => !board.assignments.some((a) => a.id === id && a.status === "integrated"),
          )
        )
          throw new Error("Integrate prerequisite assignments before this handoff.");
        if (task.status !== "ready") throw new Error("Choose a ready handoff.");
        const entries = new Map(snapshotRecord(store, board.head).files.map((f) => [f.path, f]));
        for (const file of task.files) {
          const base = entries.get(file.path);
          if ((base?.blob ?? null) !== file.base || (base?.mode ?? 0o644) !== file.mode)
            throw new Error("Conflicting version of " + file.path + ". Review both proposals.");
          const blob = lastBlob(file);
          if (blob === null) entries.delete(file.path);
          else entries.set(file.path, { path: file.path, mode: file.mode, blob });
        }
        board.head = saveSnapshot(store, {
          parent: board.head,
          reason: task.id,
          actor: actor.threadId,
          runId: actor.runId,
          files: [...entries.values()],
        }, actor);
      } else {
        if (task.status !== "applying")
          throw new Error("This handoff changed during review. Read its current state.");
        assertGit(board);
        for (const file of task.files) {
          const current = snapshot(root, file.path),
            blob = lastBlob(file);
          if (current.blob === blob && current.mode === file.mode) continue;
          if (current.blob !== file.base || current.mode !== file.mode || blob === null)
            throw new Error(
              `Integration paused at ${file.path}. Read the current file and use revise with its observed hash to preserve it.`,
            );
          const bytes = store.get<string>(`shared-work-blob:${blob}`);
          if (bytes == null || hash(bytes) !== blob)
            throw new Error("The saved file version is unavailable.");
          const target = filePath(root, file.path),
            tmp = join(dirname(target), ".tot-write-" + randomUUID());
          try {
            writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 });
            chmodSync(tmp, file.mode);
            renameSync(tmp, target);
          } finally {
            rmSync(tmp, { force: true });
          }
        }
        assertGit(board);
      }
      task.status = "integrated";
      task.integrated = {
        ...(board.initialSnapshot ? { snapshot: board.head } : {}),
        threadId: actor.threadId,
        runId: actor.runId,
        at: timestamp(),
      };
    } else if (action === "withdraw" || action === "revise") {
      lead(board);
      revision(board);
      if (
        task.status === "integrated" ||
        (action === "withdraw" && task.status === "applying") ||
        task.status === "withdrawn"
      )
        throw new Error("This assignment can no longer be revised or withdrawn.");
      task.decision = label(args.evidence, 2000);
      if (task.imported && action === "revise")
        throw new Error("Withdraw and reimport the revised source handoff.");
      if (action === "withdraw") task.status = "withdrawn";
      else {
        if (!board.initialSnapshot) assertGit(board);
        for (const file of task.files) {
          const current = currentFile(board, file.path);
          if (current.blob === file.base && current.mode === file.mode) continue;
          if (
            !args.bases ||
            typeof args.bases !== "object" ||
            !Object.hasOwn(args.bases, file.path) ||
            Reflect.get(args.bases, file.path) !== current.blob
          )
            throw new Error(
              `Read ${file.path} and acknowledge its working hash in bases before revising.`,
            );
          if (!board.initialSnapshot && current.blob !== null)
            store.set(`shared-work-blob:${current.blob}`, current.text);
          (file.previous ??= []).push({
            base: file.base,
            mode: file.mode,
            versions: file.versions,
          });
          delete file.upload;
          file.base = current.blob;
          file.mode = current.mode;
          file.versions = [];
        }
        task.status = "editing";
      }
    } else {
      if (
        (owner
          ? !board.initialSnapshot || !task.self
          : task.self || contributorSlot(actor.threadId) !== contributorKey(board.owner, board.checkout, task.id)) ||
        (task.threadId && task.threadId !== actor.threadId)
      )
        throw new Error("Only the assigned contributor can edit or hand off this work.");
      if (task.status === "ready" && action === "handoff" && task.evidence === args.evidence)
        return visible(board);
      if (task.status !== "assigned" && task.status !== "editing")
        throw new Error("This assignment is closed to edits.");
      task.threadId = actor.threadId;
      if (action === "progress") {
        task.progress = { text: label(args.evidence, 1000), runId: actor.runId, at: timestamp() };
        task.status = "editing";
      } else if (action === "handoff") {
        if (task.files.some((f) => f.upload))
          throw new Error("Finish uploading each file before handoff.");
        if (!task.files.some((file) => lastBlob(file) !== file.base))
          throw new Error("Save a proposed change before handing off.");
        task.evidence = label(args.evidence, 2000);
        task.handedOff = { runId: actor.runId, at: timestamp() };
        task.status = "ready";
        queuePreview(store, board, task.id, actor.runId);
      } else if (action === "chunk" || action === "remove") {
        const file = task.files.find((f) => f.path === args.path);
        if (!board.initialSnapshot || !file || args.version !== lastBlob(file))
          throw new Error("Read the current version of an owned managed file.");
        let blob: string | null = null;
        if (action === "chunk") {
          if (
            typeof args.text !== "string" ||
            args.text.length > (chunkSize * 4) / 3 ||
            !Number.isSafeInteger(args.offset) ||
            typeof args.final !== "boolean"
          )
            throw new Error("Send a bounded base64 chunk with byte offset and final flag.");
          const bytes = Buffer.from(args.text, "base64");
          if (bytes.toString("base64") !== args.text || (!args.final && !bytes.length))
            throw new Error("Invalid base64 chunk.");
          const upload = (file.upload ??= { base: lastBlob(file), parts: [], size: 0 });
          if (args.offset !== upload.size || upload.base !== lastBlob(file))
            throw new Error("Upload changed. Read the current offset.");
          upload.parts.push(putChunk(store, bytes));
          upload.size += bytes.length;
          if (!args.final) {
            task.status = "editing";
            save(board);
            return { offset: upload.size, version: lastBlob(file) };
          }
          blob = fileObject(store, upload.parts);
        }
        delete file.upload;
        file.versions.push({ blob, threadId: actor.threadId, runId: actor.runId, at: timestamp() });
        task.status = "editing";
      } else if (action === "edit") {
        const file = task.files.find((entry) => entry.path === args.path);
        const { version, oldText, newText } = args;
        if (!board.initialSnapshot || !file || typeof version !== "string")
          throw new Error("Read the version of an existing, assigned Foundry file before editing.");
        if (typeof oldText !== "string" || !oldText || typeof newText !== "string" ||
            oldText.includes("\0") || newText.includes("\0") ||
            Buffer.byteLength(oldText) > maxBytes || Buffer.byteLength(newText) > maxBytes)
          throw new Error("Supply a nonempty oldText and a newText of up to 256 KiB each.");
        if (file.upload) throw new Error("Finish the file upload before editing it.");
        const latest = lastBlob(file);
        const previous = file.versions.length > 1 ? file.versions.at(-2)!.blob : file.base;
        const replay = latest !== version && previous === version && file.versions.at(-1)?.runId === actor.runId;
        if (latest !== version && !replay) throw new Error("Stale file version. Read the current proposal before editing.");
        const source = readTextVersion(store, version, 2 * 1024 * 1024);
        if (source === null) throw new Error("Use chunk to replace binary files or text over 2 MiB.");
        const start = source.indexOf(oldText);
        if (start === -1 || source.indexOf(oldText, start + 1) !== -1)
          throw new Error("oldText must match exactly once. Read the file and include more context.");
        const text = source.slice(0, start) + newText + source.slice(start + oldText.length);
        const blob = hash(text);
        if (blob === latest) return visible(board);
        if (replay) throw new Error("Stale file version. Read the current proposal before editing.");
        saveBytes(store, Buffer.from(text));
        file.versions.push({ blob, threadId: actor.threadId, runId: actor.runId, at: timestamp() });
        task.status = "editing";
      } else if (action === "write") {
        const file = task.files.find((entry) => entry.path === args.path);
        if (
          !file ||
          typeof args.text !== "string" ||
          args.text.includes("\0") ||
          Buffer.byteLength(args.text) > maxBytes
        )
          throw new Error("Write a bounded text version of an assigned file.");
        const blob = hash(args.text);
        if (lastBlob(file) === blob && file.versions.at(-1)?.runId === actor.runId)
          return visible(board);
        if (args.version !== lastBlob(file))
          throw new Error("Stale file version. Read the current proposal before writing.");
        delete file.upload;
        if (board.initialSnapshot) saveBytes(store, Buffer.from(args.text));
        else store.set(`shared-work-blob:${blob}`, args.text);
        file.versions.push({ blob, threadId: actor.threadId, runId: actor.runId, at: timestamp() });
        task.status = "editing";
      } else throw new Error("Unknown shared work action.");
    }
    save(board);
    return visible(board);
  });
}

// A lost native reply is safe to replay in the original credential namespace. Across sessions,
// the child can identify itself on its first call. Until then the reservation remains visible.
export function teamDispatch(
  store: Store,
  actor: WorkspaceActor,
  id: string,
  session: string,
  target: unknown,
  accepted?: { threadId: string; taskId: string },
) {
  return store.transaction(() => {
    const key = boardKey(actor.environmentId, realpathSync(actor.checkout));
    const board = store.get<Board>(key);
    const task = board?.assignments.find((item) => item.id === id);
    if (
      !board ||
      board.projectId !== actor.projectId ||
      board.originId !== actor.originId ||
      board.owner !== actor.threadId ||
      !task || task.self
    )
      throw new Error("Missing owned contributor assignment.");
    if (task.target && task.target !== JSON.stringify(target))
      throw new Error("Keep the assignment's original worker selection.");
    if (accepted) {
      if (
        contributorSlot(accepted.threadId) !== contributorKey(board.owner, board.checkout, id) ||
        (task.threadId && task.threadId !== accepted.threadId) ||
        (task.taskId && task.taskId !== accepted.taskId)
      )
        throw new Error("Native acceptance did not identify the reserved contributor.");
      if (task.threadId === accepted.threadId && task.taskId === accepted.taskId) return accepted;
      task.threadId = accepted.threadId;
      task.taskId = accepted.taskId;
    } else if (task.threadId) return { threadId: task.threadId, taskId: task.taskId };
    else if (!["assigned", "editing"].includes(task.status))
      throw new Error("This assignment is closed to dispatch.");
    else if (task.dispatchSession && task.dispatchSession !== session)
      throw new Error(
        "Dispatch is uncertain after a session change. Inspect the native worker roster before withdrawing or replacing this assignment.",
      );
    if (!accepted && task.dispatchSession === session) return;
    task.dispatchSession = session;
    task.target = JSON.stringify(target);
    board.revision++;
    store.set(key, board);
    store.set("act-as-revision", randomUUID());
    return accepted;
  });
}
