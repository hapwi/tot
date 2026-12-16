import { ownerRequestId } from "./request-owner.ts";
import { projectRoutineScope } from "./chat/project-routines.ts";
import { NativePush } from "./native-push.ts";
import type { T3 } from "./t3.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import type { PairedDevice } from "./shared/pairing.ts";
import { isRecord, objectJson } from "./shared/json.ts";
type PushAccess = { device?: Pick<PairedDevice, "deviceId"> | null };
type Subscription = webpush.PushSubscription & { expirationTime: number | null };
type SubscriptionRow = {
  id: string;
  owner: string;
  origin: string;
  device_id: string | null;
  subscription: string;
  created_at: number;
};
type PushTarget = WorkerRecord & {
  workId: string;
  environmentId: string;
  projectId: string;
  runId: string;
};
type PushEvent = {
  id: string;
  kind: string;
  environmentId: string;
  threadId: string;
  runId?: string;
  workId?: string;
  requestKey?: string;
  /** Task events name no worker run; they carry their own text and are not tied to a live worker. */
  body?: string;
  title?: string;
  projectTitle?: string;
  routineRunId?: string;
  routineId?: string;
  occurredAt?: number;
};
// A device that reported it is looking at Tot this recently needs no notification.
const FOCUS_FRESH_MS = 45000;
type PushSend = (
  subscription: webpush.PushSubscription,
  payload: string,
  options: webpush.RequestOptions,
) => Promise<unknown>;
type VapidDetails = NonNullable<webpush.RequestOptions["vapidDetails"]>;
import { createECDH, createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import type * as webpush from "web-push";
const loadWebPush = () => createRequire(import.meta.url)("web-push") as typeof webpush;
import { workerEnvironment } from "./connections.ts";
import { environmentClient, workerEnvironmentIds } from "./shipment-closeout.ts";
import { taskResumeAuthorization, taskReview } from "./task-lifecycle.ts";
import { continuationGate } from "./autonomous-coordination.ts";
import { isExplicitLink } from "./task-pull-requests.ts";
import { brief, humanText } from "./work-labels.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pairing } from "./pairing.ts";
import type { PendingInputConnections } from "./pending-input.ts";
import type { Store } from "./store.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const terminal = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);
const copy: Record<string, string> = {
  "routine-succeeded": "Your routine finished. Open Tot to see the run.",
  "routine-failed": "Your routine couldn’t finish. Open Tot to review the run.",
  reply: "Tot has a reply. Open Tot to read it.",
  completed: "Project work finished. Open Tot to review the result.",
  failed: "Project work stopped with an error. Open Tot to review it.",
  question: "Project work needs your input. Open Tot to respond.",
  "budget-wait": "Work is paused for a usage limit. Open Tot to see when it resumes.",
  "needs-human": "Work needs something from you. Open Tot to take a look.",
  "pr-ready": "A pull request is ready for your review. Open Tot to look at it.",
};
const pushHosts = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);

export function checkedSubscription(input: unknown): Subscription {
  if (!isRecord(input) || typeof input.endpoint !== "string" || !isRecord(input.keys))
    throw new Error("Invalid push subscription.");
  const url = new URL(input.endpoint);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    url.href.length > 4096 ||
    !pushHosts.has(url.hostname)
  )
    throw new Error("Use a supported browser push subscription.");
  for (const [key, size] of [
    ["p256dh", 65],
    ["auth", 16],
  ] as const) {
    const value = input.keys?.[key];
    if (
      typeof value !== "string" ||
      !/^[\w-]+$/.test(value) ||
      Buffer.from(value, "base64url").length !== size
    )
      throw new Error("Invalid push subscription keys.");
  }
  const { p256dh, auth } = input.keys;
  if (typeof p256dh !== "string" || typeof auth !== "string")
    throw new Error("Invalid push subscription keys.");
  if (Buffer.from(p256dh, "base64url")[0] !== 4) throw new Error("Invalid push public key.");
  if (
    input.expirationTime != null &&
    (typeof input.expirationTime !== "number" ||
      !Number.isSafeInteger(input.expirationTime) ||
      input.expirationTime <= Date.now())
  )
    throw new Error("This push subscription expired. Enable notifications again.");
  return {
    endpoint: url.href,
    keys: { p256dh, auth },
    expirationTime: input.expirationTime ?? null,
  };
}

export class PushNotifications {
  store: Store;
  worker: Pick<T3, "connection" | "call" | "catalog" | "roles">;
  pendingInputs: Pick<PendingInputConnections, "view">;
  pairing: Pick<Pairing, "instanceId" | "devices" | "active">;
  send: PushSend;
  now: () => number;
  vapid: VapidDetails | null;
  enabled: boolean;
  native: NativePush;
  polling: Promise<void> | null = null;
  closed = false;
  coordinatorEvents: () => PushEvent[] = () => [];
  routineEvents: (since: number) => PushEvent[] = () => [];

  constructor(
    store: Store,
    worker: Pick<T3, "connection" | "call" | "catalog" | "roles">,
    pendingInputs: Pick<PendingInputConnections, "view">,
    pairing: Pick<Pairing, "instanceId" | "devices" | "active">,
    {
      env = process.env,
      send = (subscription, payload, options) =>
        loadWebPush().sendNotification(subscription, payload, options),
      now = Date.now,
    }: { env?: NodeJS.ProcessEnv; send?: PushSend; now?: () => number } = {},
  ) {
    this.native = new NativePush(store, pairing, env);
    this.store = store;
    this.worker = worker;
    this.pendingInputs = pendingInputs;
    this.pairing = pairing;
    this.send = send;
    this.now = now;
    this.vapid =
      env.TOT_PUSH_SUBJECT && env.TOT_PUSH_PUBLIC_KEY && env.TOT_PUSH_PRIVATE_KEY
        ? {
            subject: env.TOT_PUSH_SUBJECT,
            publicKey: env.TOT_PUSH_PUBLIC_KEY,
            privateKey: env.TOT_PUSH_PRIVATE_KEY,
          }
        : null;
    this.enabled = false;
    if (env.TOT_PUSH_ENABLED === "1" && this.vapid) {
      try {
        loadWebPush().getVapidHeaders(
          "https://web.push.apple.com",
          this.vapid.subject,
          this.vapid.publicKey,
          this.vapid.privateKey,
          "aes128gcm",
        );
        const curve = createECDH("prime256v1");
        curve.setPrivateKey(Buffer.from(this.vapid.privateKey, "base64url"));
        this.enabled = curve.getPublicKey().toString("base64url") === this.vapid.publicKey;
      } catch {
        /* Configuration is reported without exposing key material. */
      }
    }
    store.db
      .exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (id TEXT PRIMARY KEY, owner TEXT NOT NULL, origin TEXT NOT NULL, device_id TEXT, subscription TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS push_events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, environment_id TEXT NOT NULL, thread_id TEXT NOT NULL, observed_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS push_deliveries (event_id TEXT NOT NULL, subscription_id TEXT NOT NULL, state TEXT NOT NULL, status_code INTEGER, PRIMARY KEY(event_id,subscription_id));`);
    store.db.prepare("UPDATE push_deliveries SET state='uncertain' WHERE state='sending'").run();
  }
  owner(
    req: IncomingMessage,
    res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
    access: PushAccess,
    requestOrigin: string | undefined,
  ) {
    if (access.device) return `paired:${access.device.deviceId}`;
    let token = req.headers.cookie?.match(/(?:^|;\s*)tot_push_device=([\w-]{43})(?:;|$)/)?.[1];
    if (!token) {
      token = randomBytes(32).toString("base64url");
      res.setHeader(
        "set-cookie",
        `tot_push_device=${token}; Path=/api/push; HttpOnly; SameSite=Strict; Max-Age=31536000${requestOrigin?.startsWith("https:") ? "; Secure" : ""}`,
      );
    }
    return `browser:${hash(token)}`;
  }
  status(owner: string, origin: string) {
    const rows = this.store.db
      .prepare("SELECT id,subscription FROM push_subscriptions WHERE owner=? AND origin=?")
      .all(owner, origin);
    return {
      configured: this.enabled,
      publicKey: this.enabled ? (this.vapid?.publicKey ?? null) : null,
      subscriptions: rows.map((row) => {
        const subscription = objectJson(String(row.subscription));
        if (typeof subscription.endpoint !== "string")
          throw new Error("The saved push subscription has no endpoint.");
        return { id: String(row.id), endpoint: subscription.endpoint };
      }),
    };
  }
  subscribe(owner: string, origin: string, access: PushAccess, input: { subscription: unknown }) {
    if (!this.enabled) throw new Error("Push is not configured on this Tot host.");
    const subscription = checkedSubscription(input.subscription),
      id = hash(subscription.endpoint);
    const existing = this.store.db
      .prepare("SELECT owner,origin FROM push_subscriptions WHERE id=?")
      .get(id);
    if (existing && (existing.owner !== owner || existing.origin !== origin))
      throw new Error("This subscription belongs to another device. Disable it there first.");
    if (
      !existing &&
      Number(
        this.store.db
          .prepare("SELECT count(*) AS n FROM push_subscriptions WHERE owner=?")
          .get(owner)?.n ?? 0,
      ) >= 8
    )
      throw new Error("Disable an older browser subscription first.");
    if (
      !existing &&
      Number(this.store.db.prepare("SELECT count(*) AS n FROM push_subscriptions").get()?.n ?? 0) >=
        128
    )
      throw new Error("This host has reached its push subscription limit.");
    this.store.db
      .prepare(
        "INSERT INTO push_subscriptions VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET subscription=excluded.subscription",
      )
      .run(
        id,
        owner,
        origin,
        access.device?.deviceId ?? null,
        JSON.stringify(subscription),
        this.now(),
      );
    // First opt-in establishes a baseline, so historical terminal runs do not alert.
    for (const target of this.targets()) {
      const key =
        `push-run:${hash([target.environmentId, target.threadId, target.runId])}` as const;
      if (!this.store.get(key))
        this.store.set(key, { status: target.status, done: terminal.has(target.status) });
    }
    for (const event of this.taskEvents()) this.store.set(`push-task-seen:${event.id}`, true);
    return { id };
  }
  /** The device's own report that Tot is in front of the user, from the open app. */
  focus(owner: string, input: { focused: unknown }) {
    this.store.set(`push-focus:${owner}`, { focused: input.focused === true, at: this.now() });
    return { ok: true };
  }
  focused(owner: string) {
    const saved = this.store.get(`push-focus:${owner}`);
    return Boolean(saved?.focused && this.now() - saved.at < FOCUS_FRESH_MS);
  }
  muted(kind: string) {
    return this.store.get<string[]>("push-muted-kinds", []).includes(kind);
  }
  // Actionable changes that name a task, not a worker run: a budget wait, a needed human check,
  // delivery that needs the user, or a pull request that is ready. Read from saved records only.
  taskEvents() {
    const events: PushEvent[] = [];
    const task = (key: string) => key.slice(key.indexOf(":") + 1);
    const done = (taskId: string) =>
      ["done", "shipped", "superseded"].includes(
        this.store.get<{ status?: string }>(`task-lifecycle:${taskId}`)?.status ?? "",
      );
    const base = { environmentId: "", threadId: "" };
    for (const row of this.store.db
      .prepare("SELECT key FROM settings WHERE key GLOB 'task-budget-wait:*'")
      .all()) {
      const taskId = task(String(row.key));
      const wait = taskResumeAuthorization(this.store, taskId);
      if (!wait || done(taskId)) continue;
      const at = String("at" in wait ? wait.at : (wait.resetAt ?? ""));
      const known = Number.isFinite(Date.parse(at));
      const probing = "probes" in wait && wait.probes !== undefined;
      const manual = "phase" in wait && wait.phase === "held";
      const exhausted = probing && /manually/i.test(String(wait.reason ?? ""));
      if (probing && !exhausted) continue;
      events.push({
        ...base,
        id: hash(["budget", taskId, wait.runId, exhausted || manual ? "manual" : at]),
        workId: taskId,
        kind: "budget-wait",
        body: manual
          ? "Work is paused for a usage limit. Open Tot to resume it manually."
          : exhausted || !known
            ? "Work is paused for a usage limit with no reset time. Open Tot to resume it."
            : `Work is paused for a usage limit. It resumes at ${new Date(at).toUTCString()}.`,
      });
    }
    for (const row of this.store.db
      .prepare("SELECT key FROM settings WHERE key GLOB 'task-review:*'")
      .all()) {
      const taskId = task(String(row.key)),
        review = taskReview(this.store, taskId);
      if (review && !done(taskId))
        events.push({
          ...base,
          id: hash(["review", taskId, this.store.get(`task-review:${taskId}`)?.recordedAt]),
          workId: taskId,
          kind: "needs-human",
          body: `Needs your check: ${brief(humanText(review.needs ?? ""), 120)}`,
        });
    }
    for (const row of this.store.db
      .prepare(
        "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase='retry-blocked' AND json_extract(value,'$.failure')='needs-user'",
      )
      .all()) {
      const wake = JSON.parse(String(row.value)) as { workId?: string; error?: string };
      if (wake.workId && !done(ownerRequestId(this.store, wake.workId)))
        events.push({
          ...base,
          id: hash(["blocked", row.key, wake.error]),
          kind: "needs-human",
          workId: wake.workId,
          body: `Delivery needs you: ${brief(humanText(wake.error ?? "Open Tot for details."), 120)}`,
        });
    }
    // A worker's own needs-input report, only while it is current: undelivered, from a live accepted
    // run, not stopped or held, and not already a native pending question (which has its own alert).
    const questions = this.pendingInputs.view().filter((request) => request.status === "pending");
    const targets = this.targets();
    for (const row of this.store.db
      .prepare(
        "SELECT value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.event.update.kind')='worker-needs-input' AND json_extract(value,'$.phase') IN ('pending','prepared')",
      )
      .all()) {
      // This row is JSON-encoded by the private store; malformed saved data must fail through the caller boundary.
      // react-doctor-disable-next-line react-doctor/no-unsafe-json-parse
      const { event } = JSON.parse(String(row.value)) as {
        event: {
          workId: string;
          environmentId: string;
          threadId: string;
          runId: string;
          update: { receiptId?: string; text?: string };
        };
      };
      const taskId = ownerRequestId(this.store, event.workId);
      const target = targets.find(
        (item) =>
          item.workId === event.workId &&
          item.environmentId === event.environmentId &&
          item.threadId === event.threadId &&
          item.runId === event.runId,
      );
      if (
        !target ||
        terminal.has(target.status) ||
        done(taskId) ||
        continuationGate(this.store, event.workId) ||
        questions.some(
          (request) =>
            request.environmentId === event.environmentId && request.threadId === event.threadId,
        )
      )
        continue;
      events.push({
        environmentId: event.environmentId,
        threadId: event.threadId,
        id: hash(["worker-needs-input", event.update.receiptId]),
        kind: "needs-human",
        workId: event.workId,
        title: target.title,
        body: `A worker is asking you something: ${brief(humanText(event.update.text ?? ""), 100)}`,
      });
    }
    for (const card of this.store.get("pull-request-cards", [])) {
      const checks = card.checks;
      if (
        card.state !== "open" ||
        card.isDraft ||
        !checks?.total ||
        checks.failed ||
        checks.pending ||
        checks.passed !== checks.total ||
        card.review === "CHANGES_REQUESTED" ||
        card.mergeState === "DIRTY"
      )
        continue;
      const links = [
        { workId: card.workId, threadId: card.linkedThreadId },
        ...(card.associations ?? []),
      ];
      // A pull request on Tot Chat's shared thread belongs to a task only by explicit link.
      const owned = links.find(
        (link) =>
          link.workId &&
          !done(ownerRequestId(this.store, link.workId)) &&
          (this.store
            .get(`workers:${link.workId}`, [])
            .some((worker) => worker.threadId === link.threadId) ||
            isExplicitLink(this.store, card.id, link.workId)),
      );
      if (owned)
        events.push({
          ...base,
          id: hash(["pr-ready", card.id, checks.total, card.review ?? null]),
          kind: "pr-ready",
          workId: owned.workId ?? undefined,
          title: card.title ?? undefined,
          body: `Pull request ready: ${brief(humanText(card.title ?? ""), 80)}. Open Tot to review it. Nothing is merged.`,
        });
    }
    return events;
  }
  unsubscribe(owner: string, origin: string, input: { endpoint: unknown }) {
    if (typeof input.endpoint !== "string") throw new Error("Choose this browser subscription.");
    this.store.db
      .prepare("DELETE FROM push_subscriptions WHERE id=? AND owner=? AND origin=?")
      .run(hash(input.endpoint), owner, origin);
    return { ok: true };
  }
  subscriptions() {
    return (
      this.store.db
        .prepare("SELECT * FROM push_subscriptions")
        .all() as unknown as SubscriptionRow[]
    ).filter((row) => {
      const subscription = JSON.parse(row.subscription) as Subscription;
      const device = row.device_id
        ? this.pairing.devices().find((device) => device.deviceId === row.device_id)
        : null;
      if (
        (subscription.expirationTime && subscription.expirationTime <= this.now()) ||
        (row.device_id && !this.pairing.active(device))
      ) {
        this.store.db.prepare("DELETE FROM push_subscriptions WHERE id=?").run(row.id);
        return false;
      }
      return true;
    });
  }
  /** Live worker runs on every connected computer, each identified by the environment that owns it. */
  targets() {
    const targets = new Map<string, PushTarget>();
    // Notification ownership only needs accepted workers, never prompts, transcripts or
    // the thousands of provider/control rows that share the work table.
    const owners = this.store
      .statement(`SELECT work.id, work.status, settings.value AS workers
      FROM settings JOIN work ON work.id = substr(settings.key, 9)
      WHERE settings.key GLOB 'workers:*'
      ORDER BY work.created_at ASC`)
      .all();
    for (const environmentId of workerEnvironmentIds(this.worker)) {
      const catalog = environmentClient(this.worker, environmentId)?.catalog();
      const projects = new Set(
        catalog && catalog.environmentId === environmentId
          ? catalog.projects.map((project) => project.id)
          : [],
      );
      for (const work of owners) {
        if (
          workerEnvironment(this.store, String(work.id)) !== environmentId ||
          this.store.get(`stop:${work.id}`) ||
          ["cancelled", "interrupted", "rolled_back"].includes(String(work.status))
        )
          continue;
        for (const worker of JSON.parse(String(work.workers)) as WorkerRecord[]) {
          if (
            worker.environmentId !== environmentId ||
            !worker.threadId ||
            !worker.runId ||
            !worker.projectId ||
            !projects.has(worker.projectId) ||
            this.store.get(`stopped-run:${worker.runId}`)
          )
            continue;
          targets.set(hash([environmentId, worker.threadId, worker.runId]), {
            ...worker,
            environmentId,
            projectId: worker.projectId,
            runId: worker.runId,
            workId: String(work.id),
          });
        }
      }
    }
    return [...targets.values()];
  }
  poll() {
    return (this.polling ??= this.observe().finally(() => {
      this.polling = null;
    }));
  }
  async observe() {
    if (this.closed) return;
    await this.native.drain();
    const subscriptions = [
      ...(this.enabled ? this.subscriptions() : []),
      ...this.native.subscriptions(),
    ];
    if ((!this.enabled && !this.native.configuration) || !subscriptions.length || this.closed)
      return;
    const targets = this.targets(),
      floor = Math.min(...subscriptions.map((row) => row.created_at));
    const observations = targets
      .map((target) => {
        const key =
          `push-run:${hash([target.environmentId, target.threadId, target.runId])}` as const;
        return { target, key, previous: this.store.get(key) };
      })
      .sort((a, b) => (a.previous?.checkedAt ?? 0) - (b.previous?.checkedAt ?? 0));
    let checked = 0;
    for (const { target, key, previous } of observations) {
      if (this.closed) return;
      if (previous?.done) continue;
      if (
        !previous &&
        terminal.has(target.status) &&
        !(Date.parse(target.completedAt ?? "") >= floor)
      ) {
        this.store.set(key, { status: target.status, done: true });
        continue;
      }
      if (this.now() - (previous?.checkedAt ?? 0) < 15000) continue;
      if (++checked > 16) break;
      this.store.set(key, { ...previous, status: target.status, checkedAt: this.now() });
      try {
        const client = environmentClient(this.worker, target.environmentId);
        if (!client) continue;
        // eslint-disable-next-line react-doctor/async-await-in-loop -- activity checks are capped at sixteen reads and each check is recorded before the next
        const page = await client.call("t3_thread_read", {
          threadId: target.threadId,
          view: "activity",
          limit: 1,
          maxCharsPerItem: 1,
          runLimit: 50,
        });
        if (
          !this.targets().some(
            (current) =>
              current.environmentId === target.environmentId &&
              current.threadId === target.threadId &&
              current.runId === target.runId,
          ) ||
          page.thread?.threadId !== target.threadId ||
          page.thread?.projectId !== target.projectId
        )
          continue;
        const run = page.recentRuns?.find((run) => run.runId === target.runId);
        if (!run) continue;
        if (!terminal.has(run.status)) {
          this.store.set(key, { status: run.status, verified: true, checkedAt: this.now() });
          continue;
        }
        if (
          Date.parse(run.completedAt ?? "") < floor ||
          (!run.completedAt && !previous?.verified)
        ) {
          this.store.set(key, { status: run.status, done: true });
          continue;
        }
        if (run.status === "completed" && page.thread.pendingRequestCount) continue;
        if (copy[run.status])
          await this.event({
            id: hash([target.environmentId, target.threadId, target.runId, "terminal"]),
            kind: run.status,
            ...target,
          });
        this.store.set(key, { status: run.status, done: true });
      } catch {
        /* No terminal evidence means no notification. Retry observation later. */
      }
    }
    const directResults: PushEvent[] = [];
    for (const work of this.store.all(
      "work",
      "status=? AND updated_at>=? ORDER BY updated_at DESC LIMIT 100",
      "completed",
      new Date(floor).toISOString(),
    )) {
      const source = this.store.get(`work-source:${work.id}`);
      const input = this.store.get(`provider-input:${source?.inputId ?? work.id}`);
      if (
        !source ||
        !work.result?.trim() ||
        source?.lane === "background" ||
        !input?.nativeClient ||
        !source.threadId ||
        !source.environmentId
      )
        continue;
      directResults.push({
        id: hash(["reply", work.id, work.run_id]),
        kind: "reply",
        environmentId: source.environmentId,
        threadId: source.threadId,
        workId: work.id,
      });
    }
    for (const event of [
      ...this.taskEvents(),
      ...this.coordinatorEvents(),
      ...directResults,
      ...(this.native.configuration
        ? this.routineEvents(Math.max(floor, this.now() - 3600000))
        : []),
    ]) {
      const seen = `push-task-seen:${event.id}` as const;
      if (this.store.get(seen) || this.closed) continue;
      // eslint-disable-next-line react-doctor/async-await-in-loop -- each task event claims its delivery rows before the next
      await this.event(event);
      this.store.set(seen, true);
    }
    for (const request of this.pendingInputs.view()) {
      const target = targets.find(
        (target) =>
          target.environmentId === request.environmentId && target.threadId === request.threadId,
      );
      if (request.status !== "pending" || !target || !(Date.parse(request.firstSeenAt) >= floor))
        continue;
      // eslint-disable-next-line react-doctor/async-await-in-loop -- each question event claims its durable delivery row before the next
      await this.event({
        ...target,
        id: hash([request.environmentId, request.threadId, request.requestId, "question"]),
        kind: "question",
        requestKey: request.key,
      });
    }
  }
  async event(event: PushEvent) {
    if (
      (!this.enabled && !this.native.configuration) ||
      this.closed ||
      !copy[event.kind] ||
      this.muted(event.kind)
    )
      return;
    const workerEvent = event.runId !== undefined;
    if (
      workerEvent &&
      !this.targets().some(
        (target) =>
          target.environmentId === event.environmentId &&
          target.threadId === event.threadId &&
          target.runId === event.runId,
      )
    )
      return;
    const at = event.occurredAt ?? this.now();
    this.store.db
      .prepare("INSERT OR IGNORE INTO push_events VALUES (?,?,?,?,?)")
      .run(event.id, event.kind, event.environmentId, event.threadId, at);
    const saved = this.store.db
      .prepare("SELECT observed_at FROM push_events WHERE id=?")
      .get(event.id);
    if (!saved || typeof saved.observed_at !== "number") return;
    const taskId = event.workId && (ownerRequestId(this.store, event.workId));
    const name = event.routineRunId
      ? event.title
      : (taskId &&
          (this.store.get(`task-title:${taskId}`)?.title ||
            this.store.get(`task-name:${taskId}`)?.title)) ||
        event.title ||
        event.projectTitle;
    const title = name ? brief(humanText(name), 90) : "Tot";
    const body =
      event.kind === "completed" && name
        ? event.projectTitle && name !== event.projectTitle
          ? `Work finished in ${brief(humanText(event.projectTitle), 70)}. Open Tot to review it.`
          : "Work finished. Open Tot to review it."
        : copy[event.kind];
    // Project routines report one terminal alert when the occurrence itself settles.
    const routineWorker =
      event.workId &&
      (event.kind === "completed" || event.kind === "failed") &&
      projectRoutineScope(this.store, event.workId);
    if (!routineWorker) await this.native.event(event, body, title);
    if (event.routineRunId) return;
    if (!this.enabled || !this.vapid) return;
    for (const row of this.subscriptions()) {
      if (this.closed || row.created_at > saved.observed_at) continue;
      if (
        workerEvent &&
        !this.targets().some(
          (target) =>
            target.environmentId === event.environmentId &&
            target.threadId === event.threadId &&
            target.runId === event.runId,
        )
      )
        continue;
      if (!this.subscriptions().some((current) => current.id === row.id)) continue;
      // A device that is showing Tot right now is told nothing, and the event is not retried for it.
      if (this.focused(row.owner)) {
        this.store.db
          .prepare("INSERT OR IGNORE INTO push_deliveries VALUES (?,?,'focused',NULL)")
          .run(event.id, row.id);
        continue;
      }
      const claim = this.store.db
        .prepare("INSERT OR IGNORE INTO push_deliveries VALUES (?,?,'sending',NULL)")
        .run(event.id, row.id);
      if (!claim.changes) continue;
      const payload = JSON.stringify({
        title: "Tot",
        body: event.body ?? copy[event.kind],
        tag: `tot-${event.id}`,
        url: event.threadId
          ? `/?${new URLSearchParams({ pushThread: event.threadId, pushEnvironment: event.environmentId, pushInstance: this.pairing.instanceId })}`
          : "/",
      });
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each subscription is claimed and its delivery outcome recorded before the next send
        await this.send(JSON.parse(row.subscription) as Subscription, payload, {
          vapidDetails: this.vapid,
          TTL: 3600,
          urgency: "normal",
          timeout: 10000,
        });
        this.finish(event.id, row.id, "accepted", 201);
      } catch (error) {
        const code =
          isRecord(error) &&
          typeof error.statusCode === "number" &&
          Number.isInteger(error.statusCode)
            ? error.statusCode
            : null;
        this.finish(
          event.id,
          row.id,
          code === 404 || code === 410 ? "expired" : code ? "failed" : "uncertain",
          code,
        );
        if (code === 404 || code === 410)
          this.store.db.prepare("DELETE FROM push_subscriptions WHERE id=?").run(row.id);
      }
    }
  }
  finish(eventId: string, subscriptionId: string, state: string, code: number | null) {
    this.store.db
      .prepare(
        "UPDATE push_deliveries SET state=?,status_code=? WHERE event_id=? AND subscription_id=?",
      )
      .run(state, code, eventId, subscriptionId);
  }
  close() {
    this.closed = true;
  }
}
