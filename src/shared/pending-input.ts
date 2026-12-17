import type { PendingInput } from "../../native-viewers/src/lib/api.ts";
export type PendingInputRecord = Omit<PendingInput, "status"> & {
  status: "pending" | "unverified" | "answered" | "resolved";
  projectId?: string;
  nativeRunId?: string;
  sequence?: number;
  resolvedAt?: string;
};
export interface PendingAnswerAttempt {
  answers: Record<string, string | string[]>;
  schemaHash: string;
  status: string;
  sequence?: number;
  startedAt?: string;
  confirmedAt?: string;
  updatedAt?: string;
  error?: string;
}
export interface PendingAnswerInput {
  key: string;
  schemaHash: string;
  answers: unknown;
}
