import type { Store } from "./store.ts";
import type { Pairing } from "./pairing.ts";
import type { NativePushSend, PushConfiguration } from "./native-push.ts";

/** The agent fields project grouping reads; inventory rows and saved paused runs both fit. */
export type ActivityAgent = {
  threadId: string;
  parentThreadId?: string | null;
  title?: string | null;
  status: string;
  projectId?: string | null;
  environmentId?: string | null;
  runId?: string | null;
  startedAt?: string | null;
  requestedAt?: string | null;
  resumable?: boolean;
  stopMode?: string;
  ownedByTot?: boolean;
  attention?: string | null;
};
type Agent = ActivityAgent;
export type LiveActivityStatus = "working" | "question" | "approval" | "paused" | "finished";
/** ActivityKit content-state; field names and types match the iPhone's Codable struct. */
export type LiveActivityContent = {
  title: string;
  status: LiveActivityStatus;
  count: number;
  startedAt: number;
};
/**
 * One host agent inventory reading. Only a successful refresh is evidence: environments it could
 * not read, projects whose listing failed and paused runs it could not verify are unknown, not gone.
 */
export type LiveActivityInventory = {
  agents: readonly Agent[];
  environments: readonly { environmentId: string | null }[];
  errors: readonly { projectId?: string; environmentId?: string | null }[];
  unverified: readonly {
    environmentId: string | null;
    threadId: string;
    projectId: string | null;
  }[];
};
type Row = {
  activity_id: string;
  device_id: string;
  token: string;
  project_key: string;
  created_at: number;
  content: string | null;
  absent_since: number;
  absent_count: number;
  attempts: number;
  attempted_at: number;
  sent_at: number;
  ended_at: number;
};

const activeStates = new Set(["pending", "queued", "preparing", "starting", "running", "waiting"]);
/** Absence must hold across this many available readings spanning at least this long. */
const ABSENT_READINGS = 2;
const ABSENT_MS = 10_000;
/** The iPhone's own values: finished activities linger 10 minutes; content goes stale after 15. */
const DISMISS_AFTER_S = 10 * 60;
const STALE_AFTER_S = 15 * 60;
/** Refresh unchanged content before it goes stale, as the iPhone does when it is awake. */
const STALE_REFRESH_MS = 10 * 60_000;
/** ActivityKit ends an activity after 8 hours and removes it from the Lock Screen 4 hours later. */
const ACTIVITY_LIFETIME_MS = 12 * 60 * 60_000;
const ENDED_RETENTION_MS = 24 * 60 * 60_000;

/** The same keys and filter as the iPhone's `ProjectActivity.groups`. */
export function projectActivityKey(agent: Pick<Agent, "projectId" | "environmentId" | "threadId">) {
  return agent.projectId
    ? `project:${agent.environmentId ?? ""}:${agent.projectId}`
    : `thread:${agent.environmentId ?? ""}\u0000${agent.threadId}`;
}
/** A persona and its delegated work have their own activity in Tot. Keep them out of project totals. */
export function projectWorkers(
  agents: readonly ActivityAgent[],
  environment: string | undefined,
  personaThreads: readonly string[],
) {
  if (!environment || !personaThreads.length) return agents;
  const children = new Map<string, string[]>();
  for (const agent of agents) {
    if (agent.environmentId !== environment || !agent.parentThreadId) continue;
    const siblings = children.get(agent.parentThreadId);
    if (siblings) siblings.push(agent.threadId);
    else children.set(agent.parentThreadId, [agent.threadId]);
  }
  const skip = new Set(personaThreads);
  for (const thread of skip) for (const child of children.get(thread) ?? []) skip.add(child);
  return agents.filter((agent) => agent.environmentId !== environment || !skip.has(agent.threadId));
}
export function projectActivityGroups(agents: readonly Agent[]) {
  const groups = new Map<string, Agent[]>();
  for (const agent of agents) {
    if (agent.ownedByTot !== true) continue;
    if (!agent.runId && agent.status !== "preparing" && agent.status !== "starting") continue;
    if (!activeStates.has(agent.status) && !(agent.resumable === true && agent.stopMode !== "stop"))
      continue;
    const key = projectActivityKey(agent);
    groups.set(key, [...(groups.get(key) ?? []), agent]);
  }
  return groups;
}
function keyScope(key: string) {
  if (key.startsWith("project:")) {
    const rest = key.slice("project:".length),
      split = rest.indexOf(":");
    return split < 0
      ? null
      : { environmentId: rest.slice(0, split), projectId: rest.slice(split + 1), threadId: null };
  }
  if (key.startsWith("thread:")) {
    const rest = key.slice("thread:".length),
      split = rest.indexOf("\u0000");
    return split < 0
      ? null
      : { environmentId: rest.slice(0, split), projectId: null, threadId: rest.slice(split + 1) };
  }
  return null;
}
/** Whether this reading can say anything about the key; an unreadable scope holds the activity. */
function readable(key: string, inventory: LiveActivityInventory) {
  const scope = keyScope(key);
  if (!scope) return false;
  const environment = (id: string | null | undefined) => (id ?? "") === scope.environmentId;
  if (!inventory.environments.some((entry) => environment(entry.environmentId))) return false;
  if (
    inventory.errors.some(
      (error) =>
        (error.environmentId != null && environment(error.environmentId)) ||
        // Per-project listing failures do not name their environment; hold every match.
        (error.environmentId == null && (!error.projectId || error.projectId === scope.projectId)),
    )
  )
    return false;
  return !inventory.unverified.some(
    (entry) =>
      environment(entry.environmentId) &&
      (scope.projectId ? entry.projectId === scope.projectId : entry.threadId === scope.threadId),
  );
}
let graphemes: Intl.Segmenter | undefined;
/** Swift's `prefix` counts characters, not UTF-16 units. */
function prefix(text: string, length: number) {
  let result = "",
    count = 0;
  for (const { segment } of (graphemes ??= new Intl.Segmenter()).segment(text)) {
    if (count++ === length) break;
    result += segment;
  }
  return result;
}
/** Exactly what the iPhone shows for a group, so a host push never fights its local state. */
export function liveActivityContent(
  agents: readonly Agent[],
  previous: LiveActivityContent | null,
  fallbackStartedAt: number,
): LiveActivityContent {
  // TotStore orders agents by (startedAt ?? "", environmentId + NUL + threadId) in code-unit order.
  const order = (agent: Agent) => [
    agent.startedAt ?? "",
    `${agent.environmentId ?? ""}\u0000${agent.threadId}`,
  ];
  const ordered = [...agents].sort((a, b) => {
    const [x, y] = [order(a), order(b)];
    return x[0] !== y[0] ? (x[0] < y[0] ? -1 : 1) : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0;
  });
  const status: LiveActivityStatus = agents.some((agent) => agent.attention === "approval")
    ? "approval"
    : agents.some((agent) => agent.attention === "question")
      ? "question"
      : agents.some((agent) => activeStates.has(agent.status))
        ? "working"
        : "paused";
  const lead =
    (status === "approval" || status === "question"
      ? ordered.find((agent) => agent.attention === status)
      : undefined) ?? ordered[0];
  const started = Date.parse(lead?.startedAt ?? "");
  return {
    title: prefix(lead?.title ?? "", 120),
    status,
    count: agents.length,
    startedAt: Number.isFinite(started)
      ? started / 1000
      : (previous?.startedAt ?? fallbackStartedAt / 1000),
  };
}

/**
 * Host side of iPhone project Live Activities. The iPhone starts each activity locally and registers
 * its ActivityKit push token; the host follows the matching project group through its own agent
 * inventory, sends only changed content, and ends an activity only on confirmed absence.
 */
export class LiveActivities {
  private store: Store;
  private pairing: Pick<Pairing, "devices" | "active">;
  private configuration: () => PushConfiguration | null;
  private send: NativePushSend;
  private now: () => number;
  private running: Promise<void> | null = null;
  constructor(
    store: Store,
    pairing: Pick<Pairing, "devices" | "active">,
    configuration: () => PushConfiguration | null,
    send: NativePushSend,
    now = Date.now,
  ) {
    this.store = store;
    this.pairing = pairing;
    this.configuration = configuration;
    this.send = send;
    this.now = now;
    store.db.exec(`CREATE TABLE IF NOT EXISTS native_live_activities (
      activity_id TEXT PRIMARY KEY, device_id TEXT NOT NULL, token TEXT NOT NULL, project_key TEXT NOT NULL,
      created_at INTEGER NOT NULL, content TEXT, absent_since INTEGER NOT NULL DEFAULT 0,
      absent_count INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
      attempted_at INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL DEFAULT 0,
      ended_at INTEGER NOT NULL DEFAULT 0)`);
  }

  private activeDevice(deviceId: string | undefined): deviceId is string {
    return (
      !!deviceId &&
      this.pairing.active(this.pairing.devices().find((device) => device.deviceId === deviceId))
    );
  }

  /** Open activities of currently paired devices; a revoked device's rows are removed outright. */
  private rows(): Row[] {
    const rows = this.store.db
      .prepare("SELECT * FROM native_live_activities WHERE ended_at=0")
      .all() as Row[];
    return rows.filter((row) => {
      if (this.activeDevice(row.device_id)) return true;
      this.store.db
        .prepare("DELETE FROM native_live_activities WHERE device_id=?")
        .run(row.device_id);
      return false;
    });
  }

  /** Whether the host needs inventory readings even with no app connected. */
  tracking() {
    return this.configuration() !== null && this.rows().length > 0;
  }

  register(
    deviceId: string | undefined,
    input: { token?: unknown; projectKey?: unknown; activityId?: unknown; ended?: unknown },
  ) {
    if (!this.activeDevice(deviceId))
      throw new Error("Pair this device before tracking Live Activities.");
    if (typeof input.activityId !== "string" || !/^[\w.:-]{1,128}$/.test(input.activityId))
      throw new Error("A valid Live Activity id is required.");
    const existing = this.store.db
      .prepare("SELECT device_id,ended_at FROM native_live_activities WHERE activity_id=?")
      .get(input.activityId) as Pick<Row, "device_id" | "ended_at"> | undefined;
    if (existing && existing.device_id !== deviceId)
      throw new Error("A valid Live Activity id is required.");
    // The iPhone ended or dismissed it locally: stop all work for it.
    if (input.ended === true) {
      this.store.db
        .prepare("UPDATE native_live_activities SET ended_at=? WHERE activity_id=? AND ended_at=0")
        .run(this.now(), input.activityId);
      return { tracked: false, ended: true };
    }
    if (!this.configuration()) throw new Error("Apple push is not configured on this Tot host.");
    if (typeof input.token !== "string" || !/^[a-f0-9]{32,512}$/i.test(input.token))
      throw new Error("A valid Live Activity push token is required.");
    if (
      typeof input.projectKey !== "string" ||
      input.projectKey.length > 512 ||
      !keyScope(input.projectKey)
    )
      throw new Error("A valid project key is required.");
    // An ended activity stays ended; a re-registration never revives it.
    if (existing?.ended_at) return { tracked: false, ended: true };
    this.store.db
      .prepare(`INSERT INTO native_live_activities (activity_id,device_id,token,project_key,created_at)
        VALUES (?,?,?,?,?) ON CONFLICT(activity_id) DO UPDATE SET token=excluded.token,
        attempts=CASE WHEN token=excluded.token THEN attempts ELSE 0 END,
        attempted_at=CASE WHEN token=excluded.token THEN attempted_at ELSE 0 END`)
      .run(input.activityId, deviceId, input.token.toLowerCase(), input.projectKey, this.now());
    return { tracked: true, ended: false };
  }

  /** Applies one successful inventory reading. Concurrent calls share the running pass. */
  reconcile(inventory: LiveActivityInventory) {
    if (this.running) return this.running;
    this.running = this.apply(inventory).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async apply(inventory: LiveActivityInventory) {
    const configuration = this.configuration();
    this.store.db
      .prepare("DELETE FROM native_live_activities WHERE ended_at>0 AND ended_at<?")
      .run(this.now() - ENDED_RETENTION_MS);
    // Past ActivityKit's own limit the iPhone has removed it; stop tracking without a push.
    this.store.db
      .prepare("UPDATE native_live_activities SET ended_at=? WHERE ended_at=0 AND created_at<?")
      .run(this.now(), this.now() - ACTIVITY_LIFETIME_MS);
    if (!configuration) return;
    const groups = projectActivityGroups(inventory.agents);
    for (const row of this.rows()) {
      const previous = row.content ? (JSON.parse(row.content) as LiveActivityContent) : null;
      const group = groups.get(row.project_key);
      let content: LiveActivityContent;
      let end = false;
      if (group) {
        if (row.absent_count) this.update(row, "absent_since=0,absent_count=0");
        content = liveActivityContent(group, previous, row.created_at);
        if (
          previous &&
          JSON.stringify(previous) === JSON.stringify(content) &&
          this.now() - row.sent_at < STALE_REFRESH_MS
        )
          continue;
      } else if (!readable(row.project_key, inventory)) {
        // Unknown is not finished: hold, and restart the absence count once readings return.
        if (row.absent_count) this.update(row, "absent_since=0,absent_count=0");
        continue;
      } else {
        const since = row.absent_since || this.now(),
          count = row.absent_count + 1;
        if (count < ABSENT_READINGS || this.now() - since < ABSENT_MS) {
          this.update(row, "absent_since=?,absent_count=?", since, count);
          continue;
        }
        end = true;
        content = {
          title: previous?.title ?? "",
          status: "finished",
          count: 0,
          startedAt: previous?.startedAt ?? row.created_at / 1000,
        };
      }
      if (
        row.attempts &&
        this.now() - row.attempted_at < Math.min(300_000, 10_000 * 2 ** (row.attempts - 1))
      )
        continue;
      const seconds = Math.floor(this.now() / 1000);
      const payload = JSON.stringify({
        aps: {
          timestamp: seconds,
          event: end ? "end" : "update",
          "content-state": content,
          ...(end
            ? { "dismissal-date": seconds + DISMISS_AFTER_S }
            : {
                "stale-date": seconds + STALE_AFTER_S,
                "relevance-score":
                  content.status === "question" || content.status === "approval" ? 1 : 0.5,
              }),
        },
      });
      let code: number | null = null;
      try {
        // Each activity's result is stored before the next push; one device's failure stays local.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        code = await this.send(row.token, payload, configuration, {
          pushType: "liveactivity",
          topic: `${configuration.topic}.push-type.liveactivity`,
          // Status changes and endings are user-visible moments; counts and titles can wait.
          priority:
            end || (previous ? previous.status !== content.status : content.status !== "working")
              ? 10
              : 5,
        });
      } catch {
        /* Unknown delivery: the unchanged stored content makes the next reading retry it. */
      }
      if (code === 200) {
        this.update(
          row,
          `content=?,attempts=0,sent_at=?${end ? ",ended_at=?" : ""}`,
          JSON.stringify(content),
          this.now(),
          ...(end ? [this.now()] : []),
        );
      } else if (code === 410 || code === 400) {
        // An expired or invalid activity token: nothing more can reach this activity.
        this.update(row, "ended_at=?", this.now());
      } else {
        // Unknown, throttled, provider or server failures retry the same change with backoff.
        this.update(row, "attempts=attempts+1,attempted_at=?", this.now());
      }
    }
  }

  private update(row: Row, assignments: string, ...values: (string | number)[]) {
    this.store.db
      .prepare(`UPDATE native_live_activities SET ${assignments} WHERE activity_id=? AND token=?`)
      .run(...values, row.activity_id, row.token);
  }
}
