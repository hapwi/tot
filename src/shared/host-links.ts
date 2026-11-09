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
export const fleetOperations = [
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
export type FleetOperation = (typeof fleetOperations)[number];
export interface FleetRequest {
  operation: FleetOperation;
  environmentId?: string;
  threadId?: string;
  projectId?: string;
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
}
export const fleetChangesState = (operation: FleetOperation) =>
  operation === "answer" || operation === "organize" || operation === "respond";

/** Minimal project-thread observations, never a provider transcript or private coordinator shell. */
export type FleetWatchThread = import("../chat/thread-watches.ts").WatchThread;
export type FleetWatchEvent = { environmentId: string; sequence: number } & (
  | { kind: "snapshot-start" | "snapshot-end" | "cursor" }
  | { kind: "snapshot-part"; threads: FleetWatchThread[]; archived: boolean }
  | { kind: "thread"; thread: FleetWatchThread; archived: boolean }
);
