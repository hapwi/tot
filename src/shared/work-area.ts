import type { WorkAreaTarget } from "../../native-viewers/src/lib/work-area-client.ts";
export interface WorkAreaRecord {
  requestId: string;
  fingerprint: string;
  workId: string;
  sourceWorkId: string;
  coordinatorRunId: string;
  environmentId?: string;
  sourceEnvironmentId?: string;
  sourceSessionId?: string;
  sourceEpoch?: string;
  clientId: string;
  bootId: string;
  target: WorkAreaTarget;
  status: string;
  createdAt: string;
  expiresAt: number;
  observedAt?: string;
  error?: string | null;
  surfaceId?: string | null;
  tabId?: string | null;
}
export interface WorkClient {
  windowKey?: string;
  clientToken: string;
  clientId: string;
  bootId: string;
  device: string;
  environmentId?: string;
  registeredAt: number;
  nativePreview: boolean;
  sharedBrowser?: boolean;
  browserClientId?: string;
  pendingBrowserId?: string;
  visible: boolean;
  open: boolean;
  projectId: string | null;
  expiresAt: number;
}
export type WorkClientAccess = { device?: { deviceId?: string } | null };
