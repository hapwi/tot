// Protocol fixture for host tests. Not packaged as a client.
import { terminalRunStatuses } from "../../src/shared/live-thread.ts";
import type { ChatMessage, Work } from "../../native-viewers/src/lib/api.ts";

import type {
  LiveRun,
  LiveReply,
  LiveActivity,
  ThreadFrame,
} from "../../src/shared/live-thread.ts";
export type {
  LiveRun,
  LiveReply,
  LiveActivity,
  ThreadFrame,
} from "../../src/shared/live-thread.ts";

/**
 * The in-flight turn, as T3's client keeps it: active runs, streaming replies and activity.
 * `acks` holds message ids a run has accepted, which retires the composer's send state.
 */
export type LiveThread = {
  ready: boolean;
  runs: LiveRun[];
  replies: LiveReply[];
  activity: LiveActivity[];
  acks: string[];
};
export const EMPTY_LIVE_THREAD: LiveThread = {
  ready: false,
  runs: [],
  replies: [],
  activity: [],
  acks: [],
};

const upsert = <T>(list: T[], item: T, same: (entry: T) => boolean) =>
  list.some(same) ? list.map((entry) => (same(entry) ? item : entry)) : [...list, item];
const ack = (acks: string[], id: string | null) =>
  !id || acks.includes(id) ? acks : [...acks.slice(-49), id];

export function applyThreadFrame(state: LiveThread, frame: ThreadFrame): LiveThread {
  switch (frame.type) {
    case "snapshot": {
      const rolledBack = new Set(
        frame.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
      );
      // Runs already under way when this view connected: shown, but never treated as a turn starting now.
      return {
        ready: frame.threadId !== null,
        runs: frame.runs
          .filter((run) => !terminalRunStatuses.has(run.status))
          .map((run) => ({ ...run, restored: true })),
        replies: rolledBack.size
          ? frame.replies.filter((reply) => !rolledBack.has(reply.runId))
          : frame.replies,
        activity: rolledBack.size
          ? frame.activity.filter((item) => !rolledBack.has(item.runId))
          : frame.activity,
        acks: frame.runs.reduce((acks, run) => ack(acks, run.userMessageId), [] as string[]),
      };
    }
    case "run": {
      const acks = ack(state.acks, frame.run.userMessageId);
      // A finished run's reply and activity stay until their durable copies arrive.
      const known = state.runs.find((run) => run.id === frame.run.id);
      const runs = terminalRunStatuses.has(frame.run.status)
        ? state.runs.filter((run) => run.id !== frame.run.id)
        : upsert(
            state.runs,
            known?.restored ? { ...frame.run, restored: true } : frame.run,
            (run) => run.id === frame.run.id,
          );
      if (frame.run.status === "rolled_back")
        return {
          ...state,
          runs,
          acks,
          replies: state.replies.filter((reply) => reply.runId !== frame.run.id),
          activity: state.activity.filter((item) => item.runId !== frame.run.id),
        };
      return { ...state, runs, acks };
    }
    case "user":
      return { ...state, acks: ack(state.acks, frame.id) };
    case "reply":
      return {
        ...state,
        replies: upsert(state.replies, frame.reply, (reply) => reply.id === frame.reply.id),
      };
    case "append": {
      const reply = state.replies.find((entry) => entry.id === frame.id);
      if (!reply || reply.text.length !== frame.base) return state;
      return {
        ...state,
        replies: state.replies.map((entry) =>
          entry === reply ? { ...reply, text: reply.text + frame.text } : entry,
        ),
      };
    }
    case "activity":
      return {
        ...state,
        activity: upsert(
          state.activity,
          frame.activity,
          (entry) => entry.itemId === frame.activity.itemId,
        ),
      };
  }
}

/** Drops live entries the durable state now holds, once their run has finished. `durableWork` must be unmerged service data. */
export function retireLiveThread(
  state: LiveThread,
  durable: ReadonlyMap<string, ChatMessage>,
  durableWork: readonly Work[],
): LiveThread {
  const active = new Set(state.runs.map((run) => run.id));
  const replies = state.replies.filter(
    (reply) => active.has(reply.runId) || !durable.has(reply.id),
  );
  const saved = state.activity.some((entry) => !active.has(entry.runId))
    ? new Set(durableWork.flatMap((work) => work.threadActivity?.map((item) => item.itemId) ?? []))
    : null;
  const activity = saved
    ? state.activity.filter((entry) => active.has(entry.runId) || !saved.has(entry.itemId))
    : state.activity;
  return replies.length === state.replies.length && activity.length === state.activity.length
    ? state
    : { ...state, replies, activity };
}

/** A live reply shown in the transcript until its durable message replaces it. */
export const liveReplyMessage = (reply: LiveReply): ChatMessage => ({
  id: reply.id,
  role: "assistant",
  text: reply.text,
  work_id: reply.workId,
  run_id: reply.runId,
  created_at: reply.createdAt,
  streaming: reply.streaming,
});
