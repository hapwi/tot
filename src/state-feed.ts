import { recordedOwner, requestProgress } from "./request-owner.ts";
import type { T3 } from "./t3.ts";
import type { ReadStore } from "./store.ts";
import { routineTimeline } from "./routine-timeline.ts";
import type { MessageRow, WorkRow } from "./shared/records.ts";
import type { ChatProviderSession } from "./shared/settings.ts";
import { currentAgents } from "./agents.ts";
import type { agents } from "./agents.ts";
import type { localExecutables } from "./t3.ts";
import type { sourceIdentity } from "./source-identity.ts";
import type { Activity } from "../native-viewers/src/lib/api.ts";
import type { BrowserSignInCard } from "./chat/browser-sign-in.ts";
import { updateSendUnconfirmed } from "./chat/update-pause.ts";
import { companionChoices, normalizeAppearance, normalizeColor } from "./shared/companion.ts";
import { workerEnvironmentIds } from "./shipment-closeout.ts";
import { asyncAnswerRequestId, questionAnswerPairs } from "./shared/question-answer.ts";
import { terminalRunStatuses } from "./shared/live-thread.ts";

type ProjectionRead = ReadStore & {
  selections: ReturnType<typeof acceptedSelections> | null;
  queueByWorkId: Map<string, unknown> | null;
  preloadMessages: (page: MessageRow[]) => void;
  preloadWork: (rows: WorkRow[], needsProjection: (id: string) => boolean) => void;
};
type ProjectorOptions = {
  store: Store;
  t3: T3;
  engine: Engine;
  pendingInputs: PendingInputConnections;
  browserSignIns?: () => BrowserSignInCard[];
  pairing: Pairing;
  hapstack: HapstackUpdates;
  serviceVersion: string;
  serviceIdentity: ReturnType<typeof sourceIdentity>;
  dataDir: string;
  provider: Coordinators;
  workerStream: WorkerStream;
  local: ReturnType<typeof localExecutables> | typeof localExecutables;
  t3PublicEndpoint: string | null;
  agents: () => Awaited<ReturnType<typeof agents>>;
};
type Entity = { id: string; [key: string]: unknown };
type EntityDelta = {
  upsert: Entity[];
  remove: string[];
  patches?: { id: string; baseLength: number; text: string; [key: string]: unknown }[];
};
type FeedValue = Record<string, unknown>;
type ChangeFrame = { rev: number; revision: number; topics: string[]; scopes: string[] };
type JournalEntry = {
  from: number;
  to: number;
  topics: string[];
  before: FeedValue;
  bytes: number;
};
import { botName } from "./bot-name.ts";
import { goalView } from "./goal-progress.ts";
import { workExecution } from "./work-execution.ts";
import { modelOptions } from "./model-options.ts";
import { messageArtifacts } from "./artifacts.ts";
import { photoView } from "./photos.ts";
import { releaseEvents } from "./releases.ts";
import { workerEnvironment } from "./connections.ts";
import { acceptedSelections, workerIdentity } from "./work-summary.ts";
import type { Store } from "./store.ts";
import type { Coordinators } from "./chat/coordinators.ts";
import type { Engine } from "./engine.ts";
import type { HapstackUpdates } from "./hapstack-updates.ts";
import type { Pairing } from "./pairing.ts";
import type { PendingInputConnections } from "./pending-input.ts";
import type { WorkerStream } from "./provider/worker-stream.ts";

export const MESSAGE_WINDOW = 150;

type CompactCoordinator<C> = C extends object
  ? Omit<C, "catalog" | "handoff"> & { catalog: null; handoff: null }
  : C;
type CompactWork<W> = W extends (infer Row)[]
  ? Row[]
  : W extends { upsert?: (infer Row)[] }
    ? Omit<W, "upsert" | "remove"> & { upsert: Row[]; remove: string[] }
    : W;
type NativeStateView<T> = {
  [K in keyof T]: K extends "coordinator"
    ? CompactCoordinator<T[K]>
    : K extends "work"
      ? CompactWork<T[K]>
      : T[K];
};

/** The embedded T3 client already owns chat activity and provider setup, including its history. */
export function nativeStateView<
  T extends {
    rev?: number;
    work?:
      | { id: string; kind?: string; threadActivity?: unknown[] }[]
      | { upsert?: { id: string; kind?: string; threadActivity?: unknown[] }[]; remove?: string[] };
    coordinator?: object | null;
  },
>(value: T) {
  const { coordinator, ...shell } = value;
  const work = value.work;
  const upsert = work && !Array.isArray(work) ? (work.upsert ?? []) : [];
  // The native timeline already loads these rows through its bounded thread stream.
  const summary = <W extends { threadActivity?: unknown[] }>(row: W): W =>
    row.threadActivity?.length ? { ...row, threadActivity: [] } : row;
  return {
    ...shell,
    ...(work
      ? {
          work: Array.isArray(work)
            ? work.filter((work) => work.kind === "assignment").map(summary)
            : {
                ...work,
                upsert: upsert.filter((work) => work.kind === "assignment").map(summary),
                remove: [
                  ...new Set([
                    ...(work.remove ?? []),
                    ...upsert.filter((work) => work.kind !== "assignment").map((work) => work.id),
                  ]),
                ],
              },
        }
      : {}),
    ...("coordinator" in value
      ? {
          coordinator: coordinator ? { ...coordinator, catalog: null, handoff: null } : coordinator,
        }
      : {}),
  } as NativeStateView<T>;
}
const fields: Record<string, string[]> = {
  messages: ["messages", "history"],
  work: ["work"],
  agents: ["agents"],
  pendingInputs: ["pendingInputs", "browserSignIns"],
  pullRequests: ["pullRequests"],
  releases: ["releases"],
  knowledge: ["knowledge"],
  preferences: ["preferences", "companionChoices"],
  personas: ["personasRevision"],
  routines: ["routineRuns"],
  connection: [
    "connection",
    "connectionError",
    "selection",
    "instanceId",
    "service",
    "coordinatorPolicy",
    "runtime",
    "coordinator",
    "local",
    "t3PublicEndpoint",
    "dataDir",
  ],
  discovery: ["discovery"],
  hapstack: ["hapstack"],
};
const fail = (message: string | undefined) => {
  throw Object.assign(new Error(message), { status: 400 });
};
export function pageLimit(value: string | null, fallback = MESSAGE_WINDOW) {
  const limit = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
    fail("Choose a message limit from 1 to 500.");
  return limit;
}
function reader(store: Store): ProjectionRead {
  const settings = new Map<string, unknown>();
  // One read's memo; `selections` is filled on first use.
  const get = ((key: string, fallback: unknown = null) => {
    if (!settings.has(key)) settings.set(key, store.get(key));
    return settings.get(key) ?? fallback;
  }) as Store["get"];
  // Resolve missing keys too. Otherwise one chat page makes over a thousand
  // separate SQLite reads, mostly to find out that optional metadata is absent.
  const preloadMessages = (page: MessageRow[]) => {
    if (!page.length) return;
    const keys: string[] = [];
    for (const { id, role, work_id } of page) {
      keys.push(`message-source:${id}`, `message-reply:${id}`, `message-reply-target:${id}`,
        `message-final:${id}`, `message-photos:${id}`);
      if (role === "assistant") {
        keys.push(`message-thread-images:${id}`);
        if (work_id) keys.push(`message-artifacts:${id}`);
      } else if (role === "user" && work_id) {
        keys.push(`work-source:${work_id}`, `send-intent:${work_id}`);
      }
    }
    for (const key of keys) settings.set(key, null);
    const rows = store.statement(`SELECT s.key, s.value FROM json_each(?) k
      CROSS JOIN settings s ON s.key = k.value`).all(JSON.stringify(keys));
    for (const row of rows) settings.set(String(row.key), JSON.parse(String(row.value)));
  };
  const preloadWork = (workRows: WorkRow[], needsProjection: (id: string) => boolean) => {
    if (!workRows.length) return;
    const keys = new Set<string>(["discovery", "queue", "connection"]);
    for (const row of workRows) {
      keys.add(`work-kind:${row.id}`);
      if (!needsProjection(row.id)) continue;
      keys.add(`workers:${row.id}`);
      keys.add(`work-source:${row.id}`);
      keys.add(`work-environment:${row.id}`);
      keys.add(`work-worker-environment:${row.id}`);
      keys.add(`provider-current-control:${row.id}`);
      keys.add(`run-state:${row.id}`);
      keys.add(`request-owner:${row.id}`);
      keys.add(`request-association:${row.id}`);
      keys.add(`request-progress:${row.id}`);
      keys.add(`work-goal:${row.id}`);
      keys.add(`goal:${row.id}`);
      keys.add(`owner-requests:${row.id}`);
      if (row.coordinator_id) keys.add(`runtime-retired:${row.coordinator_id}`);
    }
    const missing: string[] = [];
    for (const key of keys) {
      if (!settings.has(key)) {
        settings.set(key, null);
        missing.push(key);
      }
    }
    if (!missing.length) return;
    const rows = store.statement(`SELECT s.key, s.value FROM json_each(?) k
      CROSS JOIN settings s ON s.key = k.value`).all(JSON.stringify(missing));
    for (const row of rows) settings.set(String(row.key), JSON.parse(String(row.value)));
  };
  return {
    selections: null,
    queueByWorkId: null,
    db: store.db,
    all: store.all.bind(store),
    get,
    preloadMessages,
    preloadWork,
  };
}
const FEED_WORK_COLUMNS =
  "id, project_id, coordinator_id, request, status, thread_id, run_id, message_id, result, error, activity, created_at, updated_at";
// A final fallback can duplicate a provider item, even across a history page boundary.
// Filter before pagination so history, unread state and the live feed agree.
// A failed or private send has no confirmed exchange to stand in for the text.
const visibleTranscriptRow = `(m.id != (m.work_id || ':result') OR m.work_id IS NULL OR NOT EXISTS (
  SELECT 1 FROM messages item JOIN settings source ON source.key = 'message-source:' || item.id
  WHERE item.work_id = m.work_id AND item.text = m.text AND json_extract(source.value, '$.itemId') IS NOT NULL
)) AND (m.role != 'assistant' OR m.work_id IS NULL OR m.id NOT GLOB 'tot-chat-message:*'
  OR NOT EXISTS (
    SELECT 1 FROM settings src
    CROSS JOIN settings d ON d.key >= 'act-as-delivered:project-bot:' || m.work_id || ':'
      AND d.key < 'act-as-delivered:project-bot:' || m.work_id || ';'
    JOIN settings sender ON sender.key = 'tot-handoff-sender:' || json_extract(src.value,'$.environmentId')
      || ':' || json_extract(d.value,'$.threadId') || ':' || json_extract(d.value,'$.messageId')
    WHERE src.key = 'work-source:' || m.work_id
      AND json_extract(d.value,'$.threadId') GLOB 'tot-project-bot:*'
      AND project_handoff_narration(m.text, json_extract(d.value,'$.persona'))
      AND NOT EXISTS (SELECT 1 FROM settings WHERE key IN
        ('message-photos:' || m.id, 'message-thread-images:' || m.id, 'message-artifacts:' || m.id))
  ))`;

export class StateProjector {
  private workCache = new Map<
    string,
    { value: ReturnType<StateProjector["work"]>; dependencies: Set<string> }
  >();
  store: Store;
  t3: T3;
  engine: Engine;
  pendingInputs: PendingInputConnections;
  browserSignIns: () => BrowserSignInCard[];
  pairing: Pairing;
  hapstack: HapstackUpdates;
  serviceVersion: string;
  serviceIdentity: ReturnType<typeof sourceIdentity>;
  dataDir: string;
  provider: Coordinators;
  workerStream: WorkerStream;
  local: ProjectorOptions["local"];
  t3PublicEndpoint: string | null;
  agents: ProjectorOptions["agents"];
  constructor(options: ProjectorOptions) {
    this.store = options.store;
    this.t3 = options.t3;
    this.engine = options.engine;
    this.pendingInputs = options.pendingInputs;
    this.browserSignIns = options.browserSignIns ?? (() => []);
    this.pairing = options.pairing;
    this.hapstack = options.hapstack;
    this.serviceVersion = options.serviceVersion;
    this.serviceIdentity = options.serviceIdentity;
    this.dataDir = options.dataDir;
    this.provider = options.provider;
    this.workerStream = options.workerStream;
    this.local = options.local;
    this.t3PublicEndpoint = options.t3PublicEndpoint;
    this.agents = options.agents;
    options.store.subscribe((table, key) => {
      const dependency = `${table}:${key}`;
      const selectionChanged =
        table === "settings" && /^(native-mcp:|project-route:)/.test(key ?? "");
      for (const [id, cached] of this.workCache)
        if (
          !key ||
          selectionChanged ||
          cached.dependencies.has(dependency) ||
          cached.dependencies.has(`${table}:*`)
        )
          this.workCache.delete(id);
    });
  }
  nativeBootstrap(session: ChatProviderSession) {
    const connection = this.t3.connection(),
      selection = this.store.get("chat-selection"),
      suggestion = this.store.get("chat-prompt-suggestion");
    return {
      preferences: this.preferences(),
      instanceId: this.pairing.instanceId,
      service: { version: this.serviceVersion, ...this.serviceIdentity },
      connection: connection
        ? {
            endpoint: connection.endpoint,
            environmentId: connection.environmentId,
            label: connection.label,
            version: connection.version,
            expiresAt: connection.expiresAt,
            scope: connection.scope,
          }
        : null,
      selection,
      discovery: null,
      harnessPending: true,
      coordinator: {
        backend: "tot-t3",
        nativeClient: true,
        selection,
        session: {
          id: session.id,
          epoch: session.epoch,
          environmentId: session.environmentId,
          threadId: session.threadId,
          state: session.state,
          activeRunId: session.activeRunId,
        },
        error: this.store.get("chat-connection-error"),
        promptSuggestion: suggestion?.threadId === session.threadId ? suggestion : null,
      },
    };
  }
  preferences(store: Pick<Store, "get"> = reader(this.store)) {
    const customStyle = store.get("ui-theme");
    return {
      theme: "system",
      customInstructions: "",
      detailedReplies: false,
      progressUpdates: true,
      promptSuggestions: true,
      favoriteModels: [],
      hapstack: true,
      motion: true,
      ...store.get("preferences"),
      appearance: normalizeAppearance(store.get("preferences")?.appearance),
      color: normalizeColor(store.get("preferences")?.color),
      nickname: botName(store),
      themeCss: customStyle?.css ?? "",
      themeCssCanUndo: customStyle != null && customStyle.css !== (customStyle.previous ?? ""),
    };
  }
  message(row: MessageRow & { streaming?: boolean }, store: ReadStore = this.store) {
    const source = store.get(`message-source:${row.id}`);
    // Successes are standalone facts. Failure reports belong to the notice's work.
    const noticeId = row.work_id ?? (row.id.startsWith("tot-chat-message:")
      ? row.id.slice(row.id.lastIndexOf(":") + 1) : null);
    const deployment = row.role === "assistant" && noticeId?.startsWith("deploy-")
      ? store.get(`deployment-activity:${noticeId}`) : null;
    // A report can include progress replies. Only its last visible reply owns the row,
    // even when the report crosses a history page boundary.
    const showDeployment = deployment && (!row.work_id || store.db.prepare(
      `SELECT m.id FROM messages m WHERE m.work_id = ? AND m.role = 'assistant'
       AND ${visibleTranscriptRow} ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`,
    ).get(row.work_id)?.id === row.id);
    const request = row.role === "user" && row.work_id
      ? store.get(`work-source:${row.work_id}`)
      : null;
    const input = request?.backend === "tot-t3" && row.work_id
      ? store.get(`provider-input:${row.work_id}`) : null;
    const answerId = row.id === request?.messageId ? asyncAnswerRequestId(row.id) : undefined;
    const answered = answerId ? store.get(`chat-request:${answerId}`) : null;
    const questionAnswers = answered?.status === "resolved" && answered.kind === "user_input" &&
      answered.responseCapability?.type === "message" && answered.threadId === request?.threadId &&
      answered.sessionId === request?.sessionId
      ? questionAnswerPairs(row.text, answered.questions, answered.answers) : undefined;
    const delivery = input?.recovery === "observe-only" && input.phase === "uncertain" &&
      input.messageId === row.id
      ? { phase: "unconfirmed" as const, error: updateSendUnconfirmed }
      : row.role === "user" && row.work_id ? store.get(`send-intent:${row.work_id}`) : null;
    const published = row.role === "assistant" ? store.get(`message-thread-images:${row.id}`) : null;
    const threadAttachments = published?.attachments ?? published?.images.map((image) => ({ ...image, type: "image" as const })) ?? [];
    const attachmentRun = !row.text.trim() && threadAttachments.length && source?.sessionId &&
      source.runId && source.threadId === published?.threadId && source.environmentId === published?.environmentId
      ? store.get(`chat-run:${source.sessionId}:${source.runId}`) : null;
    return {
      ...row,
      ...(showDeployment ? { deployment } : {}),
      ...(source?.runId && source.threadId ? { sourceThreadId: source.threadId } : {}),
      ...(attachmentRun && attachmentRun.id === source?.runId && !terminalRunStatuses.has(attachmentRun.status)
        ? { attachmentRunPending: true as const } : {}),
      ...(row.role === "assistant" && row.id.includes(":act-as-reply:") && {
        workerDetails: store.get(`message-worker-details:${row.id}`) ?? undefined,
      }),
      delivery,
      ...(questionAnswers ? { questionAnswers } : {}),
      reply_to_message_id: store.get(`message-reply:${row.id}`),
      reply_to: store.get(`message-reply-target:${row.id}`),
      response_event_at: store.get(`message-final:${row.id}`)?.eventAt ?? null,
      run_id: source?.runId ?? (request?.messageId === row.id ? request.runId ?? null : null),
      streaming: source?.streaming ?? row.streaming ?? false,
      artifacts: messageArtifacts(store, row),
      photos: [
        ...store
          .get(`message-photos:${row.id}`, [])
          .map((id) => store.get(`photo:${id}`))
          .filter((photo): photo is NonNullable<typeof photo> => photo !== null)
          .map(photoView),
        ...threadAttachments.map((attachment) => ({
          ...attachment,
          url: `/api/media?${new URLSearchParams({ messageId: row.id, attachmentId: attachment.id })}`,
        })),
      ],
    };
  }
  // Every sidebar read asks for this; it only changes when the store does.
  private latestReply: { revision: number; id: string | null } | null = null;
  latestAssistantReplyId() {
    if (this.latestReply?.revision === this.store.readRevision) return this.latestReply.id;
    const revision = this.store.readRevision;
    const id = this.readLatestAssistantReplyId();
    this.latestReply = { revision, id };
    return id;
  }
  private readLatestAssistantReplyId() {
    const id = this.store.statement(`SELECT m.id FROM messages m
      LEFT JOIN settings source ON source.key = 'message-source:' || m.id
      WHERE m.role = 'assistant' AND COALESCE(json_extract(source.value, '$.streaming'), 0) = 0
      AND ${visibleTranscriptRow}
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`).get()?.id;
    return typeof id === "string" ? id : null;
  }
  // Read only acknowledged Main handoffs for the visible user requests. The
  // delivery and its reply share a message ID even across retries and restarts.
  private projectHandoffs(page: MessageRow[]) {
    const work = page.filter(row => row.role === "user" && row.work_id).map(row => row.work_id);
    // Attach returns to Tot's first answer for that delivery, even when the
    // original request is on an older history page.
    const incoming = new Map<string, { source: string; senders: Set<string> }>();
    for (const row of page) {
      const id = row.work_id;
      if (row.role !== "assistant" || !id?.startsWith("persona-message-") || incoming.has(id)) continue;
      const delivery = this.store.get<string>(`persona-tot-delivery:${id}`);
      if (!delivery || id !== `persona-message-${delivery}`) continue;
      const note = this.store.get<import("./chat/persona-tot-messages.ts").PersonaTotMessage>(`persona-tot-message:${delivery}`);
      if (!note?.sourceWorkId || !note.projectResults?.length || note.phase !== "sent") continue;
      incoming.set(id, { source: note.sourceWorkId, senders: new Set(note.projectResults.map(r => r.personaId)) });
      if (!work.includes(note.sourceWorkId)) work.push(note.sourceWorkId);
    }
    const groups = new Map<string, { id: string; name: string; threadId: string; request?: string; reply?: string }[]>();
    if (!work.length) return groups;
    const rows = this.store.statement(`
      SELECT w.value AS work, coalesce(json_extract(d.value,'$.personaId'),
        substr(d.key, length(prefix.value || w.value || ':') + 1)) AS bot,
        json_extract(d.value,'$.persona') AS name, json_extract(d.value,'$.threadId') AS thread,
        json_extract(d.value,'$.request') AS request,
        CASE WHEN json_extract(r.value,'$.delivered') THEN json_extract(r.value,'$.text') END AS reply
      FROM json_each(?) w
      CROSS JOIN settings src ON src.key = 'work-source:' || w.value
      CROSS JOIN json_each('["act-as-delivered:project-bot:","act-as-delivered:persona-handoff:"]') prefix
      CROSS JOIN settings d ON d.key >= prefix.value || w.value || ':'
        AND d.key < prefix.value || w.value || ';'
        AND ((prefix.value = 'act-as-delivered:project-bot:' AND json_extract(d.value,'$.threadId') GLOB 'tot-project-bot:*')
          OR (prefix.value = 'act-as-delivered:persona-handoff:' AND json_extract(d.value,'$.threadId') GLOB 'tot-persona:*'))
      JOIN settings sender ON sender.key = 'tot-handoff-sender:' || json_extract(src.value,'$.environmentId')
        || ':' || json_extract(d.value,'$.threadId') || ':' || json_extract(d.value,'$.messageId')
      LEFT JOIN settings r ON r.key = 'act-as-result:' || json_extract(d.value,'$.messageId')
      ORDER BY d.rowid`).all(JSON.stringify(work));
    for (const row of rows) {
      if (typeof row.work !== "string" || typeof row.bot !== "string" || typeof row.name !== "string" ||
          typeof row.thread !== "string") continue;
      const group = groups.get(row.work) ?? [];
      group.push({ id: row.bot, name: row.name, threadId: row.thread,
        ...(typeof row.request === "string" ? { request: row.request } : {}),
        ...(typeof row.reply === "string" && row.reply ? { reply: row.reply } : {}) });
      groups.set(row.work, group);
    }
    for (const [id, { source, senders }] of incoming) {
      const replies = groups.get(source)?.filter(bot => bot.reply && senders.has(bot.id));
      if (replies?.length) groups.set(id, replies);
    }
    return groups;
  }
  // The feed and a reconnecting client can request the same latest window.
  // Keep one page only. A write (even inside a transaction) advances readRevision.
  private latestPage?: { revision: number; limit: number; page: ReturnType<StateProjector["messagePage"]> };
  messages(limit = MESSAGE_WINDOW, before: string | null = null, store?: ProjectionRead) {
    const revision = this.store.readRevision;
    if (!before && this.latestPage?.revision === revision && this.latestPage.limit === limit)
      return this.latestPage.page;
    const page = this.messagePage(limit, before, store ?? reader(this.store));
    if (!before) this.latestPage = { revision, limit, page };
    return page;
  }
  private messagePage(limit: number, before: string | null, store: ProjectionRead) {
    let boundary: [string, number] | null = null;
    if (before) {
      try {
        const value: unknown = JSON.parse(Buffer.from(before, "base64url").toString());
        if (
          !Array.isArray(value) ||
          typeof value[0] !== "string" ||
          typeof value[1] !== "number" ||
          !Number.isSafeInteger(value[1]) ||
          value[1] < 1
        )
          return fail("Invalid history cursor.");
        boundary = [value[0], value[1]];
      } catch {
        fail("Invalid history cursor.");
      }
    }
    const rows = this.store
      .statement(
        `SELECT m.rowid AS position,m.* FROM messages m WHERE ${visibleTranscriptRow} ${boundary ? "AND (m.created_at, m.rowid) < (?, ?)" : ""} ORDER BY created_at DESC,rowid DESC LIMIT ?`,
      )
      .all(
        ...(boundary ?? []),
        limit + 1,
      ) as unknown as (MessageRow & { position: number })[];
    const hasOlder = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    const first = page[0];
    const cursor =
      hasOlder && first
        ? Buffer.from(JSON.stringify([first.created_at, first.position])).toString("base64url")
        : null;
    store.preloadMessages(page);
    const handoffs = this.projectHandoffs(page);
    const messages = page.map(({ position, ...row }, index) => ({
      ...this.message(row, store),
      ...(row.work_id && handoffs.has(row.work_id) && (row.role === "user" ||
          (row.role === "assistant" && row.work_id.startsWith("persona-message-") && page[index - 1]?.work_id !== row.work_id))
        ? { projectHandoffs: handoffs.get(row.work_id) } : {}),
      position: position as number | null,
    }));
    // Native replies do not use these legacy previews. Probe the settings index
    // before reading work rows, but still honor previews left by older hosts.
    if (!before && this.store.statement(
      "SELECT 1 FROM settings WHERE key GLOB 'live-response:*' LIMIT 1",
    ).get()) {
      const answered = new Set(
        messages
          .filter((row: { role: string }) => row.role === "assistant")
          .map((row) => row.work_id),
      );
      for (const work of store.all(
        "work",
        "status NOT IN ('completed','failed','cancelled','interrupted','rolled_back','blocked')",
      )) {
        const preview = !answered.has(work.id) ? store.get(`live-response:${work.id}`) : null;
        if (
          preview?.text &&
          !messages.some((row: { id: string }) => row.id === `${work.id}:result`)
        )
          messages.push({
            ...this.message(
              {
                id: `${work.id}:result`,
                project_id: work.project_id,
                role: "assistant",
                text: preview.text,
                work_id: work.id,
                created_at: preview.createdAt,
                streaming: true,
              },
              store,
            ),
            position: null,
          });
      }
    }
    if (!before)
      messages.sort((a: { created_at: string }, b) => a.created_at.localeCompare(b.created_at));
    return { messages, hasOlder, cursor };
  }
  work(row: WorkRow, store = reader(this.store), full = false) {
    const { prompt: _prompt, credential_id: _credentialId, ...work } = row;
    const selections = (store.selections ??= acceptedSelections(store)),
      providers = store.get("discovery")?.providers ?? [];
    const workers = store.get(`workers:${row.id}`, []).map((worker) => {
      const { provider, model, reasoning } = workerIdentity(worker, selections, providers);
      return provider
        ? {
            ...worker,
            providerInstanceId: provider.instanceId,
            driverKind: provider.driverKind,
            providerName: provider.name,
            model,
            ...(reasoning ? { reasoning } : {}),
          }
        : worker;
    });
    const activity = JSON.parse(row.activity) as Activity[];
    const controlId = store.get(`provider-current-control:${row.id}`),
      control = controlId ? store.all("work", "id=?", controlId)[0] : null;
    return {
      ...work,
      kind:
        requestProgress(store, row.id) || recordedOwner(store, row.id) || workers.length
          ? "assignment"
          : "chat",
      source: store.get(`work-source:${row.id}`),
      environmentId: store.get(`work-environment:${row.id}`),
      workerEnvironmentId: workerEnvironment(store, row.id),
      retainedCoordinator: Boolean(store.get(`runtime-retired:${row.coordinator_id}`)),
      goal: goalView(store, row),
      goalWorkId: recordedOwner(store, row.id),
      request: full ? work.request : work.request.slice(0, 1000),
      result: full ? work.result : (work.result?.slice(0, 2000) ?? null),
      detailAvailable: true,
      activity: full
        ? activity
        : activity.slice(-8).map((item) => ({ ...item, text: item.text?.slice(0, 600) })),
      threadActivity: store.get(`work-source:${row.id}`)?.backend === "tot-t3" ? activity : [],
      execution: workExecution(
        { ...row, ...(control?.run_id ? { run_id: control.run_id } : {}), workers },
        store.get(`run-state:${control?.id ?? row.id}`),
      ),
      outcome: (() => {
        if (!store.queueByWorkId) {
          const map = new Map<string, unknown>();
          for (const item of store.get("queue", [])) {
            if (item && typeof item.workId === "string" && !map.has(item.workId))
              map.set(item.workId, item);
          }
          store.queueByWorkId = map;
        }
        return store.queueByWorkId.get(row.id) ?? null;
      })(),
      usage: {
        availability: "unavailable",
        reason: "The supported T3 thread API does not expose per-run tokens or cost.",
      },
      workers,
    };
  }
  read(topics = Object.keys(fields)) {
    const store = reader(this.store),
      result: FeedValue = {};
    for (const topic of topics) {
      if (topic === "messages") {
        const { messages, ...history } = this.messages(MESSAGE_WINDOW, null, store);
        Object.assign(result, { messages, history });
      }
      // The feed never shows a work row's saved coordinator prompt; skipping it avoids reading megabytes per update.
      if (topic === "work") {
        const workRows = this.store
          .statement(`SELECT ${FEED_WORK_COLUMNS} FROM work ORDER BY created_at DESC`)
          .all() as unknown as WorkRow[];
        store.preloadWork(workRows, (id) => !this.workCache.has(id));
        result.work = workRows
          .filter((row) => store.get(`work-kind:${row.id}`) !== "provider-control")
          .map((row) => this.cachedWork(row, store));
      }
      if (topic === "agents") {
        const inventory = this.agents();
        result.agents = { ...inventory, agents: currentAgents(this.store, inventory.agents) };
      }
      if (topic === "pendingInputs") {
        result.pendingInputs = this.pendingInputs.view();
        result.browserSignIns = this.browserSignIns();
      }
      if (topic === "pullRequests") result.pullRequests = store.get("pull-request-cards", []);
      if (topic === "releases")
        result.releases = releaseEvents(store, workerEnvironmentIds(this.t3));
      if (topic === "knowledge") result.knowledge = store.all("knowledge");
      if (topic === "personas") result.personasRevision = store.get("act-as-revision");
      if (topic === "routines") result.routineRuns = routineTimeline(store);
      if (topic === "preferences") {
        result.preferences = this.preferences(store);
        // Lets the web app offer only what this host will accept; older hosts omit it.
        result.companionChoices = companionChoices;
      }
      if (topic === "discovery")
        result.discovery = this.t3.roles?.discovery() ?? store.get("discovery");
      if (topic === "hapstack") result.hapstack = this.hapstack.view();
      if (topic === "connection") {
        const c = this.t3.connection(),
          coordinator =
            this.t3.roles?.ownedProjects && !this.provider?.active()
              ? this.provider?.chat.view()
              : this.provider?.view(),
          source = this.t3.roles?.current() ?? this.t3,
          saved = store.get(source.selectionKey);
        const {
          projectId: _projectId,
          projectTitle: _projectTitle,
          ...selection
        } = saved ?? {
          projectId: undefined,
          projectTitle: undefined,
        };
        const discovery = source.catalog();
        const model = discovery?.providers
          .find((p) => p.providerInstanceId === saved?.providerId)
          ?.models.find((m) => m.id === saved?.modelId);
        Object.assign(result, {
          instanceId: this.pairing.instanceId,
          projectExecution: this.t3.roles?.ownedProjects ? "tot" : undefined,
          service: { version: this.serviceVersion, ...this.serviceIdentity },
          coordinator: coordinator
            ? { ...coordinator, workerStream: this.workerStream.view() }
            : null,
          coordinatorPolicy: this.provider?.active()
            ? {
                hash: coordinator?.policy?.hash ?? this.provider.session()?.instructionHash,
                reminderHash: null,
              }
            : this.engine.policy(),
          runtime: this.t3.roles?.view() ?? null,
          connection: c
            ? {
                owner: c.owner,
                endpoint: c.endpoint,
                environmentId: c.environmentId,
                label: c.label,
                version: c.version,
                expiresAt: c.expiresAt,
                scope: c.scope,
              }
            : null,
          connectionError: this.t3.roles?.ownedProjects
            ? (store.get("tot-project-error") ?? store.get("connectionError"))
            : store.get("connectionError"),
          selection: saved
            ? {
                ...selection,
                options: saved.options ?? (model ? modelOptions(model) : {}),
                runtimeMode: saved.runtimeMode ?? discovery?.runtimeMode ?? "approval-required",
                scope: "workspace",
              }
            : null,
          local: typeof this.local === "function" ? this.local() : this.local,
          t3PublicEndpoint: this.t3PublicEndpoint,
          dataDir: this.dataDir,
        });
        if (coordinator?.backend === "tot-t3") {
          const selected = store.get("chat-selection");
          result.selection = selected
            ? { ...selected, scope: "workspace", providerTitle: selected.providerId }
            : null;
        } else if (this.provider?.active()) {
          const selected = store.get("provider-selection");
          result.selection = selected
            ? {
                scope: "workspace",
                providerId: selected.profileId,
                providerTitle: "Codex CLI",
                modelId: selected.modelId,
                modelTitle: selected.modelId,
                options: { reasoningEffort: selected.effort, serviceTier: selected.serviceTier },
                runtimeMode: selected.runtimeMode,
              }
            : null;
        }
      }
    }
    return result;
  }
  private cachedWork(row: WorkRow, store: ProjectionRead) {
    const cached = this.workCache.get(row.id);
    if (cached) return cached.value;
    const dependencies = new Set([`work:${row.id}`, "settings:queue"]);
    const tracked = {
      ...store,
      get: (key: string, fallback?: unknown) => {
        dependencies.add(`settings:${key}`);
        return store.get(key, fallback);
      },
      all: (table: string, where?: string, ...args: unknown[]) => {
        dependencies.add(`${table}:${where === "id=?" && args.length === 1 ? args[0] : "*"}`);
        return store.all(table as "work", where, ...(args as never[]));
      },
    } as ProjectionRead;
    const value = this.work(row, tracked);
    store.selections = tracked.selections;
    store.queueByWorkId = tracked.queueByWorkId;
    this.workCache.set(row.id, { value, dependencies });
    return value;
  }
}
const same = (a: unknown, b: unknown) =>
  a === b ||
  (Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((row, index) => row === b[index])) ||
  JSON.stringify(a) === JSON.stringify(b);
function entities(before: Entity[], after: Entity[], patches = false): EntityDelta {
  const old = new Map(before.map((row) => [row.id, row])),
    next = new Set(after.map((row) => row.id));
  const upsert: Entity[] = [],
    textPatches: NonNullable<EntityDelta["patches"]> = [];
  for (const row of after) {
    const previous = old.get(row.id);
    if (same(previous, row)) continue;
    if (
      patches &&
      previous &&
      typeof row.text === "string" &&
      typeof previous.text === "string" &&
      Object.keys(previous).every((key) => key in row)
    ) {
      let prefix = 0;
      while (
        prefix < previous.text.length &&
        prefix < row.text.length &&
        previous.text[prefix] === row.text[prefix]
      )
        prefix++;
      if (
        prefix &&
        prefix < previous.text.length &&
        /[\uD800-\uDBFF]/.test(previous.text[prefix - 1])
      )
        prefix--;
      const patch: NonNullable<EntityDelta["patches"]>[number] = {
        id: row.id,
        baseLength: prefix,
        text: row.text.slice(prefix),
      };
      for (const [key, value] of Object.entries(row))
        if (!["id", "text"].includes(key) && !same(value, previous[key])) patch[key] = value;
      textPatches.push(patch);
    } else upsert.push(row);
  }
  return {
    upsert,
    remove: before.filter((row) => !next.has(row.id)).map((row) => row.id),
    ...(textPatches.length ? { patches: textPatches } : {}),
  };
}
export function changeTopics(table: string, key = "") {
  if (/^(native-mcp:|project-route:)/.test(key)) return ["hapstack", "work"];
  if (/^act-as-(delivered:(project-bot|persona-handoff):|result:persona:)/.test(key)) return ["messages"];
  if (key === "act-as-revision") return ["personas"];
  if (table === "routines" || table === "routine-runs") return ["routines"];
  if (/^act-as-(routine|runs|outcome):/.test(key)) return ["routines"];
  if (table === "messages") return ["messages"];
  if (table === "work") return ["work", "messages", "routines"];
  if (table === "knowledge" || /^memory[-:]|^profile/.test(key)) return ["knowledge"];
  if (key.startsWith("chat-run:")) return ["messages"];
  // Stream bookkeeping no view reads: rebuilding state for it would run on every backend event.
  if (
    /^(chat-(cursor|message-work|message-input|intake|native-child|upload):|worker-stream-cursor:)/.test(
      key,
    )
  )
    return [];
  if (
    /^(chat-|provider-|coordinator-backend|worker-stream|connection:|discovery:|selection:|managed-runtime$|runtime-)/.test(
      key,
    )
  )
    return ["connection", "discovery", "work"];
  if (key === "connection" || key === "connectionError" || key === "selection")
    return ["connection", "agents"];
  if (key === "discovery") return ["discovery", "connection", "agents", "work"];
  if (key === "preferences") return ["preferences", "connection"];
  if (key === "ui-theme") return ["preferences"];
  if (key.startsWith("pending-input")) return ["pendingInputs", "agents"];
  if (/^release-|^shipment-cleanup:|^shipment-settlement:/.test(key)) return ["releases"];
  if (key === "pull-request-cards") return ["pullRequests"];
  if (/hapstack/.test(key)) return ["hapstack"];
  if (/^(message-|media-message:|photo:|artifacts:|artifact:|live-response:)/.test(key))
    return ["messages"];
  if (key.startsWith("workers:")) return ["work", "messages", "agents"];
  if (/^(goal:|request-progress:|work-goal:|request-owner:|owner-requests:|workers:|run-state:|stop:|send-intent:|queue$|work-)/.test(key))
    return ["work", "messages"];
  if (/^(paused-agents|agent-run-starts)/.test(key)) return ["agents"];
  return [];
}
export class StateFeed {
  projector: StateProjector;
  publish: (frame: ChangeFrame) => void;
  rev: number;
  value: FeedValue;
  dirty: Set<string>;
  journal: JournalEntry[];
  bytes: number;
  unsubscribe: () => void;
  timer: ReturnType<typeof setTimeout> | null = null;

  constructor(projector: StateProjector, publish: (frame: ChangeFrame) => void) {
    this.projector = projector;
    this.publish = publish;
    this.rev = Date.now() * 1000;
    this.value = projector.read();
    this.dirty = new Set();
    this.journal = [];
    this.bytes = 0;
    this.unsubscribe = projector.store.subscribe((table, key: string | undefined) =>
      this.invalidate(changeTopics(table, key)),
    );
  }
  // A rebuild waits at least twice as long as the last one took, so a busy store cannot keep the
  // host recomputing back to back; an idle host still publishes within 50ms.
  private lastReadMs = 0;
  invalidate(topics: string[]) {
    for (const topic of topics) if (topic in fields) this.dirty.add(topic);
    if (this.dirty.size && !this.timer)
      this.timer = setTimeout(
        () => this.flush(),
        Math.min(1000, Math.max(50, this.lastReadMs * 2)),
      );
  }
  flush() {
    clearTimeout(this.timer ?? undefined);
    this.timer = null;
    if (!this.dirty.size) return;
    const requested = [...this.dirty];
    this.dirty.clear();
    const started = performance.now();
    const update = this.projector.read(requested);
    this.lastReadMs = performance.now() - started;
    const topics = requested.filter((topic) =>
      fields[topic].some((key: string | number) => !same(this.value[key], update[key])),
    );
    if (!topics.length) return;
    const before = this.value;
    this.value = { ...before, ...update };
    const entry: JournalEntry = { from: this.rev, to: ++this.rev, topics, before: {}, bytes: 0 };
    for (const topic of topics) for (const key of fields[topic]) entry.before[key] = before[key];
    entry.bytes = Buffer.byteLength(JSON.stringify(entry.before));
    this.journal.push(entry);
    this.bytes += entry.bytes;
    while (this.journal.length > 100 || this.bytes > 4 * 1024 * 1024) {
      const removed = this.journal.shift();
      this.bytes -= removed!.bytes;
    }
    this.publish({ rev: this.rev, revision: this.rev, topics, scopes: topics });
  }
  snapshot(limit = MESSAGE_WINDOW) {
    this.flush();
    if (limit === MESSAGE_WINDOW) return { ...this.value, rev: this.rev, revision: this.rev };
    const { messages, ...history } = this.projector.messages(limit);
    return { ...this.value, messages, history, rev: this.rev, revision: this.rev };
  }
  delta(since: unknown, patches = false) {
    this.flush();
    if (
      typeof since !== "number" ||
      !Number.isSafeInteger(since) ||
      since > this.rev ||
      (since !== this.rev && !this.journal.some((entry) => entry.from === since))
    )
      throw Object.assign(new Error("Refresh the conversation snapshot to resume updates."), {
        status: 410,
      });
    const entries = this.journal.filter((entry: { from: number }) => entry.from >= since),
      topics = [...new Set(entries.flatMap((entry) => entry.topics))];
    const result: FeedValue = { rev: this.rev, revision: this.rev, topics, scopes: topics };
    for (const topic of topics) {
      const first = entries.find((entry: { topics: unknown[] }) => entry.topics.includes(topic));
      if (topic === "messages" || topic === "work")
        result[topic] = entities(
          first!.before[topic] as Entity[],
          this.value[topic] as Entity[],
          patches && topic === "messages",
        );
      else for (const key of fields[topic]) result[key] = this.value[key];
      if (topic === "messages") result.history = this.value.history;
    }
    return result;
  }
  close() {
    clearTimeout(this.timer ?? undefined);
    this.unsubscribe();
  }
}
