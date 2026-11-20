import { createHash, createHmac, randomBytes } from "node:crypto";
import { HANDOFF_FIELDS } from "./worker-handoff.ts";
import { localWorkerConnection } from "./provider/host-source.ts";
import { workerEnvironment, projectAuthorized } from "./connections.ts";
import type { Store } from "./store.ts";
import type { WorkerRecord } from "./shared/settings.ts";

export interface WorkerCapability {
  workId: string;
  projectId: string;
  environmentId: string;
  epoch: number;
  issuedAt: string;
}
const LIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const CAPABILITY_LENGTH = 43;
const CAPABILITY = new RegExp(`^totcap_[\\w-]{${CAPABILITY_LENGTH}}$`);
const canonical = (store: Pick<Store, "get">, id: string) => store.get(`work-goal:${id}`) ?? id;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

function secret(store: Store) {
  let key = store.get<string>("worker-capability-secret");
  if (!key) store.set("worker-capability-secret", (key = randomBytes(32).toString("base64url")));
  return key;
}

/**
 * A credential for exactly one dispatched brief of one accepted assignment in one project and
 * environment. `scope` is that brief's own identity (its coordinator turn and content), so a later
 * brief to the same assignment gets a different capability, while preparing the same brief again
 * gets the same one. It names no thread: it works only for the worker that accepted the very brief
 * that carries it, and only for the run that acceptance created. Tot keeps only its hash.
 */
export function mintWorkerCapability(
  store: Store,
  input: { workId: string; projectId: string; environmentId: string; scope: string },
) {
  const workId = canonical(store, input.workId);
  const epoch = store.get<number>(`worker-capability-epoch:${workId}`, 0) ?? 0;
  const token = `totcap_${createHmac("sha256", secret(store))
    .update(JSON.stringify([workId, input.projectId, input.environmentId, epoch, input.scope]))
    .digest("base64url")}`;
  const key = `worker-capability:${digest(token)}` as const;
  if (!store.get(key))
    store.set(key, {
      workId,
      projectId: input.projectId,
      environmentId: input.environmentId,
      epoch,
      issuedAt: new Date().toISOString(),
    });
  return token;
}
/** Refuses every capability already minted for this assignment; the next brief mints a new one. */
export function revokeWorkerCapabilities(store: Store, workId: string) {
  const id = canonical(store, workId);
  store.set(
    `worker-capability-epoch:${id}`,
    (store.get<number>(`worker-capability-epoch:${id}`, 0) ?? 0) + 1,
  );
}

/**
 * The accepted live worker a capability may act as, or an error naming why not. A capability for
 * worker A names no thread of worker B, and a stop, replacement, finished scope or changed project
 * ends it without any separate revocation step.
 */
export function workerForCapability(
  store: Store,
  environmentId: string | string[] | undefined,
  token: unknown,
  threadId?: unknown,
): { capability: WorkerCapability; worker: WorkerRecord; workId: string; rowId: string } {
  const refused = (reason: string) => new Error(`This capability cannot act here: ${reason}`);
  if (
    typeof token !== "string" ||
    !token.startsWith("totcap_") ||
    (threadId !== undefined && typeof threadId !== "string")
  )
    throw refused("name your capability and, if supplied, your own threadId.");
  // Every capability is an HMAC-SHA256 in base64url, so a damaged copy is told apart from a revoked
  // one and the worker can correct it, while Tot still accepts only the exact issued value.
  if (!CAPABILITY.test(token))
    throw refused(
      `this value is not a complete capability. A capability is totcap_ followed by ${CAPABILITY_LENGTH} letters, digits, - or _; this one has ${token.length - "totcap_".length}. Copy it character for character from your latest brief and send the same report again.`,
    );
  const capability = store.get<WorkerCapability>(`worker-capability:${digest(token)}`);
  if (
    !capability ||
    capability.epoch !== (store.get<number>(`worker-capability-epoch:${capability.workId}`, 0) ?? 0)
  )
    throw refused(
      "it was not issued or has been revoked. Compare it character for character with the capability in your latest brief; if it differs, send the same report again with that exact value.",
    );
  if (!environmentId || ![environmentId].flat().includes(capability.environmentId))
    throw refused("it belongs to another T3 environment.");
  if (!projectAuthorized(store, capability.projectId, capability.environmentId))
    throw refused("its project is no longer authorized.");
  const goal = store.get(`goal:${capability.workId}`);
  if (goal?.projectId && goal.projectId !== capability.projectId)
    throw refused("the task's project changed.");
  const status = store.get<{ status?: string }>(`task-lifecycle:${capability.workId}`)?.status;
  if (["done", "shipped", "superseded"].includes(status ?? ""))
    throw refused("the task is finished.");
  for (const work of store.all("work")) {
    if (canonical(store, work.id) !== capability.workId) continue;
    if (
      store.get(`stop:${work.id}`) ||
      ["cancelled", "interrupted", "rolled_back"].includes(work.status)
    )
      throw refused("the task was stopped.");
  }
  // The brief's capability identifies its accepted run. Discover it from Tot's receipts,
  // using exactly the same checks as an explicit ID, without another app's thread-list tool.
  if (threadId === undefined) {
    const ids = new Set(
      store
        .all("work")
        .filter((work) => canonical(store, work.id) === capability.workId)
        .flatMap((work) => store.get(`workers:${work.id}`, []))
        .filter(
          (worker) =>
            worker.environmentId === capability.environmentId &&
            worker.projectId === capability.projectId,
        )
        .map((worker) => worker.threadId),
    );
    const matches = [];
    for (const id of ids) {
      try {
        matches.push(workerForCapability(store, environmentId, token, id));
      } catch {
        /* A different brief, stopped run or replacement is never a candidate. */
      }
    }
    if (matches.length !== 1)
      throw refused("no unique accepted live worker matches this capability.");
    return matches[0];
  }
  for (const work of store.all("work")) {
    if (canonical(store, work.id) !== capability.workId) continue;
    if (workerEnvironment(store, work.id) !== capability.environmentId) continue;
    const worker = store
      .get(`workers:${work.id}`, [])
      .find(
        (saved) =>
          saved.threadId === threadId &&
          saved.environmentId === capability.environmentId &&
          saved.projectId === capability.projectId,
      );
    if (!worker) continue;
    if (store.get(`stopped-run:${worker.runId}`)) throw refused("that run was stopped.");
    if (!LIVE.has(worker.status)) throw refused("that worker is not running.");
    // Only the accepted brief and its verified update or explicit Play receipts retain reporting authority.
    const receipt = worker.routingReceipt?.startsWith("native-mcp:")
      ? store.get(worker.routingReceipt as `native-mcp:${string}`)
      : worker.routingReceipt?.startsWith("project-route:")
        ? store.get(worker.routingReceipt as `project-route:${string}`)
        : null;
    const acceptedRun = receipt?.accepted?.runId;
    let currentRun = acceptedRun;
    for (let step = 0; currentRun && currentRun !== worker.runId && step < 50; step++) {
      const resumed = store.get(`resume-run:${currentRun}`);
      if (
        resumed?.environmentId === capability.environmentId &&
        resumed.threadId === threadId &&
        resumed.accepted?.threadId === threadId &&
        resumed.accepted.runId !== currentRun
      ) {
        currentRun = resumed.accepted.runId;
        continue;
      }
      const link = worker.continuations?.find((link) => link.from === currentRun);
      if (!link) break;
      const native = store.get<{
        environmentId: string;
        threadId: string;
        from: string;
        to: string;
        itemId: string;
      }>(`native-update-continuation:${link.to}`);
      if (
        currentRun === link.from &&
        native?.environmentId === capability.environmentId &&
        native.threadId === threadId &&
        native.from === link.from &&
        native.to === link.to &&
        native.itemId === link.itemId &&
        !store.get(`stopped-run:${link.from}`) &&
        !store.get(`stopped-run:${link.to}`)
      )
        currentRun = link.to;
      else break;
    }
    if (
      receipt?.phase !== "accepted" ||
      !(
        receipt &&
        ("brief" in receipt
          ? receipt.brief?.message.includes(token)
          : receipt.reportingCapabilityHash === digest(token))
      ) ||
      receipt.accepted?.threadId !== threadId ||
      (acceptedRun ? currentRun !== worker.runId : Boolean(worker.previousRunId))
    )
      throw refused("it belongs to an earlier brief or run, not this worker's current one.");
    return { capability, worker, workId: capability.workId, rowId: work.id };
  }
  throw refused("that thread is not this assignment's accepted worker.");
}

export const nativeWorkerReporting =
  "Tot reads this worker's native completion and final reply. Put results, checks, unfinished work and any reporting error in your final message. Do not reuse reporting tools or endpoints from an earlier brief.";

export const hasSignedWorkerTools = (connection: unknown) =>
  localWorkerConnection(connection) && "owner" in connection && connection.owner === "tot";

/** A loopback gateway observation never establishes a channel on another machine. */
export function workerReportingChannels(store: Store, connection: unknown) {
  // Every provider session on the bundled backend receives the signed Tot project gateway.
  if (hasSignedWorkerTools(connection))
    return { mcp: true, url: null };
  const local = localWorkerConnection(connection);
  return {
    mcp: local && Boolean(store.get("worker-gateway-seen")),
    url: local ? workerReportUrl(store) : null,
  };
}

export const workerReportingRoute = (where: { mcp: boolean; url: string | null }) =>
  `${where.mcp ? ` Use Tot's tot_report and tot_proof tools (MCP server "tot").` : ""}${where.url ? ` ${where.mcp ? "Otherwise" : "Use"} POST JSON to ${where.url} with fields capability, kind and the report's fields (threadId is optional). A refused report returns HTTP 422 with JSON {"error"} naming what to fix; read that body (curl -f or --fail hides it).` : ""}`;

/** The brief's reporting step, restricted to channels on the worker's own host. */
export const workerReportingInstructions = (
  token: string,
  where: { mcp: boolean; url: string | null },
) =>
  `Report to Tot. Send short typed reports while you work with capability ${token}. Omit threadId unless it was supplied: Tot resolves your exact accepted thread and run from this capability. Do not call another app's thread-list tools or ask the user for internal IDs. Use kind "progress" for useful milestones, "needs-input" for a question only the user can answer, and "handoff-ready" before your final message with summary, changed files, checks, unfinished work and proof ids. Each returns a durable receipt and repeats safely. ${HANDOFF_FIELDS}${workerReportingRoute(where)} A report answers no pending request, grants no approval, lifts no hold or stop, and cannot complete the task. Copy the capability character for character; never retype it. If a report is refused, fix only what the error names and send it once more. If it still fails, do not loop on it: put the result and reporting error in your final message, quoting the error exactly. Tot also reads the native completion and final reply.\nHandoff JSON shape: ${JSON.stringify({ capability: token, kind: "handoff-ready", summary: "Replace with the actual result.", changedFiles: [], checks: [], unfinished: [], proof: [] })}`;

/** Where workers reach Tot's private transport right now, read from its own lifecycle record. */
export const workerReportUrl = (store: Store) => {
  const saved = store.get<{ phase?: string; reportUrl?: string | null }>("worker-transport");
  return saved?.phase === "listening" ? (saved.reportUrl ?? null) : null;
};
