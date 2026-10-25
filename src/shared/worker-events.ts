import type { PendingInput } from "../../web/src/lib/api.ts";
export interface WorkerUpdate {
  kind: string;
  state: string;
  questions?: Pick<PendingInput, "key" | "requestId" | "schemaHash" | "questions">[];
  itemId?: string;
  reason?: string;
  wakeKind?: string;
  guidance?: string;
  /** A worker's own typed report, kept bounded; descriptive only. */
  reportKind?: string;
  receiptId?: string;
  text?: string;
}
export interface TerminalReport {
  environmentId: string;
  threadId: string;
  runId: string;
  itemId: string;
  status: string;
  text: string;
  textHash: string;
  length: number;
  truncated: boolean;
  capturedAt: string;
}
/** Where a search for a run's final message stands, so a long thread resumes instead of giving up. */
export interface TerminalScan {
  end: number;
  floor: number;
  scanned: number;
  complete: boolean;
}
export interface WorkerEvent {
  key: string;
  workId: string;
  environmentId: string;
  threadId: string;
  runId: string;
  status: string;
  observedAt?: string;
  sequence?: number;
  projectId?: string;
  update?: WorkerUpdate;
  reportKey?: `worker-report:${string}`;
  wakeKey?: `task-wake:${string}`;
  terminalRecheck?: boolean;
  /** A wake owned by the task and the verified Tot Chat session, with no worker. */
  taskOwned?: boolean;
  sessionId?: string;
  epoch?: string;
  deliveryAttempt?: number;
  reportOnly?: boolean;
  reportText?: string;
}
export interface WorkerWake extends Partial<WorkerEvent> {
  key: string;
  workId: string;
  phase: string;
  inputId?: string;
  event?: WorkerEvent;
  error?: string;
  nextAttemptAt?: string;
  attempts?: number;
  retryStartedAt?: string;
  exhaustedAt?: string;
  recoveryKind?: "budget" | "fact";
  failure?: "transient" | "historical" | "needs-user" | "exhausted";
  blockedBy?: string | null;
  blockedOn?: "grant" | "coordinator";
  attemptBase?: number;
  coalescedInto?: string;
}
