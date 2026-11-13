import { createHash, randomUUID } from "node:crypto";
import type { Store } from "./store.ts";
import { isRecord } from "./shared/json.ts";
import type { HostAssignmentIntent, HostAssignmentReservation } from "./shared/host-links.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const ttl = 24 * 60 * 60 * 1000;
const id = (value: unknown, name: string) => {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value !== value.trim() ||
    Buffer.byteLength(value) > 200 ||
    value.includes("\r") ||
    value.includes("\n") ||
    value.includes("\0")
  )
    throw new Error(`Give an exact ${name} of 1–200 bytes.`);
  return value;
};
const fields = (value: unknown, names: string[], what: string) => {
  const allowed = new Set(names);
  if (
    !isRecord(value) ||
    Object.keys(value).length !== names.length ||
    Object.keys(value).some((key) => !allowed.has(key))
  )
    throw new Error(`Use the supported ${what} fields only.`);
  return value;
};
function intent(input: unknown): HostAssignmentIntent {
  const value = fields(
    input,
    [
      "taskId",
      "taskRevision",
      "projectId",
      "source",
      ...(isRecord(input) && input.scopeBasis !== undefined ? ["scopeBasis"] : []),
    ],
    "assignment",
  );
  const source = fields(
    value.source,
    ["hostId", "environmentId", "sessionId", "epoch", "workId", "runId"],
    "source identity",
  );
  if (!Number.isSafeInteger(value.taskRevision) || Number(value.taskRevision) < 0)
    throw new Error("Give the exact nonnegative canonical task revision.");
  if (
    value.scopeBasis !== undefined &&
    (typeof value.scopeBasis !== "string" || !/^[a-f0-9]{64}$/.test(value.scopeBasis))
  )
    throw new Error("Give the exact accepted task scope fingerprint.");
  return {
    taskId: id(value.taskId, "taskId"),
    taskRevision: value.taskRevision as number,
    ...(value.scopeBasis === undefined ? {} : { scopeBasis: value.scopeBasis as string }),
    projectId: id(value.projectId, "projectId"),
    source: {
      hostId: id(source.hostId, "source hostId"),
      environmentId: id(source.environmentId, "source environmentId"),
      sessionId: id(source.sessionId, "source sessionId"),
      epoch: id(source.epoch, "source epoch"),
      workId: id(source.workId, "source workId"),
      runId: id(source.runId, "source runId"),
    },
  };
}
type Saved = {
  actorId: string;
  fingerprint: string;
  reservation: HostAssignmentReservation;
  // These IDs belong to future native intake, never to a browser-provided command.
  nativeCommandId: string;
  nativeMessageId: string;
};

/** Allocate identity before execution. A reservation grants no execution or reporting authority. */
export class HostAssignments {
  readonly store: Store;
  constructor(store: Store) {
    this.store = store;
  }
  private prefix(actorId: string, environmentId: string) {
    return `host-assignment:${hash([id(actorId, "actorId"), id(environmentId, "environmentId")])}:`;
  }
  private key(actorId: string, environmentId: string, clientRequestId: unknown) {
    return `${this.prefix(actorId, environmentId)}${hash(id(clientRequestId, "clientRequestId"))}`;
  }
  reserve(
    actorId: string,
    environmentId: string,
    clientRequestId: unknown,
    input: unknown,
    at = Date.now(),
  ) {
    const value = intent(input);
    const key = this.key(actorId, environmentId, clientRequestId);
    const fingerprint = hash(value);
    return this.store.transaction(() => {
      const previous = this.store.get<Saved>(key);
      if (previous) {
        if (
          previous.actorId !== actorId ||
          previous.reservation.environmentId !== environmentId ||
          previous.fingerprint !== fingerprint
        )
          throw new Error(
            "That assignment request ID belongs to another task, revision or source. Preserve its reservation.",
          );
        if (previous.reservation.expiresAt <= at)
          throw new Error(
            "This unused reservation expired. Prepare a new request ID before any launch.",
          );
        return previous.reservation;
      }
      const prefix = this.prefix(actorId, environmentId);
      const count = this.store.db
        .prepare(
          "SELECT count(*) AS count FROM settings WHERE key GLOB ? AND json_extract(value,'$.reservation.expiresAt') > ?",
        )
        .get(`${prefix}*`, at) as { count: number };
      if (count.count >= 128)
        throw new Error(
          "This paired host has too many unused assignment reservations. Reuse its existing receipts or let them expire.",
        );
      const assignmentId = randomUUID();
      const reservation: HostAssignmentReservation = {
        ...value,
        id: assignmentId,
        threadId: `tot-worker:${assignmentId}`,
        environmentId,
        state: "reserved",
        createdAt: at,
        expiresAt: at + ttl,
      };
      this.store.set(key, {
        actorId,
        fingerprint,
        reservation,
        nativeCommandId: `tot-peer-create:${assignmentId}`,
        nativeMessageId: `tot-peer-input:${assignmentId}`,
      } satisfies Saved);
      return reservation;
    });
  }
  read(actorId: string, environmentId: string, clientRequestId: unknown, at = Date.now()) {
    const saved = this.store.get<Saved>(this.key(actorId, environmentId, clientRequestId));
    if (!saved || saved.actorId !== actorId || saved.reservation.environmentId !== environmentId)
      throw new Error("No assignment reservation belongs to this paired host and request.");
    if (saved.reservation.expiresAt <= at)
      throw new Error("This unused assignment reservation expired. No work was started by it.");
    return saved.reservation;
  }
}
