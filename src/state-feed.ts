import { botName } from './bot-name.ts';
import { goalView } from './goal-progress.ts';
import { workExecution } from './work-execution.ts';
import { modelOptions } from './model-options.ts';
import { messageArtifacts } from './artifacts.ts';
import { photoView } from './photos.ts';
import { releaseEvents } from './releases.ts';
import { workerEnvironment } from './connections.ts';
import { acceptedSelections, workSummary, workerIdentity } from './work-summary.ts';
import type { Store } from './store.ts';
import type { Coordinators } from './chat/coordinators.ts';
import type { Engine } from './engine.ts';
import type { HapstackUpdates } from './hapstack-updates.ts';
import type { Pairing } from './pairing.ts';
import type { PendingInputConnections } from './pending-input.ts';
import type { WorkerStream } from './provider/worker-stream.ts';

export const MESSAGE_WINDOW = 150;

/** The embedded T3 client already owns chat activity and provider setup, including its history. */
export function nativeStateView(value                  ) {
  const result = { ...value };
  if (Array.isArray(value.work)) result.work = value.work.filter((work: { kind: string; })                    => work.kind === 'assignment');
  else if (value.work) {
    const upsert = value.work.upsert ?? [];
    result.work = { ...value.work, upsert: upsert.filter((work: { kind: string; })                    => work.kind === 'assignment'), remove: [...new Set([...(value.work.remove ?? []), ...upsert.filter((work: { kind: string; })                    => work.kind !== 'assignment').map((work) => work.id)])] };
  }
  if (value.coordinator) result.coordinator = { ...value.coordinator, catalog: null, handoff: null };
  return result;
}
const fields = {
  messages: ['messages', 'history'], work: ['work'], agents: ['agents'], pendingInputs: ['pendingInputs'],
  pullRequests: ['pullRequests'], releases: ['releases'], knowledge: ['knowledge'], preferences: ['preferences'],
  connection: ['connection', 'connectionError', 'selection', 'instanceId', 'service', 'coordinatorPolicy', 'runtime', 'coordinator', 'local', 't3PublicEndpoint', 'dataDir'],
  discovery: ['discovery'], hapstack: ['hapstack'], workSummary: ['workSummary'],
};
const fail = (message: string|undefined)                   => { throw Object.assign(new Error(message), { status: 400 }); };
export function pageLimit(value: string|null             , fallback = MESSAGE_WINDOW) {
  const limit = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) fail('Choose a message limit from 1 to 500.');
  return limit;
}
function reader(store) {
  const settings = new Map();
  // One read's memo; `selections` is filled on first use.
  return { ...store, selections: null, db: store.db, all: store.all.bind(store), get(key, fallback = null) {
    if (!settings.has(key)) settings.set(key, store.get(key));
    return settings.get(key) ?? fallback;
  } };
}
const FEED_WORK_COLUMNS = 'id, project_id, coordinator_id, request, status, thread_id, run_id, message_id, result, error, activity, created_at, updated_at';
export class StateProjector {
  constructor(options) { Object.assign(this, options); }
  nativeBootstrap(session) {
    const connection = this.t3.connection(), selection = this.store.get('chat-selection');
    return { ...this.read(['preferences']), instanceId: this.pairing.instanceId, service: { version: this.serviceVersion, ...this.serviceIdentity },
      connection: connection ? { endpoint: connection.endpoint, environmentId: connection.environmentId, label: connection.label, version: connection.version, expiresAt: connection.expiresAt, scope: connection.scope } : null,
      selection, discovery: null, harnessPending: true,
      coordinator: { backend: 'tot-t3', nativeClient: true, selection, session: { id: session.id, epoch: session.epoch, environmentId: session.environmentId, threadId: session.threadId, state: session.state, activeRunId: session.activeRunId }, error: this.store.get('chat-connection-error') } };
  }
  message(row, store       ) {
    const source = store.get(`message-source:${row.id}`);
    return { ...row, delivery: row.role === 'user' && row.work_id ? store.get(`send-intent:${row.work_id}`) : null,
      reply_to_message_id: store.get(`message-reply:${row.id}`), reply_to: store.get(`message-reply-target:${row.id}`),
      response_event_at: store.get(`message-final:${row.id}`)?.eventAt ?? null, run_id: source?.runId ?? null,
      streaming: source?.streaming ?? row.streaming ?? false, artifacts: messageArtifacts(store, row),
      photos: store.get(`message-photos:${row.id}`, []).map((id) => store.get(`photo:${id}`)).filter(Boolean).map(photoView) };
  }
  messages(limit = MESSAGE_WINDOW, before = null, store = reader(this.store)) {
    let boundary = null;
    if (before) {
      try { boundary = JSON.parse(Buffer.from(before, 'base64url').toString()); } catch { fail('Invalid history cursor.'); }
      if (!Array.isArray(boundary) || typeof boundary[0] !== 'string' || !Number.isSafeInteger(boundary[1]) || boundary[1] < 1) fail('Invalid history cursor.');
    }
    const rows = this.store.db.prepare(`SELECT rowid AS position,* FROM messages ${boundary ? 'WHERE (created_at < ? OR (created_at = ? AND rowid < ?))' : ''} ORDER BY created_at DESC,rowid DESC LIMIT ?`)
      .all(...(boundary ? [boundary[0], boundary[0], boundary[1]] : []), limit + 1);
    const hasOlder = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    const first = page[0];
    const cursor = hasOlder && first ? Buffer.from(JSON.stringify([first.created_at, first.position])).toString('base64url') : null;
    const seen = new Set(page.filter((row) => store.get(`message-source:${row.id}`)?.itemId).map((row) => `${row.work_id}\0${row.text}`));
    const messages = page.filter((row) => row.id !== `${row.work_id}:result` || !seen.has(`${row.work_id}\0${row.text}`)).map(({ position, ...row }) => this.message(row, store));
    if (!before) {
      const answered = new Set(messages.filter((row: { role: string; })                    => row.role === 'assistant').map((row) => row.work_id));
      for (const work of store.all('work', "status NOT IN ('completed','failed','cancelled','interrupted','rolled_back','blocked')")) {
        const preview = !answered.has(work.id) && store.get(`live-response:${work.id}`);
        if (preview?.text && !messages.some((row: { id: string; })                  => row.id === `${work.id}:result`)) messages.push(this.message({ id: `${work.id}:result`, project_id: work.project_id, role: 'assistant', text: preview.text, work_id: work.id, created_at: preview.createdAt, streaming: true }, store));
      }
      messages.sort((a: { created_at: string; }                         , b) => a.created_at.localeCompare(b.created_at));
    }
    return { messages, hasOlder, cursor };
  }
  work(row, store = reader(this.store), full = false) {
    const { prompt, credential_id, ...work } = row;
    const selections = store.selections ??= acceptedSelections(store), providers = store.get('discovery')?.providers ?? [];
    const workers = store.get(`workers:${row.id}`, []).map((worker) => {
      const { provider, model } = workerIdentity(worker, selections, providers);
      return provider ? { ...worker, providerInstanceId: provider.instanceId, driverKind: provider.driverKind, providerName: provider.name, model } : worker;
    });
    const activity = JSON.parse(row.activity);
    const controlId = store.get(`provider-current-control:${row.id}`), control = controlId && store.all('work', 'id=?', controlId)[0];
    return { ...work, kind: store.get(`goal:${row.id}`) || store.get(`work-goal:${row.id}`) || workers.length ? 'assignment' : 'chat', source: store.get(`work-source:${row.id}`), environmentId: store.get(`work-environment:${row.id}`), workerEnvironmentId: workerEnvironment(store, row.id), retainedCoordinator: Boolean(store.get(`runtime-retired:${row.coordinator_id}`)), goal: goalView(store, row), goalWorkId: store.get(`work-goal:${row.id}`), request: full ? work.request : work.request.slice(0, 1000), result: full ? work.result : work.result?.slice(0, 2000) ?? null,
      detailAvailable: true, activity: full ? activity : activity.slice(-8).map((item) => ({ ...item, text: item.text?.slice(0, 600) })),
      threadActivity: store.get(`work-source:${row.id}`)?.backend === 'tot-t3' ? activity : [],
      execution: workExecution({ ...row, ...(control?.run_id ? { run_id: control.run_id } : {}), workers }, store.get(`run-state:${control?.id ?? row.id}`)),
      outcome: store.get('queue', []).find((item) => item.workId === row.id) ?? null,
      usage: { availability: 'unavailable', reason: 'The supported T3 thread API does not expose per-run tokens or cost.' }, workers };
  }
  read(topics = Object.keys(fields)) {
    const store = reader(this.store), result = {};
    for (const topic of topics) {
      if (topic === 'messages') { const { messages, ...history } = this.messages(MESSAGE_WINDOW, null, store); Object.assign(result, { messages, history }); }
      // The feed never shows a work row's saved coordinator prompt; skipping it avoids reading megabytes per update.
      if (topic === 'work') result.work = this.store.statement(`SELECT ${FEED_WORK_COLUMNS} FROM work ORDER BY created_at DESC`).all().filter((row) => store.get(`work-kind:${row.id}`) !== 'provider-control').map((row) => this.work(row, store));
      if (topic === 'agents') result.agents = this.agents();
      if (topic === 'pendingInputs') result.pendingInputs = this.pendingInputs.view();
      if (topic === 'workSummary') result.workSummary = workSummary(store, this.pendingInputs.view());
      if (topic === 'pullRequests') result.pullRequests = store.get('pull-request-cards', []);
      if (topic === 'releases') result.releases = releaseEvents(store, this.t3.connection()?.environmentId);
      if (topic === 'knowledge') result.knowledge = store.all('knowledge');
      if (topic === 'preferences') result.preferences = { theme: 'system', customInstructions: '', detailedReplies: false, progressUpdates: true, favoriteModels: [], hapstack: true, appearance: 'orbit', color: 'blue', nickname: 'Tot', motion: true, ...store.get('preferences'), nickname: botName(store) };
      if (topic === 'discovery') result.discovery = this.t3.roles?.discovery() ?? store.get('discovery');
      if (topic === 'hapstack') result.hapstack = this.hapstack.view();
      if (topic === 'connection') {
        const c = this.t3.connection(), source = this.t3.roles?.current() ?? this.t3, saved = store.get(source.selectionKey);
        const { projectId, projectTitle, ...selection } = saved ?? {};
        const discovery = source.catalog();
        const model = discovery?.providers.find((p) => p.providerInstanceId === saved?.providerId)?.models.find((m) => m.id === saved?.modelId);
        Object.assign(result, { instanceId: this.pairing.instanceId, service: { version: this.serviceVersion, ...this.serviceIdentity }, coordinator: this.provider ? { ...this.provider.view(), workerStream: this.workerStream.view() } : null, coordinatorPolicy: this.provider?.active() ? { hash: this.provider.view().policy?.hash ?? this.provider.session()?.instructionHash, reminderHash: null } : this.engine.policy(), runtime: this.t3.roles?.view() ?? null,
          connection: c ? { endpoint: c.endpoint, environmentId: c.environmentId, label: c.label, version: c.version, expiresAt: c.expiresAt, scope: c.scope } : null,
          connectionError: store.get('connectionError'), selection: saved ? { ...selection, options: saved.options ?? (model ? modelOptions(model) : {}), runtimeMode: saved.runtimeMode ?? discovery?.runtimeMode ?? 'approval-required', scope: 'workspace' } : null,
          local: typeof this.local === 'function' ? this.local() : this.local, t3PublicEndpoint: this.t3PublicEndpoint, dataDir: this.dataDir });
        if (this.provider?.view().backend === 'tot-t3') {
          const selected = store.get('chat-selection');
          result.selection = selected ? { ...selected, scope: 'workspace', providerTitle: selected.providerId } : null;
        } else if (this.provider?.active()) {
          const selected = store.get('provider-selection');
          result.selection = selected ? { scope: 'workspace', providerId: selected.profileId, providerTitle: 'Codex CLI', modelId: selected.modelId, modelTitle: selected.modelId, options: { reasoningEffort: selected.effort, serviceTier: selected.serviceTier }, runtimeMode: selected.runtimeMode } : null;
        }
      }
    }
    return result;
  }
}
const same = (a: unknown         , b) => a === b || JSON.stringify(a) === JSON.stringify(b);
function entities(before, after, patches = false) {
  const old = new Map(before.map((row) => [row.id, row])), next = new Set(after.map((row) => row.id));
  const upsert = [], textPatches = [];
  for (const row of after) {
    const previous = old.get(row.id);
    if (same(previous, row)) continue;
    if (patches && previous && typeof row.text === 'string' && typeof previous.text === 'string' && Object.keys(previous).every(key => key in row)) {
      let prefix = 0;
      while (prefix < previous.text.length && prefix < row.text.length && previous.text[prefix] === row.text[prefix]) prefix++;
      if (prefix && prefix < previous.text.length && /[\uD800-\uDBFF]/.test(previous.text[prefix - 1])) prefix--;
      const patch = { id: row.id, baseLength: prefix, text: row.text.slice(prefix) };
      for (const [key, value] of Object.entries(row)) if (!['id', 'text'].includes(key) && !same(value, previous[key])) patch[key] = value;
      textPatches.push(patch);
    } else upsert.push(row);
  }
  return { upsert, remove: before.filter((row: { id: unknown; })                   => !next.has(row.id)).map((row) => row.id), ...(textPatches.length ? { patches: textPatches } : {}) };
}
// The work summary derives from these records; see work-summary.js.
const SUMMARY_SOURCES = /^(task-wake:|task-budget-wait:|focused-scope:|worker-wake:|task-lifecycle:|task-review:|task-target:|task-cleanup-owner:|task-resume-authorization:|shipment-cleanup:|release-source:|release-coverages$|work-goal:|work-kind:|workers:|goal:|stop:|provider-outcome:|worker-report:|pending-input|ordered-work$|release-events$|pull-request-cards$|discovery$)/;
export function changeTopics(table: string        , key = '') {
  const topics = feedTopics(table, key);
  return table === 'work' || SUMMARY_SOURCES.test(key) ? [...topics, 'workSummary'] : topics;
}
function feedTopics(table: string        , key: string        ) {
  if (table === 'messages') return ['messages'];
  if (table === 'work') return ['work', 'messages'];
  if (table === 'knowledge' || /^memory[-:]|^profile/.test(key)) return ['knowledge'];
  // Stream bookkeeping no view reads: rebuilding state for it would run on every backend event.
  if (/^chat-(cursor|run|message-work|message-input|intake|native-child|upload):/.test(key)) return [];
  if (/^(chat-|provider-|coordinator-backend|worker-stream|connection:|discovery:|selection:|managed-runtime$|runtime-)/.test(key)) return ['connection', 'discovery', 'work'];
  if (key === 'connection' || key === 'connectionError' || key === 'selection') return ['connection', 'agents'];
  if (key === 'discovery') return ['discovery', 'connection', 'agents'];
  if (key === 'preferences') return ['preferences', 'connection'];
  if (/^pending-input/.test(key)) return ['pendingInputs', 'agents'];
  if (/^release-|^shipment-cleanup:|^shipment-settlement:/.test(key)) return ['releases'];
  if (key === 'pull-request-cards') return ['pullRequests'];
  if (/hapstack/.test(key)) return ['hapstack'];
  if (/^(message-|media-message:|photo:|artifacts:|artifact:|live-response:)/.test(key)) return ['messages'];
  if (/^(goal:|work-goal:|workers:|run-state:|stop:|send-intent:|queue$|work-)/.test(key)) return ['work', 'messages'];
  if (/^(paused-agents|agent-run-starts)/.test(key)) return ['agents'];
  return [];
}
export class StateFeed {
  projector;
  publish;
  rev;
  value;
  dirty;
  journal;
  bytes;
  unsubscribe;

  constructor(projector: StateProjector                , publish) {
    this.projector = projector; this.publish = publish; this.rev = Date.now() * 1000;
    this.value = projector.read(); this.dirty = new Set(); this.journal = []; this.bytes = 0;
    this.unsubscribe = projector.store.subscribe((table, key: string|undefined                  ) => this.invalidate(changeTopics(table, key)));
  }
  invalidate(topics: string[]          ) {
    for (const topic of topics) if (topic in fields) this.dirty.add(topic);
    if (this.dirty.size && !this.timer) this.timer = setTimeout(() => this.flush(), 50);
  }
  flush() {
    clearTimeout(this.timer); this.timer = null;
    if (!this.dirty.size) return;
    const requested = [...this.dirty]; this.dirty.clear();
    const update = this.projector.read(requested), topics = requested.filter(topic => fields[topic].some((key: string|number)                => !same(this.value[key], update[key])));
    if (!topics.length) return;
    const before = this.value;
    this.value = { ...before, ...update };
    const entry = { from: this.rev, to: ++this.rev, topics, before: {} };
    for (const topic of topics) for (const key of fields[topic]) entry.before[key] = before[key];
    entry.bytes = Buffer.byteLength(JSON.stringify(entry.before));
    this.journal.push(entry); this.bytes += entry.bytes;
    while (this.journal.length > 100 || this.bytes > 4 * 1024 * 1024) {
      const removed = this.journal.shift(); this.bytes -= removed.bytes;
    }
    this.publish({ rev: this.rev, revision: this.rev, topics, scopes: topics });
  }
  snapshot(limit = MESSAGE_WINDOW) {
    this.flush();
    if (limit === MESSAGE_WINDOW) return { ...this.value, rev: this.rev, revision: this.rev };
    const { messages, ...history } = this.projector.messages(limit);
    return { ...this.value, messages, history, rev: this.rev, revision: this.rev };
  }
  delta(since: unknown         , patches = false) {
    this.flush();
    if (!Number.isSafeInteger(since) || since > this.rev || (since !== this.rev && !this.journal.some((entry) => entry.from === since))) throw Object.assign(new Error('Refresh the conversation snapshot to resume updates.'), { status: 410 });
    const entries = this.journal.filter((entry: { from: number; })                    => entry.from >= since), topics = [...new Set(entries.flatMap((entry) => entry.topics))];
    const result = { rev: this.rev, revision: this.rev, topics, scopes: topics };
    for (const topic of topics) {
      const first = entries.find((entry: { topics: unknown[]; })                         => entry.topics.includes(topic));
      if (topic === 'messages' || topic === 'work') result[topic] = entities(first.before[topic], this.value[topic], patches && topic === 'messages');
      else for (const key of fields[topic]) result[key] = this.value[key];
      if (topic === 'messages') result.history = this.value.history;
    }
    return result;
  }
  close() { clearTimeout(this.timer); this.unsubscribe(); }
}
