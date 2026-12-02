import { createHash } from "node:crypto";
import type { Store } from "../src/store.ts";
import { importCommit, saveSnapshot, snapshotRecord } from "./snapshots.ts";
import type { Assignment, Board } from "./workspace.ts";
import { matchingPreparedCommit, type PreparedPublication, type PublicationAuthorization } from "./publication.ts";
import { reconcileFiles } from "./reconciliation.ts";

type Evidence = {
  /** Legacy checks were scoped by the immutable group and did not repeat its snapshot. */
  snapshot?: string;
  command: string;
  runId: string;
  at: string;
  passed: boolean;
  exitCode: number | string | null;
  output: string;
};
type Link = {
  url: string;
  repository: string;
  number: number;
  commit: string;
  mergeCommit: string | null;
  checkedAt: string;
  authorization?: PublicationAuthorization;
};
function contribution(a: Assignment) {
  return {
    id: a.id,
    title: a.title,
    stream: a.stream,
    brief: a.brief ?? a.title,
    threadId: a.threadId,
    target: a.target ? JSON.parse(a.target) : null,
    files: a.files.map((f) => ({ path: f.path, versions: f.versions })),
    handoff: a.handedOff,
    evidence: a.evidence,
    integrated: a.integrated,
    imported: a.imported,
  };
}
type Group = {
  contributions?: ReturnType<typeof contribution>[];
  id: string;
  head: string;
  base: string;
  snapshot: string;
  assignments: string[];
  streams: string[];
  dependencies: Record<string, string[]>;
  reviewReason?: string;
  reconciledFrom?: { workspace: string; group: string; token: string; commit: string };
  checks: Evidence[];
  preparations: PreparedPublication[];
  links: Link[];
};
type Scope = Pick<Board, "environmentId" | "projectId" | "checkout" | "originId" | "head">;
export const reviewGroupPrefix = (board: Scope) =>
  "project-pr-group:" +
  createHash("sha256")
    .update(JSON.stringify([board.environmentId, board.projectId, board.checkout, board.originId]))
    .digest("hex") +
  ":";
export function listGroups(store: Store, board: Scope) {
  return store
    .statement("SELECT value FROM settings WHERE key GLOB ? ORDER BY rowid")
    .all(reviewGroupPrefix(board) + "*")
    .map((row) => {
      const { id, snapshot, assignments, streams, reconciledFrom, checks, preparations, links } = JSON.parse(
        String(row.value),
      ) as Group;
      return {
        id,
        snapshot,
        assignments,
        streams,
        reconciledFrom,
        checks: checks.length,
        preparations: preparations.length,
        pullRequests: links.map((l) => l.url),
      };
    });
}
export function groupRecord(store: Store, board: Scope, id: unknown, current = false) {
  const group = typeof id === "string" && store.get<Group>(reviewGroupPrefix(board) + id);
  if (!group) throw new Error("Choose a publication group from this workspace.");
  if (current && group.head !== board.head)
    throw new Error("The integrated workspace changed. Plan and check this selection again.");
  return group;
}
function updateGroup(store: Store, board: Scope, id: string, change: (group: Group) => void) {
  return store.transaction(() => {
    const group = groupRecord(store, board, id);
    change(group);
    store.set(reviewGroupPrefix(board) + id, group);
    return group;
  });
}

export function publicationGroupBase(board: Board, assignments: readonly string[]) {
  const integrated = board.assignments.filter((task) => task.status === "integrated");
  return assignments.length === integrated.length && integrated.every((task) => assignments.includes(task.id))
    ? board.exportBase ?? board.initialSnapshot!
    : board.initialSnapshot!;
}

export function planGroups(
  store: Store,
  board: Board,
  selection: unknown,
  runId: string,
  together?: unknown,
  reason?: unknown,
  preview = false,
) {
  const initial = board.initialSnapshot;
  if (!initial) throw new Error("Choose a managed workspace.");
  const byId = new Map(board.assignments.map((a) => [a.id, a]));
  const ordered: Assignment[] = [];
  for (let cursor = board.head; cursor !== initial;) {
    const snapshot = snapshotRecord(store, cursor),
      task = byId.get(snapshot.reason);
    if (
      !snapshot.parent ||
      !task?.integrated ||
      task.status !== "integrated" ||
      (task.integrated.snapshot && task.integrated.snapshot !== cursor)
    )
      throw new Error(
        "Selection crosses a restore or unattributed snapshot. Fork this reviewed state as a new base before planning individual changes.",
      );
    ordered.push(task);
    cursor = snapshot.parent;
  }
  ordered.reverse();
  if (preview) ordered.push(...board.assignments.filter((t) => t.status === "ready"));
  const ids = selection ?? ordered.map((task) => task.id);
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.some((id) => typeof id !== "string" || !ordered.some((t) => t.id === id))
  )
    throw new Error("Select integrated assignment IDs for publication.");
  const dependencies = new Map<string, string[]>(),
    lastWriter = new Map<string, string>();
  for (const task of ordered) {
    const deps = new Set(task.dependsOn);
    for (const file of task.files) {
      const path = file.path.normalize("NFC").toLowerCase();
      const previous = lastWriter.get(path);
      if (previous) deps.add(previous);
      lastWriter.set(path, task.id);
    }
    dependencies.set(task.id, [...deps]);
  }
  const chosen = new Set<string>(ids);
  for (const id of chosen)
    for (const dep of dependencies.get(id) ?? []) {
      if (!dependencies.has(dep))
        throw new Error("Resolve dependency " + dep + (preview ? " before adding this change to the preview." : " before preparation."));
      chosen.add(dep);
    }
  // Connected components of the selected work. A declared stream shares one review purpose.
  const adjacent = new Map([...chosen].map((id) => [id, new Set<string>()]));
  const connect = (a: string, b: string) => {
    adjacent.get(a)!.add(b);
    adjacent.get(b)!.add(a);
  };
  if (together !== undefined) {
    if (
      !Array.isArray(together) ||
      new Set(together).size < 2 ||
      together.some((id) => !chosen.has(id)) ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 2000
    )
      throw new Error("Select assignments to review together and supply the shared review reason.");
    for (const id of together.slice(1)) connect(together[0], id);
  }
  const streams = new Map<string, string>();
  for (const id of chosen) {
    const stream = byId.get(id)!.stream;
    if (stream) {
      const peer = streams.get(stream);
      if (peer) connect(id, peer);
      streams.set(stream, id);
    }
    for (const dep of dependencies.get(id) ?? []) connect(id, dep);
  }
  const groups: Group[] = [];
  const seen = new Set<string>();
  for (const start of chosen) {
    if (seen.has(start)) continue;
    const component = new Set([start]);
    for (const id of component) {
      seen.add(id);
      for (const peer of adjacent.get(id)!) component.add(peer);
    }
    const tasks = ordered.filter((t) => component.has(t.id)),
      assignments = tasks.map((t) => t.id);
    const base = publicationGroupBase(board, assignments);
    const reviewReason =
      Array.isArray(together) && component.has(together[0]) ? String(reason).trim() : undefined;
    const id = createHash("sha256")
      .update(
        JSON.stringify([
          board.head,
          tasks.map((t) => [
            t.id,
            t.files.map((f) => [f.base, f.versions.at(-1)?.blob]),
            t.handedOff,
          ]),
          reviewReason,
          ...(base === initial ? [] : [base]),
        ]),
      )
      .digest("hex");
    let group = store.get<Group>(reviewGroupPrefix(board) + id);
    if (!group) {
      const files = new Map(snapshotRecord(store, initial).files.map((file) => [file.path, file]));
      for (const task of tasks)
        for (const file of task.files) {
          if ((files.get(file.path)?.blob ?? null) !== file.base)
            throw new Error("A selected base is missing for " + file.path);
          const last = file.versions.at(-1),
            blob = last ? last.blob : file.base;
          if (blob === null) files.delete(file.path);
          else files.set(file.path, { path: file.path, blob, mode: file.mode });
        }
      const snapshot = saveSnapshot(store, {
        parent: initial,
        reason: "Publication review",
        actor: board.owner,
        runId,
        files: [...files.values()],
      }, board);
      group = {
        id,
        head: board.head,
        base,
        snapshot,
        assignments,
        reviewReason,
        streams: [...new Set(tasks.map((t) => t.stream ?? t.id))],
        dependencies: Object.fromEntries(assignments.map((id) => [id, dependencies.get(id)!])),
        contributions: tasks.map(contribution),
        checks: [],
        preparations: [],
        links: [],
      };
      store.set(reviewGroupPrefix(board) + id, group);
    }
    groups.push(group);
  }
  return {
    groups: groups.map(({ id, base, assignments, streams, dependencies, snapshot, reviewReason }) => ({
      id,
      base,
      assignments,
      streams,
      dependencies,
      snapshot,
      reviewReason,
    })),
    includedDependencies: [...chosen].filter((id) => !ids.includes(id)),
  };
}
export function recordGroupCheck(
  store: Store,
  board: Scope,
  id: string,
  evidence: Evidence & { snapshot: string },
) {
  updateGroup(store, board, id, (group) => {
    if (evidence.snapshot !== group.snapshot)
      throw new Error("The check did not run on this exact group snapshot.");
    group.checks.push(evidence);
  });
}
export function reconcileGroup(
  store: Store, board: Board, source: Board, id: string, root: string, target: { commit: string; token: string },
  runId: string, resolutions: unknown, path: unknown, actor: string,
) {
  return store.transaction(() => {
    const original = groupRecord(store, source, id, true);
    if (!original.reconciledFrom && !original.assignments.every((id) =>
      source.assignments.some((task) => task.id === id && task.status === "integrated")))
      throw new Error("Integrate this exact group before reconciling it.");
    // Retrying a clean reconciliation is a receipt read, not another full-tree import.
    // A manual resolution always evaluates the conflict and its supplied bytes.
    const retryKey = resolutions === undefined && path === undefined
      ? "project-reconciled-review:" + createHash("sha256").update(JSON.stringify([
        reviewGroupPrefix(board), board.head, reviewGroupPrefix(source), id, original.snapshot, target.token,
      ])).digest("hex")
      : null;
    const previousId = retryKey && store.get<string>(retryKey);
    const previousReview = previousId && store.get<Group>(reviewGroupPrefix(board) + previousId);
    if (previousReview && previousReview.head === board.head &&
        previousReview.reconciledFrom?.group === id &&
        previousReview.reconciledFrom.workspace === source.checkout &&
        previousReview.reconciledFrom.token === target.token)
      return { status: "reconciled" as const, group: previousReview.id,
        snapshot: previousReview.snapshot, baseCommit: target.commit };
    const base = importCommit(store, root, target.commit, [], true);
    const { files, conflicts } = reconcileFiles(
      store, snapshotRecord(store, original.base).files, snapshotRecord(store, original.snapshot).files,
      base, resolutions, path,
    );
    if (conflicts.length) return { status: "conflict" as const, baseCommit: target.commit, conflicts };
    const previous = new Map(base.map((file) => [file.path, file]));
    if (base.length === files.length && files.every((file) =>
      previous.get(file.path)?.blob === file.blob && previous.get(file.path)?.mode === file.mode))
      return { status: "no-changes" as const, baseCommit: target.commit };
    const group = createHash("sha256").update(JSON.stringify([
      "reconciled", id, target.token, files,
    ])).digest("hex");
    let saved = store.get<Group>(reviewGroupPrefix(board) + group);
    if (!saved) {
      const newBase = saveSnapshot(store, {
        parent: null, reason: "Publication base from " + target.commit, actor,
        runId, files: base,
      }, board);
      const snapshot = saveSnapshot(store, {
        parent: newBase, reason: "Reconciled publication review", actor,
        runId, files,
      }, board);
      saved = {
        ...original, id: group, head: board.head, base: newBase, snapshot,
        contributions: original.contributions ??
          original.assignments.map((id) => contribution(source.assignments.find((task) => task.id === id)!)),
        reconciledFrom: { workspace: source.checkout, group: id, ...target },
        checks: [], preparations: [], links: [],
      };
      store.set(reviewGroupPrefix(board) + group, saved);
    }
    if (retryKey) store.set(retryKey, group);
    return {
      status: "reconciled" as const, group, snapshot: saved.snapshot, baseCommit: target.commit,
    };
  });
}
export function checkedGroup(store: Store, board: Board, id: unknown) {
  const group = groupRecord(store, board, id, true);
  if (!group.reconciledFrom &&
      !group.assignments.every((id) => board.assignments.some((a) => a.id === id && a.status === "integrated")))
    throw new Error("Integrate this exact group before preparing publication.");
  if (!group.reconciledFrom && group.base !== publicationGroupBase(board, group.assignments))
    throw new Error("The publication group has a different export base. Plan and check it again.");
  const latest = new Map(
    group.checks
      .filter((check) => check.snapshot === group.snapshot ||
        (!group.reconciledFrom && check.snapshot === undefined))
      .map((check) => [check.command, check]),
  );
  const evidence = [...latest.values()];
  if (!evidence.length || evidence.some((check) => !check.passed || check.exitCode !== 0))
    throw new Error("Run passing checks on this exact group before preparing it. Rerun any failed command exactly.");
  const checkBasis = createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
  return { ...group, checkBasis, exactCheckSnapshots: evidence.every((check) => check.snapshot === group.snapshot) };
}
export function recordGroupPreparation(
  store: Store,
  board: Scope,
  id: string,
  receipt: PreparedPublication,
) {
  updateGroup(store, board, id, (g) => g.preparations.push(receipt));
}

export function recordGroupPullRequest(store: Store, board: Scope, id: string, link: Link) {
  updateGroup(store, board, id, (group) => {
    const index = group.links.findIndex((item) => item.url === link.url);
    if (index < 0) group.links.push(link);
    else group.links[index] = link;
  });
}

export async function traceGroup(store: Store, board: Board, id: string) {
  const group = groupRecord(store, board, id);
  const observed: Link[] = [];
  for (const prep of group.preparations) {
    for (const pr of store.get("pull-request-cards", [])) {
      if (
        !prep.repository ||
        pr.source !== "github_live" ||
        pr.error ||
        pr.host !== "github.com" ||
        pr.repository.toLowerCase() !== prep.repository.toLowerCase() ||
        pr.headBranch !== prep.branch ||
        pr.baseBranch !== prep.baseBranch ||
        !pr.headCommit
      )
        continue;
      const prior = group.links.some(
        (link) => link.url === pr.url && link.commit === pr.headCommit,
      );
      if (!prior && !(await matchingPreparedCommit(prep, pr.headCommit))) continue;
      observed.push({
        url: pr.url,
        repository: pr.repository,
        number: pr.number,
        commit: pr.headCommit,
        mergeCommit: pr.state?.toLowerCase() === "merged" ? (pr.mergeCommit ?? null) : null,
        checkedAt: pr.checkedAt,
      });
    }
  }
  const saved = observed.length
    ? updateGroup(store, board, id, (g) => {
        for (const link of observed) {
          const index = g.links.findIndex((l) => l.url === link.url && l.commit === link.commit);
          if (index < 0) g.links.push(link);
        else if (g.links[index]!.checkedAt <= link.checkedAt)
          g.links[index] = { ...g.links[index], ...link };
        }
      })
    : group;
  const releases = store
    .get("release-events", [])
    .filter(
      (r) =>
        r.projectId === board.projectId &&
        r.status === "shipped" &&
        r.verification === "github_default_branch_and_package_version" &&
        saved.links.some(
          (pr) =>
            pr.mergeCommit &&
            r.repositoryUrl.toLowerCase() === "https://github.com/" + pr.repository.toLowerCase() &&
            (r.commit === pr.mergeCommit ||
              store
                .get("release-coverages", [])
                .some(
                  (c) =>
                    c.releaseId === r.id &&
                    c.projectId === board.projectId &&
                    c.environmentId === board.environmentId &&
                    c.verification === "accepted_result_and_shipped_commit_ancestry" &&
                    c.pullRequests.some((p) => p.url === pr.url && p.commit === pr.mergeCommit),
                )),
        ),
    );
  return {
    ...saved,
    contributions:
      saved.contributions ??
      saved.assignments.map((id) => contribution(board.assignments.find((a) => a.id === id)!)),
    releases: releases.map((r) => ({ id: r.id, version: r.version, commit: r.commit })),
  };
}
