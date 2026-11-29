import { contributorSlot } from "../../backend/packages/shared/src/totProjectGuidance.ts";
// Team members share one linked checkout. Proposed file versions live in Tot until the owner
// accepts a handoff. The saved apply intent is replayable after a partial filesystem write.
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
import type { Store } from "../store.ts";
import type { McpTool } from "../shared/worker-mcp.ts";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const maxBytes = 256 * 1024;
const git = (cwd: string, args: string[]) =>
  execFileSync("git", ["--no-optional-locks", "-C", cwd, ...args], {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
type Actor = {
  environmentId: string;
  originId: string;
  projectId: string;
  checkout: string;
  root: string;
  threadId: string;
  runId: string;
  parentId: string | null;
};
type Version = { blob: string; threadId: string; runId: string; at: string };
type DraftBase = { base: string | null; mode: number; versions: Version[] };
type FileDraft = DraftBase & { path: string; previous?: DraftBase[] };
type Assignment = {
  id: string;
  title: string;
  brief?: string; // Older assignments used their title as the entire brief.
  files: FileDraft[];
  status: "assigned" | "editing" | "ready" | "applying" | "integrated" | "withdrawn";
  threadId?: string;
  evidence?: string;
  decision?: string;
  handedOff?: { runId: string; at: string };
  integrated?: { threadId: string; runId: string; at: string };
  dispatchSession?: string;
  target?: string;
  taskId?: string;
  progress?: { text: string; runId: string; at: string };
};
type Board = {
  originId: string;
  projectId: string;
  environmentId: string;
  projectBot: string;
  directoryIdentity: string;
  owner: string;
  checkout: string;
  branch: string;
  head: string;
  index: string;
  revision: number;
  assignments: Assignment[];
  gitHistory?: { head: string; index: string; evidence: string; runId: string; at: string }[];
  completed?: { outcome: "reviewed" | "withdrawn"; evidence: string; runId: string; at: string };
};
const boardKey = (environmentId: string, checkout: string) =>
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
const lastBlob = (file: FileDraft) => file.versions.at(-1)?.blob ?? file.base;
function gitState(root: string) {
  return {
    head: git(root, ["rev-parse", "--verify", "HEAD"]).trim(),
    branch: git(root, ["symbolic-ref", "--short", "HEAD"]).trim(),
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

export const sharedWorkTool: McpTool = {
  name: "tot_shared_work",
  description:
    "Collaborate in this isolated checkout. The integration owner opens a team, assigns exact files with a short title and a complete contributor brief, reviews handoffs and explicitly integrates them locally. Contributors report progress, read any assignment and propose versions of their own files. status lists owners, paths, versions and evidence. inspect reads a working file. read with id returns the assignment brief. Add path for the file's base and proposed text. write needs the last observed version (null for a new file). handoff needs evidence. integrate, withdraw and finish need the observed board revision. No action commits or publishes.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: {
        enum: [
          "open",
          "status",
          "assign",
          "inspect",
          "read",
          "write",
          "progress",
          "handoff",
          "revise",
          "withdraw",
          "integrate",
          "reconcile",
          "finish",
          "close",
        ],
      },
      id: { type: "string", description: "Stable assignment name, unique in this checkout." },
      title: { type: "string", description: "Short assignment label." },
      brief: {
        type: "string",
        maxLength: 64000,
        description:
          "Required for new assignments. Complete instructions delivered to the contributor, including exact outputs, constraints and acceptance checks.",
      },
      target: {
        type: "object",
        description:
          "Optional explicit Codex worker target. Defaults to the integration owner’s exact model and effort.",
      },
      paths: { type: "array", items: { type: "string" } },
      path: { type: "string" },
      text: { type: "string" },
      git: {
        type: "object",
        description:
          "Observed head, branch and index from status. reconcile acknowledges Git movement on the same branch after review.",
      },
      bases: {
        type: "object",
        description:
          "For a conflicting revise, the observed working hash (or null) for each changed path.",
      },
      version: { type: ["string", "null"] },
      revision: { type: "integer" },
      evidence: { type: "string" },
    },
  },
};

export function sharedProjectWork(store: Store, actor: Actor, args: Record<string, unknown>) {
  const root = realpathSync(actor.checkout),
    key = boardKey(actor.environmentId, root);
  const action = args.action;
  const load = () => {
    const board = store.get<Board>(key);
    if (!board || board.projectId !== actor.projectId || board.originId !== actor.originId)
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
  };
  const lead = (board: Board) => {
    if (board.owner !== actor.threadId)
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
    const projectRoot = realpathSync(actor.root);
    const entries = git(projectRoot, ["worktree", "list", "--porcelain", "-z"]).split("\0\0");
    if (
      root === projectRoot ||
      !entries.slice(1).some((entry) => entry.split("\0")[0] === "worktree " + root)
    )
      throw new Error("Choose a linked project checkout separate from the normal checkout.");
    return store.transaction(() => {
      if (store.get<Board>(key)) {
        const old = load();
        lead(old);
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
        ...gitState(root),
        revision: 0,
        assignments: [],
      };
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
  // Persist the selected versions before touching the filesystem. Once accepted, a replay uses
  // exactly those versions, even if the process stopped between two file replacements.
  if (action === "integrate")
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
    if (action === "status") return { ...visible(board), git: gitState(root) };
    const owner = board.owner === actor.threadId;
    if (action === "inspect") return snapshot(root, label(args.path, 240));
    if (action === "read") {
      const task = taskOf(board);
      if (args.path === undefined)
        return {
          id: task.id,
          title: task.title,
          brief: task.brief ?? task.title,
          paths: task.files.map((file) => file.path),
        };
      const file = task.files.find((entry) => entry.path === args.path);
      if (!file) throw new Error("Choose a file in this assignment.");
      const version = args.version === undefined ? lastBlob(file) : args.version;
      const history = [...(file.previous ?? []), file];
      if (
        !history.some(
          (draft) =>
            draft.base === version || draft.versions.some((entry) => entry.blob === version),
        )
      )
        throw new Error("Choose a version from this file’s recorded history.");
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
    if (board.completed) {
      if (
        owner &&
        ((action === "finish" && board.completed.outcome === "reviewed") ||
          (action === "close" && board.completed.outcome === "withdrawn"))
      )
        return visible(board);
      throw new Error("This team's local review is complete.");
    }
    if (action === "assign") {
      lead(board);
      const id = label(args.id, 64),
        title = label(args.title, 1000);
      if (
        !/^[a-zA-Z0-9_-]+$/.test(id) ||
        !Array.isArray(args.paths) ||
        args.paths.length < 1 ||
        args.paths.length > 32
      )
        throw new Error("Choose a stable assignment ID and 1–32 exact paths.");
      const paths = args.paths.map((path) => label(path, 240));
      const prior = board.assignments.find((item) => item.id === id);
      const brief = prior && args.brief === undefined ? (prior.brief ?? prior.title) : args.brief;
      if (typeof brief !== "string" || !brief.trim() || brief.length > 64000)
        throw new Error("Provide the contributor's complete brief (up to 64,000 characters).");
      if (prior) {
        if (
          prior.title !== title ||
          (prior.brief ?? prior.title) !== brief ||
          JSON.stringify(prior.files.map((f) => f.path)) !== JSON.stringify(paths)
        )
          throw new Error("That assignment ID already has a different scope.");
      } else {
        const occupied = board.assignments.filter(
          (item) => !["integrated", "withdrawn"].includes(item.status),
        );
        const files: FileDraft[] = [];
        for (const path of paths) {
          const overlaps = (other: string) => {
            const p = path.toLowerCase(),
              q = other.toLowerCase();
            return p === q || p.startsWith(q + "/") || q.startsWith(p + "/");
          };
          const holder = occupied.find((item) => item.files.some((file) => overlaps(file.path)));
          if (holder || files.some((file) => overlaps(file.path)))
            throw new Error(`${path} overlaps assignment ${holder?.id ?? id}.`);
          const { text, blob, mode } = snapshot(root, path);
          if (blob) store.set(`shared-work-blob:${blob}`, text);
          files.push({ path, base: blob, mode, versions: [] });
        }
        board.assignments.push({ id, title, brief, files, status: "assigned" });
        save(board);
      }
      return {
        assignment: { id, title, brief, paths },
        clientRequestId: contributorKey(board.owner, board.checkout, id),
      };
    }
    if (action === "reconcile") {
      lead(board);
      revision(board);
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
      return visible(board);
    }
    if (action === "finish") {
      lead(board);
      revision(board);
      assertGit(board);
      if (
        !board.assignments.some((task) => task.status === "integrated") ||
        board.assignments.some((item) => !["integrated", "withdrawn"].includes(item.status))
      )
        throw new Error("Resolve or explicitly withdraw every outstanding assignment first.");
      const files = new Map<string, FileDraft>();
      for (const task of board.assignments.filter((item) => item.status === "integrated"))
        for (const file of task.files) files.set(file.path, file);
      for (const file of files.values()) {
        const current = snapshot(root, file.path);
        if (current.blob !== lastBlob(file) || current.mode !== file.mode)
          throw new Error(`The integrated file ${file.path} changed. Review the working checkout.`);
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
      task.status = "integrated";
      task.integrated = { threadId: actor.threadId, runId: actor.runId, at: timestamp() };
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
      if (action === "withdraw") task.status = "withdrawn";
      else {
        assertGit(board);
        for (const file of task.files) {
          const current = snapshot(root, file.path);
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
          if (current.blob !== null) store.set(`shared-work-blob:${current.blob}`, current.text);
          (file.previous ??= []).push({
            base: file.base,
            mode: file.mode,
            versions: file.versions,
          });
          file.base = current.blob;
          file.mode = current.mode;
          file.versions = [];
        }
        task.status = "editing";
      }
    } else {
      if (
        owner ||
        contributorSlot(actor.threadId) !== contributorKey(board.owner, board.checkout, task.id) ||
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
        if (!task.files.some((file) => lastBlob(file) !== file.base))
          throw new Error("Save a proposed change before handing off.");
        task.evidence = label(args.evidence, 2000);
        task.handedOff = { runId: actor.runId, at: timestamp() };
        task.status = "ready";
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
        store.set(`shared-work-blob:${blob}`, args.text);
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
  actor: Actor,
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
      !task
    )
      throw new Error("Missing owned assignment.");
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
    return accepted;
  });
}
