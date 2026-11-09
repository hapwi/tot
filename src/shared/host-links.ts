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
  "projects",
  "threads",
  "thread",
  "questions",
  "question",
  "answer",
  "organize",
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
}
export const fleetChangesState = (operation: FleetOperation) =>
  operation === "answer" || operation === "organize";
