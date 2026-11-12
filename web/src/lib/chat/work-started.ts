// Adapted from T3 Code (MIT) deriveActiveWorkStartedAt and orchestrationV2RunWorkStartedAt.
// Copyright (c) 2026 T3 Tools Inc. See LICENSE.t3.

type RunTimes = {
  workStartedAt?: string | null;
  startedAt?: string | null;
  requestedAt?: string | null;
};

const valid = (value: string | null | undefined) =>
  value != null && Number.isFinite(Date.parse(value)) ? value : null;

/**
 * When Tot's current work began. A follow-up run that continues the same work (a worker result,
 * a finished background task, a restart) carries the original start in `workStartedAt`, so the
 * timer keeps counting instead of returning to zero. The local send time counts only until the
 * server reports a run.
 */
export function workStartedAt(run: RunTimes | null | undefined, sentAt?: string | null) {
  if (run) return valid(run.workStartedAt) ?? valid(run.startedAt) ?? valid(run.requestedAt);
  return valid(sentAt);
}

/** A shown start only moves earlier while the card stays up, so the timer never jumps back. */
export function steadyStart(shown: number | null, next: string | null | undefined) {
  const at = Date.parse(next ?? "");
  if (!Number.isFinite(at)) return shown;
  return shown === null || at < shown ? at : shown;
}
