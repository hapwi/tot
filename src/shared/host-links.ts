export interface TotHostLink {
  id: string;
  instanceId: string;
  environmentId: string;
  endpoint: string;
  origin: string;
  label: string;
  deviceId: string;
  accessToken: string;
  scopes: string[];
  expiresAt: number | null;
}
export type TotHostLinkView = Omit<
  TotHostLink,
  "accessToken" | "deviceId" | "origin" | "scopes"
> & { control: boolean; available: boolean };
export const fleetControlOperations = [
  "capabilities",
  "projects",
  "threads",
  "thread",
  "questions",
  "question",
  "answer",
  "organize",
  "requests",
  "request",
  "respond",
] as const;
// Assignment transport is server-owned. It is not an alternative to canonical task intake.
export const fleetOperations = [
  ...fleetControlOperations,
  "reserve_assignment",
  "assignment_reservation",
  "project_overview",
] as const;
export type FleetOperation = (typeof fleetOperations)[number];
export interface FleetRequest {
  operation: FleetOperation;
  environmentId?: string;
  threadId?: string;
  projectId?: string;
  reportDay?: { date: string; timeZone: string };
  requestId?: string;
  schemaHash?: string;
  answers?: unknown;
  action?: string;
  snoozedUntil?: string;
  cursor?: number;
  clientRequestId?: string;
  callerMode?: string;
  providerId?: string;
  decision?: "accept" | "decline" | "cancel";
  assignment?: HostAssignmentIntent;
}
export interface HostAssignmentIntent {
  taskId: string;
  taskRevision: number;
  /** Exact accepted task scope. The numeric revision alone is not authority. */
  scopeBasis?: string;
  projectId: string;
  source: {
    hostId: string;
    environmentId: string;
    sessionId: string;
    epoch: string;
    workId: string;
    runId: string;
  };
}
export interface HostAssignmentReservation extends HostAssignmentIntent {
  id: string;
  threadId: string;
  environmentId: string;
  state: "reserved";
  createdAt: number;
  expiresAt: number;
}
export const fleetChangesState = (operation: FleetOperation) =>
  operation === "answer" ||
  operation === "organize" ||
  operation === "respond" ||
  operation === "reserve_assignment";

/** Minimal project-thread observations, never a provider transcript or private coordinator shell. */
export type FleetWatchThread = import("../chat/thread-watches.ts").WatchThread;
export type FleetWatchEvent = { environmentId: string; sequence: number } & (
  | { kind: "snapshot-start" | "snapshot-end" | "cursor" }
  | { kind: "snapshot-part"; threads: FleetWatchThread[]; archived: boolean }
  | { kind: "thread"; thread: FleetWatchThread; archived: boolean }
);
