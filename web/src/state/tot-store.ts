import { createContext, useContext } from "react";

import {
  ApiError,
  getJson,
  post,
  isConnected,
  type Agent,
  type AgentsResponse,
  type ChatMessage,
  type Knowledge,
  type PendingInput,
  type PullRequest,
  type ReleaseEvent,
  type TotState,
  type Work,
} from "@/lib/api";
import {
  canUseNativeClient,
  currentMachine,
  subscribeChanges,
  type ChangeEvent,
} from "@/lib/machines";
import { desktopBridge } from "@/lib/workbench-bridge";
import { refreshPersonas } from "@/lib/act-as";
import {
  applyThreadFrame,
  EMPTY_LIVE_THREAD,
  liveReplyMessage,
  retireLiveThread,
  type LiveActivity,
  type LiveThread,
  type ThreadFrame,
} from "@/lib/live-thread";
import {
  Outbox,
  outgoingEcho,
  type OutgoingDraft,
  type OutgoingMessage,
} from "@/hooks/use-outgoing-messages";
import { openNativeConversation } from "@/lib/native-bootstrap";
import { watchForeground } from "@/lib/chat/foreground";
import { arrayElementsEqual, share, shallowEqual, shareKeyed } from "@/state/share";
import { resumeProjectAgent, type ResumeReceipt } from "@/lib/agent-resume";
import type { AgentTerminalState } from "../../../src/shared/agent-terminal-summary.ts";
import {
  activeHostUpdate,
  sameHostUpdate,
  type HostUpdateNotice,
} from "../../../src/shared/host-update.ts";

export type EntityTable<T extends { id: string }> = {
  readonly ids: readonly string[];
  readonly byId: ReadonlyMap<string, T>;
};

/** Everything in a snapshot that is not a growing list. Components that need setup, connection or model facts read this. */
export type Meta = Omit<
  TotState,
  | "messages"
  | "work"
  | "knowledge"
  | "pullRequests"
  | "releases"
  | "pendingInputs"
  | "history"
  | "agents"
  | "rev"
  | "revision"
>;

export type AgentsData = {
  readonly agents: Agent[];
  readonly paused: Agent[];
  readonly errors: AgentsResponse["errors"];
  readonly projectActivity: AgentsResponse["projectActivity"];
};

export type HistoryState = {
  readonly hasOlder: boolean;
  readonly cursor: string | null;
  readonly loading: boolean;
  readonly error: string | null;
};

export type TotClientState = {
  readonly loaded: boolean;
  readonly error: string | null;
  readonly live: boolean;
  readonly hostUpdate: HostUpdateNotice | null;
  /** The service revision of the last applied snapshot or delta, when the service reports one. */
  readonly rev: number | null;
  /** True once the service has sent a revisioned event, so topics (not polling) say when agents changed. */
  readonly topicFeed: boolean;
  /** False once the T3 connection's expiry time has passed. */
  readonly connected: boolean;
  readonly meta: Meta | null;
  /** Loaded older pages followed by the service's message window, in storage order. */
  readonly messages: ChatMessage[];
  /** Durable ids followed by unacknowledged outgoing echoes. */
  readonly messageIds: readonly string[];
  /** Durable messages and echoes, by id. */
  readonly messageById: ReadonlyMap<string, ChatMessage>;
  readonly history: HistoryState;
  /** Messages retained beyond the service's window because the reader loaded earlier pages. */
  readonly olderCount: number;
  readonly work: Work[];
  readonly workById: ReadonlyMap<string, Work>;
  /** Changes only when a work item's id or status does; drives the agents refresh on services without topics. */
  readonly workSignature: string;
  readonly pendingInputs: PendingInput[];
  readonly pullRequests: PullRequest[];
  readonly releases: ReleaseEvent[];
  readonly knowledge: Knowledge[];
  readonly outgoing: EntityTable<OutgoingMessage>;
  readonly echoes: ChatMessage[];
  /** Tot's in-flight turn, straight from its backend's thread stream. */
  readonly thread: LiveThread;
  /** Streaming replies the durable transcript does not hold yet. */
  readonly liveReplies: ChatMessage[];
  readonly agents: AgentsData | null;
  readonly agentsError: string | null;
  readonly terminals: AgentTerminalState | null;
};

const EMPTY: never[] = [];
const initial: TotClientState = {
  terminals: null,
  loaded: false,
  error: null,
  live: false,
  hostUpdate: null,
  rev: null,
  topicFeed: false,
  connected: false,
  meta: null,
  messages: EMPTY,
  messageIds: EMPTY,
  messageById: new Map(),
  history: { hasOlder: false, cursor: null, loading: false, error: null },
  olderCount: 0,
  work: EMPTY,
  workById: new Map(),
  workSignature: "",
  pendingInputs: EMPTY,
  pullRequests: EMPTY,
  releases: EMPTY,
  knowledge: EMPTY,
  outgoing: { ids: EMPTY, byId: new Map() },
  echoes: EMPTY,
  thread: EMPTY_LIVE_THREAD,
  liveReplies: EMPTY,
  agents: null,
  agentsError: null,
};

type Snapshot = TotState;
type TextPatch = { id: string; baseLength: number; text: string } & Partial<ChatMessage>;
type EntityDelta<T> = { upsert?: T[]; remove?: string[]; patches?: TextPatch[] };
type Delta = {
  rev?: number;
  revision?: number;
  topics?: string[];
  messages?: EntityDelta<ChatMessage>;
  work?: EntityDelta<Work>;
  history?: { hasOlder: boolean; cursor: string | null };
} & Record<string, unknown>;
type Lists = {
  pendingInputs: PendingInput[];
  pullRequests: PullRequest[];
  releases: ReleaseEvent[];
  knowledge: Knowledge[];
};
type Page = { messages: ChatMessage[]; hasOlder: boolean; cursor: string | null };
/** One loaded older page: the boundary it was read before, and the ids it holds. */
type LoadedPage = {
  before: string | null;
  ids: string[];
  hasOlder: boolean;
  cursor: string | null;
};

const LIST_KEYS = ["pendingInputs", "pullRequests", "releases", "knowledge"] as const;
const DELTA_ENVELOPE = new Set([
  "rev",
  "revision",
  "topics",
  "scopes",
  "messages",
  "work",
  "history",
  "agents",
]);
const PAGE_SIZE = 100;
/** Older pages beyond this many retained messages are dropped once the reader is back at the end. */
export const RETAINED_MESSAGES = 600;
const agentKey = (agent: Agent) => `${agent.threadId}:${agent.runId ?? ""}`;
const revisionOf = (value: { rev?: number; revision?: number }) =>
  typeof value.rev === "number"
    ? value.rev
    : typeof value.revision === "number"
      ? value.revision
      : null;

/**
 * One normalized client store. Every fetch result is reconciled against the previous state so
 * unchanged entities keep their identity; selectors then skip components whose slice did not move.
 *
 * Messages are the service's bounded window plus any older pages the reader loaded. The window
 * follows the service (snapshot, then deltas); loaded pages are never dropped by a window change.
 */
export class TotStore {
  private state = initial;
  private readonly listeners = new Set<() => void>();
  private readonly outbox: Outbox;
  private inflight: Promise<void> | null = null;
  private again = false;
  private frame: { cancel: () => void } | null = null;
  private applying = false;
  /** The next read must be a full snapshot (the event was `{}`, a restart was seen, or a delta could not apply). */
  private needFull = true;
  private deltaUnsupported = false;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private agentsInflight: Promise<void> | null = null;
  private agentResumeRevision = 0;
  private agentResumes = new Map<string, { before: Agent; after: Agent; revision: number }>();
  private agentsAgain = false;
  private agentsEnabled = false;
  private startupGeneration = 0;
  private startupAbort: AbortController | null = null;
  private startupRetry: ReturnType<typeof setTimeout> | undefined;
  private stopChanges: (() => void) | null = null;
  private settledHostUpdate: HostUpdateNotice | null = null;
  private stopFocus: (() => void) | null = null;
  private durableById: ReadonlyMap<string, ChatMessage> = new Map();
  /** The service's message window, and the older pages the reader loaded ahead of it (oldest first). */
  private window: ChatMessage[] = [];
  private older: ChatMessage[] = [];
  private pages: LoadedPage[] = [];
  private serverHistory = { hasOlder: false, cursor: null as string | null };
  private evictedBoundary: { hasOlder: boolean; cursor: string | null } | null = null;
  private outgoingSource: OutgoingMessage[] | null = null;
  private thread: LiveThread = EMPTY_LIVE_THREAD;
  /** The service's work list before live activity is merged in. */
  private durableWork: Work[] = [];
  private replyMessages = new WeakMap<
    object,
    { durable: ChatMessage | undefined; message: ChatMessage }
  >();

  /** One stable message object per reply update: live text over its durable row, or a live row of its own. */
  private replyMessage(reply: LiveThread["replies"][number]) {
    const durable = this.durableById.get(reply.id),
      cached = this.replyMessages.get(reply);
    if (cached && cached.durable === durable) return cached.message;
    const message = durable
      ? { ...durable, text: reply.text, streaming: reply.streaming }
      : liveReplyMessage(reply);
    this.replyMessages.set(reply, { durable, message });
    return message;
  }

  constructor() {
    this.outbox = new Outbox(
      () => ({ snapshot: this.state.meta, messageById: this.durableById }),
      () => {
        if (!this.applying) this.rebuildEchoes();
      },
    );
    this.state = this.withOutbox(initial);
  }

  getState = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private commit(next: TotClientState) {
    if (next === this.state) return;
    const personasChanged = next.meta?.personasRevision !== this.state.meta?.personasRevision;
    this.state = next;
    if (personasChanged) void refreshPersonas();
    for (const listener of Array.from(this.listeners)) listener();
  }

  private set(patch: Partial<TotClientState>) {
    this.commit({ ...this.state, ...patch });
  }

  private hostUpdateDesktop() {
    const machine = currentMachine();
    if (machine && machine.endpoint !== location.origin) return undefined;
    return desktopBridge()?.observeHostUpdate;
  }

  observeHostUpdate = (notice: HostUpdateNotice) => {
    const instanceId = currentMachine()?.instanceId ?? this.state.meta?.instanceId;
    if (instanceId && instanceId !== notice.instanceId) return;
    const active = activeHostUpdate(notice);
    if (active && sameHostUpdate(this.settledHostUpdate, notice)) return;
    if (!active && notice.request) this.settledHostUpdate = notice;
    const previous = this.state.hostUpdate;
    const same = sameHostUpdate(previous, notice);
    const next = active || (notice.request?.phase === "completed" && same) ? notice : null;
    if (same && previous?.request?.phase === next?.request?.phase) return;
    if (next || previous) this.set({ hostUpdate: next });
    void this.hostUpdateDesktop()?.(notice).catch(() => {});
    if (
      next?.request?.phase === "completed" &&
      (!canUseNativeClient() || !this.state.meta?.coordinator?.session)
    ) {
      this.needFull = true;
      void this.refresh().then(() => {
        if (this.state.live && !this.state.error) this.finishHostUpdate(next);
      });
    }
  };

  finishHostUpdate = (notice: HostUpdateNotice) => {
    if (
      this.state.hostUpdate?.request?.phase === "completed" &&
      sameHostUpdate(this.state.hostUpdate, notice)
    )
      this.set({ hostUpdate: null });
  };

  /** Starts the live connection and the first read. Safe to call again after `stop`. */
  start() {
    const generation = ++this.startupGeneration;
    this.startupAbort?.abort();
    const abort = new AbortController();
    this.startupAbort = abort;
    clearTimeout(this.startupRetry);
    this.stopFocus?.();
    const refreshOnReturn = () => {
      if (!document.hidden) this.start();
    };
    this.stopFocus = watchForeground({ window, document }, refreshOnReturn);
    const hydrate = () => {
      if (generation !== this.startupGeneration) return;
      this.needFull = true;
      void this.refresh();
      this.stopChanges?.();
      let opened = false;
      this.stopChanges = subscribeChanges(
        (event) => {
          if (generation === this.startupGeneration) this.onChange(event);
        },
        (live) => {
          if (generation !== this.startupGeneration) return;
          if (this.state.live !== live) this.set({ live });
          if (!live && activeHostUpdate(this.state.hostUpdate))
            void this.hostUpdateDesktop()?.(null).catch(() => {});
          if (live && opened) {
            this.needFull = true;
            void this.refresh();
          }
          if (live) opened = true;
        },
        (frame) => {
          if (generation === this.startupGeneration) this.onThread(frame);
        },
        canUseNativeClient(),
        (terminals) => {
          if (generation === this.startupGeneration) this.set({ terminals });
        },
        (notice) => {
          if (generation === this.startupGeneration) this.observeHostUpdate(notice);
        },
      );
    };
    if (!canUseNativeClient()) {
      hydrate();
      return;
    }
    void openNativeConversation(abort.signal)
      .then((shell) => {
        if (generation !== this.startupGeneration) return;
        if (!shell) {
          hydrate();
          return;
        }
        const current = this.state.meta;
        // Bootstrap is a minimal first-paint shell, not a refresh snapshot. Applying it
        // to the same loaded conversation clears projects/work and re-enters hydration.
        if (
          !this.state.loaded ||
          current?.instanceId !== shell.instanceId ||
          current?.coordinator?.session?.environmentId !==
            shell.coordinator?.session?.environmentId ||
          current?.coordinator?.session?.threadId !== shell.coordinator?.session?.threadId
        )
          this.applySnapshot(shell);
        // The conversation stream and shell metadata have independent identities/cursors.
        // Fetch metadata alongside the stream, rather than waiting for its round trip first.
        hydrate();
        window.dispatchEvent(new Event("tot-native-ready"));
      })
      .catch((error) => {
        if (generation !== this.startupGeneration) return;
        if (error instanceof ApiError && [404, 405, 501].includes(error.status)) hydrate();
        else
          this.set({
            error: error instanceof Error ? error.message : "Tot could not open its conversation.",
          });
        if (!(error instanceof ApiError && [401, 403].includes(error.status)))
          this.startupRetry = setTimeout(() => this.start(), 2000);
      });
  }

  stop() {
    this.startupGeneration++;
    this.startupAbort?.abort();
    clearTimeout(this.startupRetry);
    this.stopFocus?.();
    this.stopFocus = null;
    this.stopChanges?.();
    this.stopChanges = null;
    this.frame?.cancel();
    this.frame = null;
    clearTimeout(this.expiry);
  }

  /** A thread event from Tot's backend: applied at once, like T3's client applies its thread stream. */
  private onThread(frame: ThreadFrame) {
    this.thread = applyThreadFrame(this.thread, frame);
    this.commit(this.withOutbox(this.state));
  }

  // ---- refresh: one request in flight, at most one trailing, frames coalesced -------------

  /** An SSE frame: fold it into the next frame-aligned refresh. `{}` and missing fields mean "everything". */
  private onChange(event: ChangeEvent) {
    const known = this.state.rev;
    const revision = event.revision;
    if (revision === undefined) this.needFull = true;
    else {
      if (!this.state.topicFeed) this.set({ topicFeed: true });
      // An unrelated or lower revision (a restart picks a new epoch) cannot be resumed by a delta.
      if (known !== null && revision < known) this.needFull = true;
      // The applied state already includes this change.
      else if (known !== null && revision <= known && !this.inflight) return;
    }
    if (this.agentsEnabled && !event.scopes) void this.loadAgents();
    if (this.frame) return;
    let done = false;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      this.frame = null;
      void this.refresh();
    };
    if (document.hidden) timer = setTimeout(run, 50);
    else {
      raf = requestAnimationFrame(run);
      timer = setTimeout(run, 120);
    }
    this.frame = {
      cancel: () => {
        done = true;
        cancelAnimationFrame(raf);
        clearTimeout(timer);
      },
    };
  }

  /** Brings the store up to date now. Callers during an in-flight read share one trailing read. */
  refresh = (): Promise<void> => {
    if (this.inflight) {
      this.again = true;
      return this.inflight;
    }
    this.inflight = (async () => {
      do {
        this.again = false;
        const generation = this.startupGeneration;
        try {
          // eslint-disable-next-line react-doctor/async-await-in-loop -- one sync runs at a time and repeats while newer refresh requests arrived
          await this.sync();
        } catch (e) {
          if (generation !== this.startupGeneration) continue;
          const message = e instanceof Error ? e.message : "Tot is not reachable.";
          if (this.state.error !== message) this.set({ error: message });
        }
      } while (this.again);
    })().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  };

  /** A delta when the service can give one for our revision, otherwise a full snapshot. */
  private async sync() {
    const generation = this.startupGeneration;
    const signal = AbortSignal.any([
      AbortSignal.timeout(15000),
      ...(this.startupAbort ? [this.startupAbort.signal] : []),
    ]);
    const since = this.state.rev;
    if (!this.needFull && since !== null && !this.deltaUnsupported) {
      try {
        const delta = await getJson<Delta>(
          `/api/state/delta?since=${since}&patches=1${canUseNativeClient() ? "&native=1" : ""}`,
          { signal },
        );
        if (generation !== this.startupGeneration) return;
        // Patches describe a change from exactly `since`; anything moved in the meantime needs a full read.
        if (this.state.rev === since && this.applyDelta(delta)) return;
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        // 410: the cursor expired. 404/405/501: an older service without deltas. Either way, read a snapshot.
        if (e.status !== 410) {
          if (e.status === 404 || e.status === 405 || e.status === 501)
            this.deltaUnsupported = true;
          else throw e;
        }
      }
    }
    this.needFull = false;
    const snapshot = await getJson<Snapshot>(
      canUseNativeClient() ? "/api/state?native=1" : "/api/state",
      { signal },
    );
    if (generation === this.startupGeneration) this.applySnapshot(snapshot);
  }

  // ---- reconcile ------------------------------------------------------------------------------

  private applySnapshot(raw: Snapshot) {
    const revision = revisionOf(raw);
    const {
      messages = [],
      work = [],
      knowledge = [],
      pullRequests = [],
      releases = [],
      pendingInputs = [],
      history,
      agents,
      rev: _rev,
      revision: _revision,
      ...rest
    } = raw;
    const fresh = revision !== null && this.state.rev !== null && revision < this.state.rev;
    if (fresh) this.dropOlder();
    this.keepOlderAround(messages);
    this.window = share(this.window, messages) as ChatMessage[];
    this.serverHistory = { hasOlder: Boolean(history?.hasOlder), cursor: history?.cursor ?? null };
    this.integrate({
      fresh,
      rev: revision,
      meta: rest as Meta,
      work,
      lists: { knowledge, pullRequests, releases, pendingInputs },
      agents,
    });
  }

  /** Applies a delta. Returns false when it cannot be applied exactly, so the caller reads a full snapshot. */
  private applyDelta(delta: Delta) {
    const revision = revisionOf(delta);
    if (revision === null) return false;
    const current = this.state;
    if (!current.meta) return false;
    let meta: Meta = current.meta;
    const lists: Lists = {
      pendingInputs: current.pendingInputs,
      pullRequests: current.pullRequests,
      releases: current.releases,
      knowledge: current.knowledge,
    };
    for (const [key, value] of Object.entries(delta)) {
      if (DELTA_ENVELOPE.has(key)) continue;
      if ((LIST_KEYS as readonly string[]).includes(key))
        (lists as Record<string, unknown>)[key] = value;
      else meta = { ...meta, [key]: value };
    }
    // Deltas apply to the service's own list, not the view with live activity merged in.
    let work = this.durableWork;
    if (delta.work) {
      const byId = new Map(work.map((item) => [item.id, item]));
      const added: Work[] = [];
      for (const item of delta.work.upsert ?? []) {
        if (byId.has(item.id)) byId.set(item.id, item);
        else added.push(item);
      }
      // The service lists work newest first. A just-sent request is strictly newest, so it goes on
      // top without re-reading the whole snapshot; any other new item's place is the service's call.
      const newest = work[0]?.created_at ?? "";
      if (added.some((item) => !(item.created_at > newest))) return false;
      for (const id of delta.work.remove ?? []) byId.delete(id);
      work = [...added.sort((a, b) => b.created_at.localeCompare(a.created_at)), ...byId.values()];
    }
    if (delta.messages && !this.applyMessageDelta(delta.messages)) return false;
    // Loaded older pages own the cursor; only a reader at the window's edge follows the service.
    if (delta.history && !this.older.length)
      this.serverHistory = {
        hasOlder: Boolean(delta.history.hasOlder),
        cursor: delta.history.cursor ?? null,
      };
    this.integrate({
      fresh: false,
      rev: revision,
      meta,
      work,
      lists,
      agents: delta.agents as AgentsResponse | undefined,
    });
    return true;
  }

  private applyMessageDelta(delta: EntityDelta<ChatMessage>) {
    const window = this.window.slice();
    const older = this.older.slice();
    const windowIndex = new Map(window.map((message, index) => [message.id, index]));
    const olderIndex = new Map(older.map((message, index) => [message.id, index]));
    for (const patch of delta.patches ?? []) {
      const { id, baseLength, text, ...fields } = patch;
      const inWindow = windowIndex.get(id);
      const target = inWindow !== undefined ? window : older;
      const index = inWindow ?? olderIndex.get(id);
      if (index === undefined) return false;
      const prior = target[index];
      if (prior.text.length < baseLength) return false;
      target[index] = { ...prior, ...fields, text: prior.text.slice(0, baseLength) + text };
    }
    for (const row of delta.upsert ?? []) {
      const inWindow = windowIndex.get(row.id);
      if (inWindow !== undefined) window[inWindow] = row;
      else if (olderIndex.has(row.id)) older[olderIndex.get(row.id)!] = row;
      else {
        windowIndex.set(row.id, window.length);
        window.push(row);
      }
    }
    const removed = new Set(delta.remove ?? []);
    if (removed.size) {
      // Removal means "left the window", not "deleted". Without older pages it trims the window. With
      // them, the rows join the older run so no gap opens between the pages and the window.
      const leaving = window.filter((message) => removed.has(message.id));
      if (this.older.length) {
        older.push(...leaving);
        const last = this.pages.at(-1);
        if (last) last.ids.push(...leaving.map((message) => message.id));
      }
      this.window = share(
        this.window,
        window.filter((message) => !removed.has(message.id)),
      ) as ChatMessage[];
    } else this.window = share(this.window, window) as ChatMessage[];
    this.older = share(this.older, older) as ChatMessage[];
    return true;
  }

  /** Keeps loaded older pages through a full snapshot when the new window still lines up with them. */
  private keepOlderAround(window: ChatMessage[]) {
    if (!this.older.length) return;
    const before = [...this.older, ...this.window];
    const first = window[0];
    const at = first ? before.findIndex((message) => message.id === first.id) : -1;
    if (at <= 0) {
      this.dropOlder();
      return;
    }
    const inWindow = new Set(window.map((message) => message.id));
    const kept = before.slice(0, at).filter((message) => !inWindow.has(message.id));
    const keptIds = new Set(kept.map((message) => message.id));
    this.older = share(this.older, kept) as ChatMessage[];
    this.pages = this.pages
      .map((page) => ({ ...page, ids: page.ids.filter((id) => keptIds.has(id)) }))
      .filter((page) => page.ids.length);
    if (!this.older.length) this.dropOlder();
  }

  private dropOlder() {
    this.older = [];
    this.pages = [];
    this.evictedBoundary = null;
  }

  /** The history the reader sees: the oldest loaded page's boundary, or the service's for the bare window. */
  private currentHistory(): { hasOlder: boolean; cursor: string | null } {
    if (this.evictedBoundary) return this.evictedBoundary;
    const oldest = this.pages[0];
    return oldest ? { hasOlder: oldest.hasOlder, cursor: oldest.cursor } : this.serverHistory;
  }

  /** Builds the next state from the stores' current window, older pages and the incoming fields. */
  private integrate(input: {
    fresh: boolean;
    rev: number | null;
    meta: Meta;
    work: Work[];
    lists: Lists;
    agents?: AgentsResponse;
  }) {
    const old = this.state;
    const prev = input.fresh ? initial : old;
    const meta = share(prev.meta, input.meta);
    const nextMessages = share(
      prev.messages,
      this.older.length ? [...this.older, ...this.window] : this.window,
    ) as ChatMessage[];
    const nextWork = share(prev.work, input.work) as Work[];
    this.durableWork = input.work;
    this.durableById =
      nextMessages === prev.messages && !input.fresh
        ? this.durableById
        : new Map(nextMessages.map((message) => [message.id, message]));
    const workChanged = nextWork !== prev.work;
    const signature = workChanged
      ? nextWork.map((item) => `${item.id}:${item.status}`).join("|")
      : prev.workSignature;
    const history = this.currentHistory();
    const nextAgents = input.agents ? this.reconcileAgents(input.agents) : old.agents;
    const base: TotClientState = {
      ...prev,
      loaded: true,
      error: null,
      rev: input.rev,
      connected: isConnected(meta),
      meta,
      messages: nextMessages,
      history:
        prev.history.hasOlder === history.hasOlder &&
        prev.history.cursor === history.cursor &&
        !prev.history.error
          ? prev.history
          : { ...prev.history, ...history, error: null },
      olderCount: this.older.length,
      work: nextWork,
      workById: workChanged ? new Map(nextWork.map((item) => [item.id, item])) : prev.workById,
      workSignature: signature,
      pendingInputs: share(prev.pendingInputs, input.lists.pendingInputs),
      pullRequests: share(prev.pullRequests, input.lists.pullRequests),
      releases: share(prev.releases, input.lists.releases),
      knowledge: share(prev.knowledge, input.lists.knowledge),
      live: old.live,
      hostUpdate: old.hostUpdate?.instanceId === meta.instanceId ? old.hostUpdate : null,
      topicFeed: old.topicFeed || input.rev !== null,
      agents: nextAgents,
      agentsError: input.agents ? null : old.agentsError,
    };
    this.applying = true;
    this.state = base;
    try {
      this.outbox.prune();
    } finally {
      this.applying = false;
    }
    const result = this.withOutbox(base, old);
    // Nothing moved: keep the old state object so no subscriber is woken.
    this.state = old;
    this.commit(shallowEqual(result, old) ? old : result);
    this.armExpiry(meta.connection?.expiresAt);
  }

  /** Recomputes the echo rows and the id list from the outbox and the durable transcript. */
  private withOutbox(base: TotClientState, previous: TotClientState = this.state): TotClientState {
    const entries = this.outbox.pending();
    const echoes = share(
      previous.echoes,
      entries.map((entry) => outgoingEcho(entry, this.durableById)),
    ) as ChatMessage[];
    const ids = [...base.messages.map((message) => message.id), ...echoes.map((echo) => echo.id)];
    const messageIds = arrayElementsEqual(previous.messageIds, ids) ? previous.messageIds : ids;
    const byId =
      echoes === previous.echoes && base.messages === previous.messages
        ? previous.messageById
        : new Map<string, ChatMessage>([
            ...this.durableById,
            ...echoes.map((echo) => [echo.id, echo] as const),
          ]);
    const outgoing =
      this.outbox.entries === this.outgoingSource ? previous.outgoing : this.outgoingTable();
    return this.withThread({ ...base, echoes, messageIds, messageById: byId, outgoing }, previous);
  }

  /** Overlays the in-flight turn: live reply text over its durable row (or as a new row) and live activity on its work. */
  private withThread(base: TotClientState, previous: TotClientState): TotClientState {
    const thread = (this.thread = retireLiveThread(
      this.thread,
      this.durableById,
      this.durableWork,
    ));
    // Rebuild from service data even for thread-only events: `base.work` may still hold
    // the previous live overlay, including entries that just moved or retired.
    const work = share(
      previous.work,
      thread.activity.length
        ? withLiveActivity(this.durableWork, thread.activity)
        : this.durableWork,
    ) as Work[];
    base = {
      ...base,
      work,
      workById: work === base.work ? base.workById : new Map(work.map((item) => [item.id, item])),
    };
    if (!thread.replies.length && !thread.activity.length)
      return { ...base, thread, liveReplies: EMPTY };
    const liveReplies = share(
      previous.liveReplies,
      thread.replies
        .filter((reply) => !this.durableById.has(reply.id))
        .map((reply) => this.replyMessage(reply)),
    );
    const messageIds = liveReplies.length
      ? [...base.messageIds, ...liveReplies.map((reply) => reply.id)]
      : base.messageIds;
    const messageById = new Map(base.messageById);
    for (const reply of thread.replies) {
      messageById.set(reply.id, this.replyMessage(reply));
    }
    return {
      ...base,
      thread,
      liveReplies,
      messageIds: arrayElementsEqual(previous.messageIds, messageIds)
        ? previous.messageIds
        : messageIds,
      messageById,
    };
  }

  private outgoingTable(): EntityTable<OutgoingMessage> {
    const entries = this.outbox.entries;
    this.outgoingSource = entries;
    return {
      ids: entries.map((entry) => entry.id),
      byId: new Map(entries.map((entry) => [entry.id, entry])),
    };
  }

  private rebuildEchoes() {
    this.commit(this.withOutbox(this.state));
  }

  private armExpiry(expiresAt: number | undefined) {
    clearTimeout(this.expiry);
    if (!expiresAt) return;
    const delay = expiresAt - Date.now();
    if (delay <= 0 || delay > 2 ** 31 - 1) return;
    this.expiry = setTimeout(() => {
      const meta = this.state.meta;
      const connected = meta ? isConnected(meta) : false;
      if (connected !== this.state.connected) this.set({ connected });
    }, delay + 50);
  }

  // ---- history ---------------------------------------------------------------------------------

  /**
   * Reads the next older page and merges it ahead of what is loaded. Messages already held are not duplicated.
   * A reset or cursor change while the read is in flight drops that page and clears loading.
   */
  loadEarlier = async () => {
    const { history } = this.state;
    if (history.loading || !history.hasOlder || !history.cursor) return;
    const requestedGeneration = this.startupGeneration;
    const requestedCursor = history.cursor;
    const stillCurrent = () =>
      this.startupGeneration === requestedGeneration &&
      this.state.history.cursor === requestedCursor;
    const discardStalePage = () => {
      if (stillCurrent()) return false;
      this.set({ history: { ...this.state.history, loading: false } });
      return true;
    };
    this.set({ history: { ...history, loading: true, error: null } });
    try {
      const signal = AbortSignal.any([
        AbortSignal.timeout(15000),
        ...(this.startupAbort ? [this.startupAbort.signal] : []),
      ]);
      const page = await getJson<Page>(
        `/api/messages?before=${encodeURIComponent(requestedCursor)}&limit=${PAGE_SIZE}`,
        { signal },
      );
      if (discardStalePage()) return;
      const held = new Set([...this.older, ...this.window].map((message) => message.id));
      const fresh = page.messages.filter((message) => !held.has(message.id));
      this.older = share(this.older, [...fresh, ...this.older]) as ChatMessage[];
      this.evictedBoundary = null;
      this.pages.unshift({
        before: requestedCursor,
        ids: fresh.map((message) => message.id),
        hasOlder: Boolean(page.hasOlder),
        cursor: page.cursor ?? null,
      });
      this.set({ history: { ...this.state.history, loading: false } });
      this.integrate({
        fresh: false,
        rev: this.state.rev,
        meta: this.state.meta!,
        work: this.durableWork,
        lists: this.state,
      });
    } catch (e) {
      if (discardStalePage()) return;
      this.set({
        history: {
          ...this.state.history,
          loading: false,
          error: e instanceof Error ? e.message : "Earlier messages could not be loaded.",
        },
      });
    }
  };

  /**
   * Drops the oldest loaded pages beyond the retained budget. Call it only while the reader is at the end
   * of the conversation, where removing messages from the top moves nothing they can see.
   */
  trimHistory = () => {
    if (!this.pages.length || this.window.length + this.older.length <= RETAINED_MESSAGES) return;
    let total = this.window.length + this.older.length;
    let boundary: { hasOlder: boolean; cursor: string | null } | null = null;
    const dropped = new Set<string>();
    while (this.pages.length && total > RETAINED_MESSAGES) {
      const page = this.pages.shift()!;
      for (const id of page.ids) dropped.add(id);
      total -= page.ids.length;
      boundary = { hasOlder: true, cursor: page.before };
    }
    if (!boundary) return;
    this.evictedBoundary = this.pages.length ? boundary : null;
    // With every page gone the service's own cursor applies again, so read it fresh.
    if (!this.pages.length) this.needFull = true;
    this.older = share(
      this.older,
      this.older.filter((message) => !dropped.has(message.id)),
    ) as ChatMessage[];
    this.integrate({
      fresh: false,
      rev: this.state.rev,
      meta: this.state.meta!,
      work: this.durableWork,
      lists: this.state,
    });
  };

  // ---- outgoing ------------------------------------------------------------------------------

  send = (draft: OutgoingDraft, onStaged: (entry: OutgoingMessage) => void) =>
    this.outbox.send(draft, onStaged);
  retryMessage = (id: string) => this.outbox.retry(id);

  // ---- agents ----------------------------------------------------------------------------------

  /** Whether anything wants the agents snapshot kept current (the connection is up). */
  setAgentsEnabled(enabled: boolean) {
    this.agentsEnabled = enabled;
  }

  /** `/api/agents`, reconciled by thread and run so an unchanged poll commits nothing. */
  loadAgents = (): Promise<void> => {
    if (this.agentsInflight) {
      this.agentsAgain = true;
      return this.agentsInflight;
    }
    this.agentsInflight = (async () => {
      try {
        do {
          this.agentsAgain = false;
          // eslint-disable-next-line react-doctor/async-await-in-loop -- one agents read runs at a time and repeats while newer requests arrived
          const resumeRevision = this.agentResumeRevision;
          // One agents read runs at a time, repeating only when another refresh arrived during it.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          const data = await getJson<AgentsResponse>("/api/agents");
          this.applyAgents(data, resumeRevision);
        } while (this.agentsAgain);
      } catch (e) {
        const message = e instanceof Error ? e.message : "Could not refresh project activity.";
        if (this.state.agentsError !== message) this.set({ agentsError: message });
      } finally {
        this.agentsInflight = null;
      }
    })();
    return this.agentsInflight;
  };

  resumeAgent = (agent: Agent) =>
    resumeProjectAgent(agent, {
      send: (input) => post<ResumeReceipt>("/api/agent/resume", input),
      accepted: (before, receipt) => {
        const after = {
          ...before,
          runId: receipt.runId,
          status: receipt.status,
          resumable: false,
          stoppedByUser: false,
          startedAt: null,
          completedAt: null,
        };
        this.agentResumes.set(JSON.stringify([before.environmentId, agentKey(before)]), {
          before,
          after,
          revision: ++this.agentResumeRevision,
        });
        this.applyAgents(
          { ...(this.state.agents ?? { agents: [], paused: [], errors: [] }), checkedAt: "" },
          -1,
        );
      },
      refresh: () => Promise.all([this.loadAgents(), this.refresh()]),
    });

  private reconcileAgents(data: AgentsResponse, resumeRevision = -1): AgentsData {
    let active = data.agents ?? [],
      paused = data.paused ?? [];
    for (const [key, receipt] of this.agentResumes) {
      const sameThread = (agent: Agent) =>
        agent.threadId === receipt.before.threadId &&
        agent.environmentId === receipt.before.environmentId;
      const rows = [...active, ...paused].filter(sameThread);
      if (
        rows.some((agent) => agent.runId === receipt.after.runId) ||
        (resumeRevision >= receipt.revision &&
          !rows.some((agent) => agent.runId === receipt.before.runId))
      ) {
        this.agentResumes.delete(key);
        continue;
      }
      active = [...active.filter((agent) => !sameThread(agent)), receipt.after];
      paused = paused.filter((agent) => !sameThread(agent));
    }
    const previous = this.state.agents;
    const next: AgentsData = {
      agents: shareKeyed(previous?.agents, active, agentKey),
      paused: shareKeyed(previous?.paused, paused, agentKey),
      errors: share(previous?.errors, data.errors ?? []),
      projectActivity: share(previous?.projectActivity, data.projectActivity),
    };
    return previous &&
      previous.agents === next.agents &&
      previous.paused === next.paused &&
      previous.errors === next.errors &&
      previous.projectActivity === next.projectActivity
      ? previous
      : next;
  }

  private applyAgents(data: AgentsResponse, resumeRevision = -1) {
    const previous = this.state.agents;
    const agents = this.reconcileAgents(data, resumeRevision);
    if (agents !== previous || this.state.agentsError) this.set({ agents, agentsError: null });
  }

  clearAgents() {
    this.agentResumes.clear();
    if (this.state.agents || this.state.agentsError) this.set({ agents: null, agentsError: null });
  }
}

export const TotStoreContext = createContext<TotStore | null>(null);

export function useTotStore() {
  const store = useContext(TotStoreContext);
  if (!store) throw new Error("useTotStore needs TotStoreContext");
  return store;
}

/** Adds live activity to the work it belongs to. A live entry replaces its durable copy wherever that is filed. */
function withLiveActivity(work: Work[], activity: LiveActivity[]) {
  const byWork = new Map<string, LiveActivity[]>();
  for (const entry of activity)
    if (entry.workId) byWork.set(entry.workId, [...(byWork.get(entry.workId) ?? []), entry]);
  const ids = new Set(activity.map((entry) => entry.itemId));
  return work.map((item) => {
    const live = byWork.get(item.id) ?? [];
    const durable = item.threadActivity ?? [];
    if (!live.length && !durable.some((entry) => entry.itemId && ids.has(entry.itemId)))
      return item;
    return {
      ...item,
      threadActivity: [
        ...durable.filter((entry) => !entry.itemId || !ids.has(entry.itemId)),
        ...live.map(({ runId: _runId, workId: _workId, ...entry }) => entry),
      ],
    };
  });
}
