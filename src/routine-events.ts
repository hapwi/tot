import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Store } from "./store.ts";

export const ROUTINE_EVENTS = [
  "ci-failed",
  "review-changed",
  "conflict",
  "pr-state",
  "webhook",
  "github-push",
  "github-issues",
] as const;
export type GitHubRoutineEventKind = "github-push" | "github-issues";
export const isGitHubRoutineEvent = (kind: string): kind is GitHubRoutineEventKind =>
  kind === "github-push" || kind === "github-issues";
export const githubRoutineSecretKey = (id: string) => `routine-github-webhook:${id}`;
export const routineWebhookKey = (id: string) => `routine-webhook:${id}`;
export type RoutineEventKind = (typeof ROUTINE_EVENTS)[number] | "file-changed";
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
  store.set(routineWebhookKey(id), hash(secret).toString("hex"));
  return { secret, path: `/hooks/routines/${encodeURIComponent(id)}` };
}
export function rotateGitHubRoutineWebhook(store: Store, id: string) {
  const secret = randomBytes(32).toString("base64url");
  store.set(githubRoutineSecretKey(id), secret);
  return { secret, path: `/hooks/github/routines/${encodeURIComponent(id)}` };
}
export function verifyRoutineWebhook(store: Store, id: string, authorization: string | undefined) {
  const saved = store.get<string>(routineWebhookKey(id));
  if (!saved || !authorization?.startsWith("Bearer ") || authorization.length > 200) return false;
  return timingSafeEqual(Buffer.from(saved, "hex"), hash(authorization.slice(7)));
}
