import { createHash } from "node:crypto";
import type { Store } from "./store.ts";
import type { ReleaseEvent } from "../native-viewers/src/lib/api.ts";
import type { Settings } from "./shared/settings.ts";
import type { T3 } from "./t3.ts";

// A proposed delivery is never a verified release. Register its closing obligations
// before network verification so a recording failure cannot make them disappear.
export interface ShipmentCloseout {
  delivery: ReleaseEvent;
  source: { environmentId: string; threadId: string; runId: string; itemId: string };
  registeredAt: string;
  error?: string;
}
type Read = Pick<Store, "get">;

/** A settled follow-up may acknowledge cleanup after the exact shipment result.
 * Keep that result's identity, and require an unbroken successful native run history.
 */
export function completedShipmentRun(
  page: {
    thread?: { latestRunId?: string | null; settled?: boolean };
    recentRuns?: { runId: string; status: string; ordinal?: number }[];
  },
  runId: string,
) {
  const source = page.recentRuns?.find((run) => run.runId === runId);
  if (source?.status !== "completed") return false;
  if (page.thread?.latestRunId === runId) return true;
  const latest = page.recentRuns?.find((run) => run.runId === page.thread?.latestRunId);
  const sourceOrdinal = source.ordinal,
    latestOrdinal = latest?.ordinal;
  if (
    !page.thread?.settled ||
    typeof sourceOrdinal !== "number" ||
    typeof latestOrdinal !== "number" ||
    !Number.isSafeInteger(sourceOrdinal) ||
    !Number.isSafeInteger(latestOrdinal) ||
    sourceOrdinal < 1 ||
    latestOrdinal <= sourceOrdinal
  )
    return false;
  const following = (page.recentRuns ?? [])
    .filter(
      (run) =>
        typeof run.ordinal === "number" &&
        run.ordinal > sourceOrdinal &&
        run.ordinal <= latestOrdinal,
    )
    .sort((a, b) => a.ordinal! - b.ordinal!);
  return (
    following.length === latestOrdinal - sourceOrdinal &&
    following.every(
      (run, index) => run.status === "completed" && run.ordinal === sourceOrdinal + index + 1,
    )
  );
}

export function shipmentId(
  environmentId: string,
  projectId: string,
  repository: string,
  commit: string,
  version: string,
) {
  return `release:${createHash("sha256")
    .update(JSON.stringify([environmentId, projectId, repository.toLowerCase(), commit, version]))
    .digest("hex")
    .slice(0, 32)}`;
}
export function closeoutAttempt(store: Read, id: string) {
  return store.get("shipment-closeouts", []).find((entry) => entry.delivery.id === id);
}
// A corrected receipt for the same exact accepted run can repair tracking.
// Keep every attempt's cleanup inventory and identity; never infer a release.
function verifiedRelease(store: Read, id: string) {
  const attempt = closeoutAttempt(store, id);
  return store.get("release-events", []).find((release) => {
    const source = store.get(`release-source:${release.id}`);
    return (
      release.status === "shipped" &&
      source?.verification === "github_default_branch_and_package_version" &&
      (release.id === id ||
        (attempt &&
          release.workId === attempt.delivery.workId &&
          release.projectId === attempt.delivery.projectId &&
          source.environmentId === attempt.source.environmentId &&
          source.threadId === attempt.source.threadId &&
          source.runId === attempt.source.runId))
    );
  });
}
/** The connected project-worker client (this host's T3 or another computer's) for an environment. */
export function environmentClient<C extends Pick<T3, "connection" | "roles">>(
  t3: C,
  environmentId: string | null | undefined,
): C | T3 | null {
  if (!environmentId) return null;
  return t3.connection()?.environmentId === environmentId
    ? t3
    : (t3.roles?.workerEnvironmentClient(environmentId) ?? null);
}
/** Every project-worker environment currently connected, primary first. */
export function workerEnvironmentIds(t3: Pick<T3, "connection" | "roles">) {
  return [t3, ...(t3.roles?.remotes.values() ?? [])].flatMap((client) => {
    const id = client.connection()?.environmentId;
    return id ? [id] : [];
  });
}
export function closeoutSubjects(store: Read, environmentId?: string | readonly string[]) {
  const subjects = new Map(
    store
      .get("shipment-closeouts", [])
      .map((entry) => [
        entry.delivery.id,
        { ...(verifiedRelease(store, entry.delivery.id) ?? entry.delivery), id: entry.delivery.id },
      ]),
  );
  for (const release of store.get("release-events", [])) subjects.set(release.id, release);
  return [...subjects.values()].filter(
    (subject) =>
      !environmentId ||
      [environmentId].flat().includes(closeoutSource(store, subject.id)?.environmentId as string),
  );
}
export function closeoutSource(
  store: Read,
  id: string,
): Settings[`release-source:${string}`] | ShipmentCloseout["source"] | undefined {
  const verified = verifiedRelease(store, id);
  return (
    (verified && store.get(`release-source:${verified.id}`)) ??
    store.get(`release-source:${id}`) ??
    closeoutAttempt(store, id)?.source
  );
}
export function verifiedCloseoutDelivery(store: Read, id: string) {
  return !!verifiedRelease(store, id);
}
