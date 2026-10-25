export const RETRY_ATTEMPT_LIMIT = 10;
export const RETRY_AGE_LIMIT_MS = 30 * 60 * 1000;
export interface RetryState {
  attempts?: number;
  retryStartedAt?: string;
  exhaustedAt?: string;
}
/** Saved retry limits survive restarts. Success clears this window; explicit reconciliation resets it. */
export function retryFailure(saved: RetryState, now = Date.now()) {
  const attempts = (saved.attempts ?? 0) + 1;
  const start = Date.parse(saved.retryStartedAt ?? "");
  const startedAt = Number.isFinite(start) ? start : now;
  const exhausted =
    Boolean(saved.exhaustedAt) ||
    attempts >= RETRY_ATTEMPT_LIMIT ||
    now - startedAt >= RETRY_AGE_LIMIT_MS;
  return {
    attempts,
    retryStartedAt: new Date(startedAt).toISOString(),
    ...(exhausted ? { exhaustedAt: saved.exhaustedAt ?? new Date(now).toISOString() } : {}),
    exhausted,
  };
}
export const retryExhaustedMessage =
  "Saved work needs attention after repeated recovery failures. Resolve the connection or provider problem, then use Reconcile saved work. Holds and stops remain in place.";
