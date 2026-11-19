import type { ChatMessage, Work } from "../api.ts";
import { messageHasContent } from "../thread-presentation.ts";

function dayLabel(value: string) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
}

export type Row =
  | { kind: "day"; key: string; label: string }
  /** `messageId` is the group's first message; `updateIds` lists every message of a grouped response. Content is read by id. */
  | {
      kind: "message";
      key: string;
      messageId: string;
      updateIds?: readonly string[];
      showRequest: boolean;
      user: boolean;
      bucket: number;
    }
  | { kind: "activity"; key: string }
  | { kind: "work-log"; key: string; workId: string };

type Entry = {
  key: string;
  order: number;
  messages: ChatMessage[];
  activityWorkId?: string;
  activityAt?: number;
};
const time = (value?: string | null) => {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : undefined;
};

// One response group per durable request (work_id), across worker returns and coordinator runs.
// Its children keep chronological order; the group sits at its final response event once T3 work
// actually finished, otherwise at its first reply. Polls and streaming never move it. Keys are stable
// so LegendList keeps measured sizes, and day markers follow the presented order.
// A user message sent during a run (a steer) splits that run's replies around it, as the server's turn
// items order them: the reply cut short before the steer stays above it, the rest follows it.
export function buildRows(messages: ChatMessage[], works: Work[]): Row[] {
  const entries: Entry[] = [];
  const groups = new Map<string, Entry>();
  // Live and late-durable rows arrive after the window; chronology, not arrival, orders them.
  const ordered = messages
    .filter(messageHasContent)
    .map((message, index) => ({ message, index, at: time(message.created_at) ?? Infinity }))
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map((item) => item.message);
  let userSince = new Set<Entry>();
  ordered.forEach((message, order) => {
    if (message.role !== "assistant" || !message.work_id) {
      entries.push({ key: `message:${message.id}`, order, messages: [message] });
      if (message.role === "user") userSince = new Set(groups.values());
      return;
    }
    const key = `response:${message.work_id}`;
    let group = groups.get(key);
    const steered =
      group &&
      userSince.has(group) &&
      Boolean(message.run_id) &&
      group.messages.at(-1)?.run_id === message.run_id;
    if (!group || steered) {
      group = { key: group ? `${key}:${message.id}` : key, order, messages: [] };
      groups.set(key, group);
      entries.push(group);
    }
    group.messages.push(message);
    userSince.delete(group);
  });
  const visibleRequests = new Set(ordered.map((message) => message.work_id ?? message.id));
  for (const work of works)
    if (
      visibleRequests.has(work.id) &&
      (work.threadActivity?.length || work.error) &&
      !groups.has(`response:${work.id}`)
    ) {
      entries.push({
        key: `response:${work.id}`,
        order: ordered.length + entries.length,
        messages: [],
        activityWorkId: work.id,
        activityAt: time(work.threadActivity?.[0]?.createdAt ?? work.updated_at),
      });
    }
  const position = (entry: Entry) =>
    Math.max(
      -Infinity,
      ...entry.messages.map((message) => time(message.response_event_at) ?? -Infinity),
    ) as number;
  const messageAt = (entry: Entry) => {
    const final = position(entry);
    return Number.isFinite(final) ? final : (time(entry.messages[0].created_at) ?? 0);
  };
  const at = (entry: Entry) => (entry.activityWorkId ? (entry.activityAt ?? 0) : messageAt(entry));
  entries.sort((a, b) => at(a) - at(b) || a.order - b.order);

  const rows: Row[] = [];
  let previousDay: string | undefined;
  let previous: Entry | undefined;
  for (const entry of entries) {
    const day = new Date(at(entry)).toDateString();
    if (day !== previousDay)
      rows.push({
        kind: "day",
        key: `day:${day}`,
        label: dayLabel(new Date(at(entry)).toISOString()),
      });
    previousDay = day;
    const before = previous;
    previous = entry;
    if (entry.activityWorkId) {
      rows.push({ kind: "work-log", key: entry.key, workId: entry.activityWorkId });
      continue;
    }
    const [message] = entry.messages;
    const grouped = message.role === "assistant" && Boolean(message.work_id);
    // The request is referenced only when it is not the row directly above the response.
    const showRequest = Boolean(grouped && before?.messages[0]?.id !== message.work_id);
    // LegendList averages unmeasured sizes per type: doubling-length buckets keep one long or streaming reply from skewing the rest.
    const length = entry.messages.reduce((total, item) => total + item.text.length, 0);
    rows.push({
      kind: "message",
      key: entry.key,
      messageId: message.id,
      updateIds: grouped ? entry.messages.map((item) => item.id) : undefined,
      showRequest,
      user: message.role === "user",
      bucket: Math.max(0, Math.floor(Math.log2(length / 1000))),
    });
  }
  return rows;
}
