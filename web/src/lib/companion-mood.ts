import type { PendingInput, WorkSummaryItem } from "./api.ts";
import { taskWorking } from "./task-presentation.ts";

/** What the companion shows. Each mood follows evidence; none is chosen for decoration. */
export type CompanionMood = "idle" | "working" | "waiting" | "settled";

/**
 * A question, an approval gate or a decision on review-ready work waits on the user. A device
 * check or user test on review-ready work is offered, not blocking, so it does not count.
 */
export function needsUser(items: readonly WorkSummaryItem[], pending: readonly PendingInput[]) {
  return (
    pending.length > 0 ||
    items.some(
      (item) =>
        item.state === "needs-input" ||
        (item.state === "ready-to-test" && item.review?.kind === "decision"),
    )
  );
}

export const backgroundWorking = (items: readonly WorkSummaryItem[]) => items.some(taskWorking);

/** Tot's own reply leads; then a decision for the user; then work in the background. */
export function rawMood(input: {
  foreground: boolean;
  waiting: boolean;
  background: boolean;
}): Exclude<CompanionMood, "settled"> {
  if (input.foreground) return "working";
  if (input.waiting) return "waiting";
  return input.background ? "working" : "idle";
}

/**
 * How long a new mood must hold before it shows. Entering work waits out sub-second blips, and
 * leaving it bridges the gap between one run ending and the next starting.
 */
export function moodDelay(from: CompanionMood, to: CompanionMood) {
  if (to === "working") return from === "idle" ? 350 : 200;
  if (from === "working") return 900;
  return 250;
}

export const SETTLE_MS = 2400;
/** A settle waiting for Tot's report to finish is dropped if it would arrive this late. */
export const SETTLE_WINDOW_MS = 90_000;

/** New settled outcomes since the last observation; the first observation is only a baseline. */
export function newlySettled(previous: ReadonlySet<string> | null, next: readonly string[]) {
  return previous ? next.filter((signature) => !previous.has(signature)) : [];
}
