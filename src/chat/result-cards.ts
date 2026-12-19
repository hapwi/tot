import type { T3 } from "../t3.ts";
import type { McpResult } from "../shared/worker-mcp.ts";
import type { Settings } from "../shared/settings.ts";
import { isRecord } from "../shared/json.ts";
import { associatePullRequest, pullRequestIdentity, nativePrReference } from "../pull-requests.ts";
import { releaseEvents } from "../releases.ts";
import type { Store } from "../store.ts";

export function displayResultCards<P extends { id: string }, R extends { id: string }>(
  store: Store,
  workId: string,
  pullRequests: P[],
  releases: R[],
) {
  const previous = store.get(`chat-card-display:${workId}`, {
    workId,
    pullRequests: [],
    releases: [],
  });
  const result = {
    workId,
    pullRequests: [...new Set([...previous.pullRequests, ...pullRequests.map((pr) => pr.id)])],
    releases: [...new Set([...previous.releases, ...releases.map((release) => release.id)])],
  };
  store.set(`chat-card-display:${workId}`, result);
  return { displayed: pullRequests.length + releases.length, pullRequests, releases };
}

export function rememberNativePullRequests(
  store: Store,
  worker: Pick<T3, "connection">,
  workId: string,
  threadId: string | undefined,
  result: McpResult,
) {
  const snapshot: unknown =
    result.structuredContent ??
    result.content
      ?.filter((item) => item.type === "text")
      .map((item) => {
        try {
          return JSON.parse(item.text ?? "") as unknown;
        } catch {
          return null;
        }
      })
      .find(Boolean);
  if (result.isError || !threadId || !isRecord(snapshot) || !Array.isArray(snapshot.pullRequests))
    return;
  rememberWorkerPullRequests(store, {
    workId, threadId, environmentId: worker.connection()?.environmentId,
  }, snapshot.pullRequests);
}

/** Record an accepted link without turning a later read or an unverified URL into ownership. */
export function rememberWorkerPullRequests(
  store: Store,
  owner: { workId: string; environmentId?: string; threadId: string; projectId?: string },
  references: readonly unknown[],
) {
  const { workId, threadId, environmentId } = owner;
  const cards = [...store.get("pull-request-cards", [])];
  let changed = false;
  for (const value of references) {
    let pr;
    try {
      pr = nativePrReference(value);
    } catch {
      continue;
    }
    if (pr.source === "stack-dismissed") continue;
    const id = pullRequestIdentity(pr);
    const previous = cards.find((card) => card.id === id);
    const card: Settings["pull-request-cards"][number] = {
      // A link receipt is identity evidence. Keep richer details and their observation time.
      ...(previous?.source === "github_live" ? previous : { ...previous, ...pr }),
      source: previous?.source ?? "t3_snapshot",
      checkedAt: previous?.checkedAt ?? new Date().toISOString(),
      id,
      workId: previous?.workId ?? workId,
      linkedThreadId: threadId,
      linkedEnvironmentId: environmentId,
      associations: associatePullRequest(previous, owner),
    };
    changed = true;
    const index = cards.findIndex((item) => item.id === id);
    if (index < 0) cards.push(card);
    else cards[index] = card;
  }
  if (changed) store.set("pull-request-cards", cards);
}

/** Present only recorded references and verified shipment receipts; never infer a shipment. */
export function showResultCards(
  store: Store,
  worker: Pick<T3, "connection">,
  workId: string,
  {
    kind = "all",
    assignmentWorkId,
    url,
  }: { kind?: string; assignmentWorkId?: string; url?: string } = {},
) {
  const environmentId = worker.connection()?.environmentId;
  const pullRequests =
    kind === "shipment"
      ? []
      : store
          .get("pull-request-cards", [])
          .filter(
            (pr) =>
              (pr.associations?.length ? pr.associations.some(link =>
                (!environmentId || link.environmentId === environmentId) &&
                (!assignmentWorkId || link.workId === assignmentWorkId)) :
                (!environmentId || pr.linkedEnvironmentId === environmentId) &&
                (!assignmentWorkId || pr.workId === assignmentWorkId)) &&
              (!url || pr.url === url),
          )
          .slice(-5);
  const releases =
    kind === "pullRequest"
      ? []
      : releaseEvents(store, environmentId)
          .filter(
            (release) =>
              release.status === "shipped" &&
              (!assignmentWorkId || release.workId === assignmentWorkId),
          )
          .slice(-5);
  return displayResultCards(store, workId, pullRequests, releases);
}

export function resultCardDisplays(store: Store) {
  return store.db
    .prepare(
      "SELECT key FROM settings WHERE key LIKE 'chat-card-display:%' ORDER BY rowid DESC LIMIT 100",
    )
    .all()
    .flatMap((row) => {
      if (typeof row.key !== "string" || !row.key.startsWith("chat-card-display:")) return [];
      const value = store.get(row.key as `chat-card-display:${string}`);
      return value ? [value] : [];
    });
}
