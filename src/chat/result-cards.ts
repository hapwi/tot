import { pullRequestIdentity } from "../pull-requests.ts";
import { releaseEvents } from "../releases.ts";
import type { Store } from "../store.ts";

export function displayResultCards(store: Store, workId, pullRequests, releases) {
  const previous = store.get(`chat-card-display:${workId}`, { pullRequests: [], releases: [] });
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
  worker,
  workId: string,
  threadId: string | undefined,
  result,
) {
  const snapshot =
    result.structuredContent ??
    result.content
      ?.filter((item: { type: string }) => item.type === "text")
      .map((item: { text: string }) => {
        try {
          return JSON.parse(item.text);
        } catch {
          return null;
        }
      })
      .find(Boolean);
  if (result.isError || !threadId || !Array.isArray(snapshot?.pullRequests)) return;
  const cards = [...store.get("pull-request-cards", [])];
  for (const pr of snapshot.pullRequests) {
    let id;
    try {
      id = pullRequestIdentity(pr);
    } catch {
      continue;
    }
    const previous = cards.find((card) => card.id === id);
    const card = {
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
  worker,
  workId: string,
  { kind = "all", assignmentWorkId, url } = {},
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
      "SELECT value FROM settings WHERE key LIKE 'chat-card-display:%' ORDER BY rowid DESC LIMIT 100",
    )
    .all()
    .map((row: { value: string }) => JSON.parse(row.value));
}
