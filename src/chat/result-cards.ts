import type { T3 } from "../t3.ts";
import type { McpResult } from "../shared/worker-mcp.ts";
import type { Settings } from "../shared/settings.ts";
import { isRecord } from "../shared/json.ts";
import { pullRequestIdentity, nativePrReference } from "../pull-requests.ts";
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
  const cards = [...store.get("pull-request-cards", [])];
  for (const value of snapshot.pullRequests) {
    let pr;
    try {
      pr = nativePrReference(value);
    } catch {
      continue;
    }
    const id = pullRequestIdentity(pr);
    const previous = cards.find((card) => card.id === id);
    const card: Settings["pull-request-cards"][number] = {
      ...previous,
      ...pr,
      id,
      workId: previous?.workId ?? workId,
      linkedThreadId: threadId,
      linkedEnvironmentId: worker.connection()?.environmentId,
      checkedAt: new Date().toISOString(),
      source: "t3_snapshot",
      checks: null,
      review: null,
      mergeState: null,
    };
    const index = cards.findIndex((item) => item.id === id);
    if (index < 0) cards.push(card);
    else cards[index] = card;
  }
  store.set("pull-request-cards", cards);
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
              (!environmentId || pr.linkedEnvironmentId === environmentId) &&
              (!assignmentWorkId || pr.workId === assignmentWorkId) &&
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
