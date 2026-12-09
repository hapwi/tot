import { describe, expect, it } from "@effect/vitest";

import {
  MAX_FAILURE_BACKOFF_MS,
  UNAVAILABLE_SYNC_MS,
  UNVIEWED_SYNC_MS,
  makeDefaultBranchSyncSchedule,
} from "./DefaultBranchSyncSchedule.ts";

describe("default branch sync schedule", () => {
  it("reads a new root at once, then unviewed roots on the slow cadence", () => {
    const schedule = makeDefaultBranchSyncSchedule();
    expect(schedule.due("/repo", 0, false)).toBe(true);
    schedule.record("/repo", 0, "current");
    expect(schedule.due("/repo", 30_000, false)).toBe(false);
    expect(schedule.due("/repo", UNVIEWED_SYNC_MS, false)).toBe(true);
  });

  it("keeps auto-pull roots on every tick", () => {
    const schedule = makeDefaultBranchSyncSchedule();
    schedule.record("/repo", 0, "behind");
    expect(schedule.due("/repo", 30_000, true)).toBe(true);
  });

  it("rarely rereads folders without a usable remote, even with auto-pull", () => {
    const schedule = makeDefaultBranchSyncSchedule();
    schedule.record("/folder", 0, "unavailable");
    expect(schedule.due("/folder", UNVIEWED_SYNC_MS, true)).toBe(false);
    expect(schedule.due("/folder", UNAVAILABLE_SYNC_MS, true)).toBe(true);
  });

  it("backs off repeated failures up to the cap and resets after a success", () => {
    const schedule = makeDefaultBranchSyncSchedule();
    schedule.record("/repo", 0, "failed");
    expect(schedule.due("/repo", UNVIEWED_SYNC_MS, false)).toBe(true);
    schedule.record("/repo", 0, "failed");
    expect(schedule.due("/repo", UNVIEWED_SYNC_MS, false)).toBe(false);
    expect(schedule.due("/repo", 2 * UNVIEWED_SYNC_MS, false)).toBe(true);
    for (let i = 0; i < 6; i++) schedule.record("/repo", 0, "failed");
    expect(schedule.due("/repo", MAX_FAILURE_BACKOFF_MS - 1, true)).toBe(false);
    expect(schedule.due("/repo", MAX_FAILURE_BACKOFF_MS, true)).toBe(true);
    schedule.record("/repo", 0, "current");
    expect(schedule.due("/repo", 30_000, true)).toBe(true);
  });
});
