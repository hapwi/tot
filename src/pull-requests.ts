import { isRecord } from "./shared/json.ts";
import type { PullRequest } from "../web/src/lib/api.ts";
import type { Settings } from "./shared/settings.ts";
import type { T3ToolOutput } from "./shared/t3-contracts.ts";
export type PrReference = Pick<PullRequest, "url" | "host" | "repository" | "number"> &
  Partial<Pick<PullRequest, "title" | "state" | "isDraft" | "headBranch" | "baseBranch">> &
  Record<string, unknown>;
import type { T3 } from "./t3.ts";
import { sourceClient, assertWorker, isTotSource } from "./connections.ts";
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
export async function syncPullRequests(
  store: Store,
  t3: T3,
  work: WorkRow,
  {
    readGithub,
  }: {
    readGithub?: (
      pr: T3ToolOutput<"list_thread_pull_requests">["pullRequests"][number],
    ) => Promise<unknown>;
  } = {},
) {
  const now = Date.now(),
    key = `pr-check:${work.id}` as const;
  if (now - store.get(key, 0) < 30000) return;
  store.set(key, now);
  const cards = store.get("pull-request-cards", []);
  const threads = [
    ...(isTotSource(store.get(`work-source:${work.id}`))
      ? []
      : [{ threadId: work.thread_id, client: sourceClient(store, t3, work) }]),
    ...store.get(`workers:${work.id}`, []).map((worker) => {
      assertWorker(store, t3, work.id, worker);
      return { threadId: worker.threadId, client: t3 };
    }),
  ].filter(
    (reference): reference is { threadId: string; client: T3 } =>
      typeof reference.threadId === "string",
  );
  // Cards are one shared array, and GitHub reads stay serial so a later card sees the earlier write.
  for (const { threadId, client } of threads) {
    let linked;
    try {
      // eslint-disable-next-line react-doctor/async-await-in-loop -- pull-request cards share one array across threads
      linked = await client.call("list_thread_pull_requests", { threadId });
    } catch {
      continue;
    } // Unsupported grants leave existing references intact.
    for (const pr of linked.pullRequests ?? []) {
      let id;
      try {
        id = pullRequestIdentity(pr);
      } catch {
        continue;
      }
      const previous = cards.find((card: { id: string }) => card.id === id);
      if (previous?.host === "origin.cursor.com" && pr.host === "cursor.com") continue;
      const associations = [
        ...new Map(
          [
            ...(previous?.associations ?? []),
            ...(previous?.linkedThreadId &&
            !previous.associations?.some(
              (link) =>
                link.threadId === previous.linkedThreadId &&
                link.workId === previous.workId &&
                link.environmentId === previous.linkedEnvironmentId,
            )
              ? [
                  {
                    workId: previous.workId,
                    threadId: previous.linkedThreadId,
                    environmentId: previous.linkedEnvironmentId,
                  },
                ]
              : []),
            {
              workId: work.id,
              threadId,
              environmentId: client.connection()?.environmentId,
              projectId:
                store.get(`workers:${work.id}`, []).find((worker) => worker.threadId === threadId)
                  ?.projectId ?? work.project_id,
            },
          ].map((link) => [JSON.stringify([link.environmentId, link.threadId, link.workId]), link]),
        ).values(),
      ];
      let card: Settings["pull-request-cards"][number] = {
        ...previous,
        ...pr,
        id,
        workId: previous?.workId ?? work.id,
        linkedThreadId: threadId,
        linkedEnvironmentId: client.connection()?.environmentId,
        associations,
        checkedAt: new Date(now).toISOString(),
        source: "t3_snapshot",
        checks: null,
        review: null,
        mergeState: null,
      };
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
                      "title,state,isDraft,headRefName,baseRefName,statusCheckRollup,reviewDecision,mergeStateStatus,url",
                    ],
                    { timeout: 10000, maxBuffer: 500000 },
                  )
                ).stdout,
              ));
          // eslint-disable-next-line react-doctor/async-await-in-loop -- each card updates the shared cards array before the next GitHub read
          const fresh: unknown = await read(pr);
          if (!isRecord(fresh) || fresh.url !== pr.url)
            throw new Error("GitHub returned a different PR.");
          card = { ...card, ...githubSnapshot(fresh), source: "github_live", error: undefined };
        } catch {
          card.error = "Live GitHub status unavailable; showing T3’s last known snapshot.";
        }
      }
      const index = cards.findIndex((card: { id: string }) => card.id === id);
      if (index < 0) cards.push(card);
      else cards[index] = card;
    }
  }
  store.set("pull-request-cards", cards);
}
