import { isRecord } from "./shared/json.ts";
import type { PullRequest } from "../native-viewers/src/lib/api.ts";
import type { Settings } from "./shared/settings.ts";
import type { T3ToolOutput } from "./shared/t3-contracts.ts";
export type PrReference = Pick<PullRequest, "url" | "host" | "repository" | "number"> &
  Partial<Pick<PullRequest, "title" | "state" | "isDraft" | "headBranch" | "baseBranch">> &
  Record<string, unknown>;
import type { T3 } from "./t3.ts";
import { sourceClient, workerClient, isTotSource } from "./connections.ts";
import { explicitTasks, isExplicitLink, type UnassignedPullRequest } from "./task-pull-requests.ts";
// Adapted from T3 ThreadStatusIndicators' host/repository/number identity and
// list_thread_pull_requests snapshots. Tot persists references, never T3 state.
// Adapted from T3 ThreadStatusIndicators' host/repository/number identity and
// list_thread_pull_requests snapshots. Tot persists references, never T3 state.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Store } from "./store.ts";
import type { WorkRow } from "./shared/records.ts";
const execute = promisify(execFile);

export function pullRequestIdentity(pr: unknown) {
  if (
    !isRecord(pr) ||
    typeof pr.url !== "string" ||
    typeof pr.host !== "string" ||
    typeof pr.number !== "number"
  )
    throw new Error("Invalid T3 pull request reference.");
  const url = new URL(pr.url);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    typeof pr.repository !== "string" ||
    !Number.isSafeInteger(pr.number) ||
    pr.number < 1 ||
    pr.host?.toLowerCase() !== url.host.toLowerCase()
  )
    throw new Error("Invalid T3 pull request reference.");
  const host =
    url.hostname === "cursor.com" && url.pathname.startsWith("/codebase/")
      ? "origin.cursor.com"
      : url.host.toLowerCase();
  return `${host}/${pr.repository.toLowerCase()}#${pr.number}`;
}
type Card = Settings["pull-request-cards"][number];
type Association = NonNullable<Card["associations"]>[number];

/** Old cards recorded a single thread. Preserve its identity when a second request links the PR. */
export function pullRequestAssociations(card: Card | undefined): Association[] {
  if (card?.associations?.length) return [...card.associations];
  return card?.linkedThreadId ? [{ workId: card.workId, threadId: card.linkedThreadId,
    environmentId: card.linkedEnvironmentId }] : [];
}

/** One PR may serve several requests. The last observed thread is not necessarily the first owner. */
export function associatePullRequest(previous: Card | undefined, next: Association) {
  const links = pullRequestAssociations(previous);
  const index = links.findIndex(link => link.environmentId === next.environmentId &&
    link.threadId === next.threadId && link.workId === next.workId);
  if (index === -1) links.push(next);
  else links[index] = { ...links[index]!, ...next };
  return links;
}

export function nativePrReference(value: unknown): PrReference {
  pullRequestIdentity(value);
  if (!isRecord(value)) throw new Error("Invalid T3 pull request reference.");
  for (const key of ["title", "state", "headBranch", "baseBranch"])
    if (value[key] != null && typeof value[key] !== "string")
      throw new Error("Invalid T3 pull request metadata.");
  if (value.isDraft != null && typeof value.isDraft !== "boolean")
    throw new Error("Invalid T3 pull request metadata.");
  return value as PrReference;
}
export function githubSnapshot(value: unknown): Partial<PullRequest> {
  if (!isRecord(value)) throw new Error("GitHub returned invalid pull request metadata.");
  const checks = Array.isArray(value.statusCheckRollup)
    ? value.statusCheckRollup.filter(isRecord)
    : null;
  return {
    title: typeof value.title === "string" ? value.title : undefined,
    state: typeof value.state === "string" ? value.state.toLowerCase() : undefined,
    isDraft: typeof value.isDraft === "boolean" ? value.isDraft : null,
    headBranch: typeof value.headRefName === "string" ? value.headRefName : null,
    baseBranch: typeof value.baseRefName === "string" ? value.baseRefName : null,
    headCommit:
      typeof value.headRefOid === "string" && /^[a-f0-9]{40}$/.test(value.headRefOid)
        ? value.headRefOid
        : null,
    mergeCommit:
      isRecord(value.mergeCommit) &&
      typeof value.mergeCommit.oid === "string" &&
      /^[a-f0-9]{40}$/.test(value.mergeCommit.oid)
        ? value.mergeCommit.oid
        : null,
    checks: checks
      ? {
          total: checks.length,
          passed: checks.filter(
            (check) =>
              ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(String(check.conclusion)) ||
              check.state === "SUCCESS",
          ).length,
          failed: checks.filter(
            (check) =>
              [
                "FAILURE",
                "TIMED_OUT",
                "CANCELLED",
                "ACTION_REQUIRED",
                "STARTUP_FAILURE",
                "ERROR",
              ].includes(String(check.conclusion)) ||
              ["FAILURE", "ERROR"].includes(String(check.state)),
          ).length,
          pending: checks.filter((check) =>
            ["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED"].includes(
              String(check.status ?? check.state),
            ),
          ).length,
        }
      : null,
    review: (typeof value.reviewDecision === "string" && value.reviewDecision) || null,
    mergeState: (typeof value.mergeStateStatus === "string" && value.mergeStateStatus) || null,
  };
}
// When each task's pull requests were last checked. A throttle, not state: keeping it in memory
// means a check never counts as a data change that wakes the task list and recovery jobs.
const checkedAt = new WeakMap<object, Map<string, number>>();
const checks = (store: object) => {
  let map = checkedAt.get(store);
  if (!map) checkedAt.set(store, (map = new Map()));
  return map;
};
/** The next sync for this task checks its pull requests at once. */
export function forgetPullRequestCheck(store: object, workId: string) {
  checks(store).delete(workId);
}
export async function syncPullRequests(
  store: Store,
  t3: T3,
  work: WorkRow,
  {
    readGithub,
    readTotThread,
  }: {
    readGithub?: (
      pr: T3ToolOutput<"list_thread_pull_requests">["pullRequests"][number],
    ) => Promise<unknown>;
    /** Tot Chat's own thread, read through its backend. Only the supported link list, never a watch. */
    readTotThread?: (
      threadId: string,
    ) => Promise<T3ToolOutput<"list_thread_pull_requests">["pullRequests"]>;
  } = {},
) {
  const now = Date.now();
  if (now - (checks(store).get(work.id) ?? 0) < 30000) return false;
  checks(store).set(work.id, now);
  const source = store.get(`work-source:${work.id}`);
  const threads: {
    threadId: string;
    environmentId: string | undefined;
    /** Every task shares this thread, so a link on it names no task by itself. */
    shared?: boolean;
    list: () => Promise<{
      pullRequests?: T3ToolOutput<"list_thread_pull_requests">["pullRequests"];
    }>;
  }[] = [
    ...(isTotSource(source)
      ? source.threadId && source.environmentId && readTotThread
        ? [
            {
              threadId: source.threadId,
              environmentId: source.environmentId,
              shared: true,
              list: async () => ({ pullRequests: await readTotThread(source.threadId!) }),
            },
          ]
        : []
      : typeof work.thread_id === "string"
        ? (() => {
            const client = sourceClient(store, t3, work);
            return [
              {
                threadId: work.thread_id,
                environmentId: client.connection()?.environmentId,
                list: () => client.call("list_thread_pull_requests", { threadId: work.thread_id! }),
              },
            ];
          })()
        : []),
    ...store.get(`workers:${work.id}`, []).flatMap((worker) => {
      // A worker on another computer is read through that computer's own connection. One that
      // is not connected right now is skipped, leaving its saved references as they were.
      let route;
      try {
        route = workerClient(store, t3, work.id, worker);
      } catch {
        return [];
      }
      const { client, environmentId } = route;
      return typeof worker.threadId === "string"
        ? [
            {
              threadId: worker.threadId,
              environmentId,
              list: () => client.call("list_thread_pull_requests", { threadId: worker.threadId }),
            },
          ]
        : [];
    }),
  ];
  const observations: {
    id: string;
    pr: T3ToolOutput<"list_thread_pull_requests">["pullRequests"][number];
    threadId: string;
    environmentId?: string;
    shared?: boolean;
    live?: Partial<PullRequest> | null;
  }[] = [];
  const unassigned = new Map<string, UnassignedPullRequest>();
  let sharedRead = false;
  for (const { threadId, environmentId, shared, list } of threads) {
    let linked;
    try {
      // eslint-disable-next-line react-doctor/async-await-in-loop -- bound the number of simultaneous provider reads
      linked = await list();
    } catch {
      continue;
    } // Unsupported grants leave existing references intact.
    if (shared && Array.isArray(linked.pullRequests)) sharedRead = true;
    for (const pr of linked.pullRequests ?? []) {
      if (pr.source === "stack-dismissed") continue;
      let id: string;
      try {
        id = pullRequestIdentity(pr);
      } catch {
        continue;
      }
      if (shared) {
        if (!explicitTasks(store, id).length)
          unassigned.set(id, {
            id,
            url: pr.url,
            repository: pr.repository,
            number: pr.number,
            title: pr.title ?? null,
            state: pr.state ?? null,
            observedAt: new Date(now).toISOString(),
          });
        // Only an explicit link ties this pull request to this task.
        if (!isExplicitLink(store, id, work.id)) continue;
      }
      let live: Partial<PullRequest> | null | undefined;
      if (pr.host.toLowerCase() === "github.com") {
        try {
          const read =
            readGithub ??
            (async () =>
              JSON.parse(
                (
                  await execute(
                    "gh",
                    [
                      "pr",
                      "view",
                      String(pr.number),
                      "--repo",
                      pr.repository,
                      "--json",
                      "title,state,isDraft,headRefName,headRefOid,mergeCommit,baseRefName,statusCheckRollup,reviewDecision,mergeStateStatus,url",
                    ],
                    { timeout: 10000, maxBuffer: 500000 },
                  )
                ).stdout,
              ));
          // eslint-disable-next-line react-doctor/async-await-in-loop -- bound forge reads per request
          const fresh: unknown = await read(pr);
          if (!isRecord(fresh) || fresh.url !== pr.url)
            throw new Error("GitHub returned a different PR.");
          live = githubSnapshot(fresh);
        } catch {
          live = null;
        }
      }
      observations.push({ id, pr, shared, threadId, environmentId, live });
    }
  }

  // Reads can overlap another worker linking a PR. Merge into the current cards only
  // after the final await, and never restore a shared-thread link removed during a read.
  const saved = store.get("pull-request-cards", []);
  const cards = [...saved];
  for (const { id, pr, shared, threadId, environmentId, live } of observations) {
    if (shared && !isExplicitLink(store, id, work.id)) continue;
    const previous = cards.find((card: { id: string }) => card.id === id);
    if (previous?.host === "origin.cursor.com" && pr.host === "cursor.com") continue;
    const associations = associatePullRequest(previous, {
      workId: work.id, threadId, environmentId,
      projectId: store.get(`workers:${work.id}`, []).find(worker =>
        worker.threadId === threadId && worker.environmentId === environmentId)?.projectId ?? work.project_id,
    });
    // Like T3's PR watcher, retain known mergeability while the forge recomputes it.
    const mergeState =
      pr.mergeability === "conflicting"
        ? "DIRTY"
        : pr.mergeability === "mergeable"
          ? "CLEAN"
          : null;
    let card: Settings["pull-request-cards"][number] = {
      ...previous,
      ...pr,
      id,
      workId: previous?.workId ?? work.id,
      linkedThreadId: threadId,
      linkedEnvironmentId: environmentId,
      associations,
      checkedAt: new Date(now).toISOString(),
      source: "t3_snapshot",
      checks: null,
      review: null,
      mergeState:
        pr.state === "open"
          ? (mergeState ?? (previous?.state === "open" ? previous.mergeState : null))
          : null,
    };
    if (previous?.source === "github_live" && Date.parse(previous.checkedAt) > now) {
      card = { ...previous, associations };
    } else if (live) {
      if (live.state === "open" && (!live.mergeState || live.mergeState === "UNKNOWN"))
        live.mergeState = card.mergeState;
      card = { ...card, ...live, source: "github_live", error: undefined };
    } else if (live === null) {
      card.error = "Live GitHub status unavailable; showing T3’s last known snapshot.";
    }
    // A re-read that found nothing new keeps the saved card; its read time refreshes every 10 minutes.
    if (
      previous &&
      now - Date.parse(previous.checkedAt ?? "") < 600000 &&
      JSON.stringify({ ...card, checkedAt: null }) ===
        JSON.stringify({ ...previous, checkedAt: null })
    )
      continue;
    const index = cards.findIndex((card: { id: string }) => card.id === id);
    if (index < 0) cards.push(card);
    else cards[index] = card;
  }
  const changed = JSON.stringify(cards) !== JSON.stringify(saved);
  if (changed) store.set("pull-request-cards", cards);
  if (sharedRead) store.set("unassigned-pull-requests",
    [...unassigned.values()].filter(pr => !explicitTasks(store, pr.id).length));
  return changed;
}
