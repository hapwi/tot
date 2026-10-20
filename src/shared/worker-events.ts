import type { PendingInput } from "../../web/src/lib/api.ts";
export interface WorkerUpdate {
  kind: string;
  state: string;
  questions?: Pick<PendingInput, "key" | "requestId" | "schemaHash" | "questions">[];
  itemId?: string;
  reason?: string;
  wakeKind?: string;
  guidance?: string;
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
  coalescedInto?: string;
}
