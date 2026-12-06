import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Store } from "./store.ts";

export const ROUTINE_EVENTS = [
  "ci-failed",
  "review-changed",
  "conflict",
  "pr-state",
  "webhook",
] as const;
export type RoutineEventKind = (typeof ROUTINE_EVENTS)[number];
export type RoutineEvent = {
  id: string;
  kind: RoutineEventKind;
  repository: string;
  branch?: string;
  taskId?: string;
  project?: { projectId: string; environmentId: string };
  prUrl?: string;
  data?: unknown;
};
const hash = (value: string) => createHash("sha256").update(value).digest();
/** A webhook key is returned once to the settings UI, never in routine lists or agent context. */
export function rotateRoutineWebhook(store: Store, id: string) {
  const secret = randomBytes(32).toString("base64url");
  store.set(`routine-webhook:${id}`, hash(secret).toString("hex"));
  return { secret, path: `/hooks/routines/${encodeURIComponent(id)}` };
}
export function verifyRoutineWebhook(store: Store, id: string, authorization: string | undefined) {
  const saved = store.get<string>(`routine-webhook:${id}`);
  if (!saved || !authorization?.startsWith("Bearer ") || authorization.length > 200) return false;
  return timingSafeEqual(Buffer.from(saved, "hex"), hash(authorization.slice(7)));
}
