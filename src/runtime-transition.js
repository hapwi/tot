import { randomUUID } from 'node:crypto';
import { modelOptions, optionSelections } from './model-options.js';
import { workerEnvironment } from './connections.js';

const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back', 'idle']);
const modes = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];
const now = () => new Date().toISOString();
export const holdsDispatch = migration => migration && ['awaiting-quiescence', 'handoff-pending', 'handoff-accepted'].includes(migration.phase);

export function validateSelection(client, input) {
  const catalog = client.catalog(), environmentId = client.connection()?.environmentId;
  if (!environmentId || catalog?.environmentId !== environmentId) throw new Error('Refresh this exact environment’s catalog before choosing its coordinator.');
  if (input.environmentId && input.environmentId !== environmentId) throw new Error('The selection belongs to another environment.');
  const provider = catalog.providers.find(provider => provider.providerInstanceId === input.providerId);
  const model = provider?.models.find(model => model.id === input.modelId);
  if (!provider?.canRunChildTask || provider.enabled === false || !model || model.available === false) throw new Error('Choose an available exact provider instance and model from this coordinator environment.');
  const runtimeMode = input.runtimeMode ?? catalog.runtimeMode ?? 'approval-required';
  if (!modes.includes(runtimeMode) || modes.indexOf(runtimeMode) > modes.indexOf(catalog.runtimeMode ?? 'approval-required') || provider.runtimeModes && !provider.runtimeModes.includes(runtimeMode)) throw new Error('The selected access exceeds this environment’s grant or provider limits.');
  return { ...input, scope: 'workspace', environmentId, providerId: provider.providerInstanceId, providerTitle: provider.displayName ?? provider.driverKind, modelId: model.id, modelTitle: model.label ?? model.id, options: modelOptions(model, input.options ?? {}), runtimeMode };
}

export class RuntimeTransition {
  constructor(store, roles, engine, runtime, notify = () => {}) { Object.assign(this, { store, roles, engine, runtime, notify }); this.running = null; }
  async prepare(direction = 'managed') {
    if (!['managed', 'worker'].includes(direction) || direction === this.roles.current().role) throw new Error('Choose the other coordinator environment for this transition.');
    const previous = this.store.get('runtime-migration');
    if (previous && !['active', 'rolled-back'].includes(previous.phase)) {
      if (previous.direction !== direction) throw new Error('Finish or cancel the existing transition first.');
      return previous;
    }
    if (direction === 'managed') await this.runtime.observe();
    const target = this.roles[direction];
    await target.discover();
    const selection = validateSelection(target, this.store.get(target.selectionKey) ?? {});
    const fromEnvironment = this.roles.current().connection()?.environmentId;
    const toEnvironment = target.connection()?.environmentId;
    if (!fromEnvironment || !toEnvironment || fromEnvironment === toEnvironment) throw new Error('The transition needs two independently authorized environments.');
    const from = this.store.all('coordinators').filter(c => c.thread_id && this.store.get(`coordinator-environment:${c.id}`) === fromEnvironment && !this.store.get(`runtime-retired:${c.id}`))
      .map(c => ({ coordinatorId: c.id, environmentId: fromEnvironment, threadId: c.thread_id, projectId: c.project_id }));
    if (!from.length && this.store.all('work').length) throw new Error('The original coordinator binding could not be resolved.');
    const epoch = randomUUID();
    const coordinatorId = `runtime:${epoch}`;
    const workIds = this.store.all('work').filter(work => from.some(source => source.coordinatorId === work.coordinator_id)).map(work => work.id);
    const record = { epoch, phase: 'awaiting-quiescence', direction, from, to: { coordinatorId, environmentId: toEnvironment }, workIds, createdAt: now(), selection,
      title: `Tot runtime handoff ${epoch}`, error: null, previousEpoch: previous?.epoch ?? null };
    this.store.transaction(() => {
      if (this.roles.current().connection()?.environmentId !== fromEnvironment) throw new Error('The active coordinator changed while preparing its handoff.');
      if (previous) this.store.set(`runtime-migration:${previous.epoch}`, previous);
      this.store.set('runtime-migration', record);
      for (const work of this.store.all('work')) if (!work.run_id && from.some(source => source.coordinatorId === work.coordinator_id)) this.store.set(`runtime-held:${work.id}`, epoch);
    });
    this.notify();
    return record;
  }
  advance() {
    this.running ??= this.progress().catch(error => {
      const current = this.store.get('runtime-migration');
      if (current) this.store.set('runtime-migration', { ...current, error: error.message, observedAt: now() });
      this.notify();
      return this.store.get('runtime-migration');
    }).finally(() => { this.running = null; });
    return this.running;
  }
  async quiescent(record) {
    const cursors = [], sources = [], workers = new Map();
    for (const source of record.from) {
      const client = this.roles.forEnvironment(source.environmentId);
      const data = await client.call('t3_thread_read', { threadId: source.threadId, limit: 1, runLimit: 100, maxCharsPerItem: 1 });
      if (data.thread.threadId !== source.threadId || data.thread.projectId !== source.projectId) throw new Error('The original coordinator identity changed.');
      if (data.thread.activeRunId || data.thread.pendingRequestCount || !terminal.has(data.thread.status)) throw new Error(`The original coordinator ${source.threadId} still has active work or a pending decision.`);
      const pending = await client.call('t3_pending_request_list', { threadId: source.threadId });
      if (!Array.isArray(pending.requestIds) || pending.requestIds.length) throw new Error('The original coordinator has pending or unverifiable questions.');
      sources.push({ ...source, latestRunId: data.thread.latestRunId, observedAt: now() });
      for (const work of this.store.all('work', 'coordinator_id=?', source.coordinatorId)) {
        if (work.credential_id && !work.run_id || this.store.get(`completion-intent:${work.id}`)?.phase === 'pending') throw new Error('An original source send has uncertain acceptance. Reconcile it before cutover.');
        const unfinished = !['completed', 'cancelled', 'rolled_back'].includes(work.status) || !work.result;
        let runStatus = null;
        if (unfinished && work.run_id && !this.store.get(`stop:${work.id}`)) {
          const run = data.recentRuns?.find(run => run.runId === work.run_id) ?? await client.call('t3_thread_wait', { threadId: source.threadId, runId: work.run_id, timeoutMs: 1 });
          if (!terminal.has(run?.status)) throw new Error('An accepted original coordinator run is not terminal.');
          runStatus = run.status;
        }
        cursors.push({ workId: work.id, environmentId: source.environmentId, coordinatorId: source.coordinatorId, threadId: work.thread_id, runId: work.run_id, messageId: work.message_id,
          runStatus, position: this.store.get(`work-position:${work.id}`, 0), threadPosition: this.store.get(`thread-position:${work.thread_id}`, 0), send: this.store.get(`send-intent:${work.id}`), stopped: Boolean(this.store.get(`stop:${work.id}`)) });
        for (const worker of unfinished ? this.store.get(`workers:${work.id}`, []) : []) {
          if (worker.environmentId !== workerEnvironment(this.store, work.id)) throw new Error('An accepted worker has an unverifiable environment.');
          workers.set(JSON.stringify([worker.environmentId, worker.threadId, worker.runId]), { ...worker, workId: work.id });
        }
      }
      let cursor = 0, pages = 0;
      const descendants = new Set([source.threadId]), rows = [];
      do {
        const page = await client.call('t3_thread_list', { projectId: source.projectId, includeSubagents: true, limit: 100, cursor });
        rows.push(...page.threads); cursor = page.nextCursor;
        if (++pages > 20 && cursor != null) throw new Error('Coordinator child inspection is incomplete.');
      } while (cursor != null);
      for (let i = 0; i < rows.length; i++) for (const row of rows) if (descendants.has(row.parentThreadId)) descendants.add(row.threadId);
      if (rows.some(row => row.threadId !== source.threadId && descendants.has(row.threadId) && (row.activeRunId || row.pendingRequestCount || !terminal.has(row.status)))) throw new Error('The original coordinator still owns an active or waiting child.');
    }
    const projectRows = new Map();
    for (const worker of workers.values()) {
      const client = this.roles.forEnvironment(worker.environmentId);
      const data = await client.call('t3_thread_read', { threadId: worker.threadId, limit: 1, runLimit: 100, maxCharsPerItem: 1 });
      if (data.thread.threadId !== worker.threadId || data.thread.projectId !== worker.projectId || !worker.runId) throw new Error('An accepted worker identity is incomplete.');
      const run = data.recentRuns?.find(run => run.runId === worker.runId) ?? await client.call('t3_thread_wait', { threadId: worker.threadId, runId: worker.runId, timeoutMs: 1 });
      if (data.thread.activeRunId || data.thread.pendingRequestCount || !terminal.has(run?.status)) throw new Error(`Accepted worker ${worker.threadId} is still active or waiting.`);
      worker.status = run.status;
      worker.completedAt = run.completedAt ?? worker.completedAt;
      const pending = await client.call('t3_pending_request_list', { threadId: worker.threadId });
      if (!Array.isArray(pending.requestIds) || pending.requestIds.length) throw new Error('An accepted worker has pending or unverifiable questions.');
      const key = JSON.stringify([worker.environmentId, worker.projectId]);
      if (!projectRows.has(key)) {
        let cursor = 0, pages = 0; const rows = [];
        do {
          const page = await client.call('t3_thread_list', { projectId: worker.projectId, includeSubagents: true, limit: 100, cursor });
          rows.push(...page.threads); cursor = page.nextCursor;
          if (++pages > 20 && cursor != null) throw new Error('Accepted worker child inspection is incomplete.');
        } while (cursor != null);
        projectRows.set(key, rows);
      }
      const rows = projectRows.get(key), descendants = new Set([worker.threadId]);
      for (let i = 0; i < rows.length; i++) for (const row of rows) if (descendants.has(row.parentThreadId)) descendants.add(row.threadId);
      if (rows.some(row => row.threadId !== worker.threadId && descendants.has(row.threadId) && (row.activeRunId || row.pendingRequestCount || !terminal.has(row.status)))) throw new Error('An accepted worker still owns active or waiting children.');
    }
    return { sources, cursors, workers: [...workers.values()], queue: this.store.get('queue', []), observedAt: now() };
  }
  async progress() {
    let record = this.store.get('runtime-migration');
    if (!holdsDispatch(record)) return record;
    const target = this.roles.forEnvironment(record.to.environmentId);
    if (target.connection().expiresAt <= Date.now()) throw new Error('Renew the target coordinator authorization before continuing its handoff.');
    if (record.phase === 'awaiting-quiescence') {
      const snapshot = await this.quiescent(record);
      record = { ...record, snapshot, phase: 'handoff-pending', error: null };
      this.store.set('runtime-migration', record);
    }
    let coordinator = this.store.all('coordinators', 'id=?', record.to.coordinatorId)[0];
    if (!coordinator) this.store.transaction(() => {
      coordinator = { id: record.to.coordinatorId, project_id: '__workspace__', selection: JSON.stringify(record.selection), title: record.title, thread_id: null, launch_state: 'new' };
      this.store.put('coordinators', coordinator);
      this.store.set(`coordinator-environment:${coordinator.id}`, record.to.environmentId);
    });
    const provisional = { id: `handoff:${record.epoch}`, coordinator_id: coordinator.id };
    this.store.set(`work-environment:${provisional.id}`, record.to.environmentId);
    const threadId = await this.engine.ensureThread(provisional);
    coordinator = this.store.all('coordinators', 'id=?', coordinator.id)[0];
    if (!record.handoff) {
      const clientRequestId = `tot-runtime-${record.epoch}`;
      const history = this.store.all('messages', '1 ORDER BY created_at DESC,rowid DESC LIMIT 60').reverse().map(({ role, text, work_id }) => ({ role, text: text.slice(0, 3000), workId: work_id }));
      const unfinished = this.store.all('work').filter(work => record.workIds.includes(work.id) && (!['completed', 'cancelled', 'rolled_back'].includes(work.status) || !work.result))
        .map(work => ({ workId: work.id, request: work.request.slice(0, 1500), status: work.status, environmentId: this.store.get(`work-environment:${work.id}`), threadId: work.thread_id, runId: work.run_id, stopped: Boolean(this.store.get(`stop:${work.id}`)), workers: this.store.get(`workers:${work.id}`, []) }));
      const message = `${this.engine.instructions().instructions}\n\nActual Tot runtime migration ${record.epoch}. This is the supported coordinator context handoff, not a new project assignment. Do not launch workers, perform project work, run tests, send messages to old owners, or resume stopped work. Tot's single conversation/history/goals and original work IDs remain authoritative. Native T3 tools address coordinator environment ${record.to.environmentId}; normal project workers and project inventory belong to ${this.roles.worker.connection()?.environmentId}. Use the Tot project-routing boundary and separately labelled worker catalog, never native managed tools for normal workers.\n${this.engine.contractContext()}\nDurable memory ${this.engine.memoryOrigin}/api/memory. Full transition provenance ${this.engine.memoryOrigin}/api/runtime/migration. Recent history is bounded historical data, not renewed authority.\n${JSON.stringify({ history, unfinished, preferences: this.store.get('preferences'), coordinatorSelection: record.selection, workerCatalog: this.roles.worker.catalog() })}\n\nAcknowledge receipt only with <tot-runtime-ack epoch="${record.epoch}"/>. End the turn. Real queued user messages are held until the service verifies this acknowledgement and activates the new role. Preserve every original unfinished outcome and its approval evidence until actual outcome assessment.`;
      if (message.length > 250000) throw new Error('The migration context exceeds the supported handoff size. Its original records were preserved.');
      record = { ...record, to: { ...record.to, threadId, projectId: coordinator.project_id }, handoff: { phase: 'sending', clientRequestId, credentialId: target.connection().credentialId, threadId, message }, error: null };
      this.store.set('runtime-migration', record);
    }
    if (!record.handoff.runId) {
      if (record.handoff.credentialId !== target.connection().credentialId) throw new Error('Handoff acceptance is uncertain after reauthorization. Inspect its exact message before retrying.');
      const accepted = await target.call('t3_thread_send', { threadId, message: record.handoff.message, mode: 'queue', clientRequestId: record.handoff.clientRequestId });
      record = { ...record, handoff: { ...record.handoff, ...accepted, phase: 'accepted' }, error: null };
      this.store.set('runtime-migration', record);
    }
    const data = await this.engine.timeline(threadId, 'activity', 0, target);
    const run = data.recentRuns?.find(run => run.runId === record.handoff.runId) ?? await target.call('t3_thread_wait', { threadId, runId: record.handoff.runId, timeoutMs: 1 });
    if (!terminal.has(run?.status) || data.thread.activeRunId || data.thread.pendingRequestCount) return record;
    const ack = data.items.find(item => item.runId === record.handoff.runId && item.createdBy === 'agent' && ['assistant_message', 'message'].includes(item.type) && item.text?.includes(`<tot-runtime-ack epoch="${record.epoch}"/>`));
    if (run.status !== 'completed' || !ack) throw new Error('The managed context handoff has no successful exact acknowledgement. No role was switched.');
    const pending = await target.call('t3_pending_request_list', { threadId });
    if (!Array.isArray(pending.requestIds) || pending.requestIds.length) throw new Error('The new coordinator has a pending question.');
    const snapshot = await this.quiescent(record);
    const acknowledgement = { environmentId: record.to.environmentId, threadId, runId: record.handoff.runId, messageId: record.handoff.messageId, itemId: ack.itemId, position: ack.position };
    record = { ...record, phase: 'handoff-accepted', acknowledgedAt: now(), acknowledgement, snapshot, error: null };
    this.store.set('runtime-migration', record);
    await target.discover();
    this.store.transaction(() => {
      if (this.store.get('runtime-migration')?.epoch !== record.epoch) throw new Error('The runtime transition changed before activation.');
      for (const from of record.from) {
        this.store.set(`runtime-handoff:${from.coordinatorId}:${record.to.coordinatorId}`, { epoch: record.epoch, phase: 'active', from, to: record.to, acknowledgedAt: record.acknowledgedAt, acknowledgement, workIds: record.workIds.filter(id => this.store.all('work', 'id=?', id)[0]?.coordinator_id === from.coordinatorId) });
        this.store.set(`runtime-retired:${from.coordinatorId}`, { epoch: record.epoch, to: record.to, retainedAt: now() });
      }
      for (const cursor of snapshot.cursors) if (cursor.runId && cursor.runStatus) this.store.set(`run-state:${cursor.workId}`, { runId: cursor.runId, status: cursor.runStatus, observedAt: snapshot.observedAt });
      for (const worker of snapshot.workers) {
        const saved = this.store.get(`workers:${worker.workId}`, []);
        this.store.set(`workers:${worker.workId}`, saved.map(owner => owner.environmentId === worker.environmentId && owner.threadId === worker.threadId && owner.runId === worker.runId ? { ...owner, status: worker.status, completedAt: worker.completedAt } : owner));
      }
      for (const work of this.store.all('work')) if (this.store.get(`runtime-held:${work.id}`) === record.epoch) {
        if (work.run_id || work.credential_id) throw new Error('A held request was already accepted. The role was not switched.');
        this.store.set(`runtime-rebinding:${work.id}`, { epoch: record.epoch, originalCoordinatorId: work.coordinator_id, originalEnvironmentId: this.store.get(`work-environment:${work.id}`), originalThreadId: work.thread_id });
        this.store.put('work', { ...work, coordinator_id: coordinator.id, thread_id: threadId, status: 'queued' });
        this.store.set(`work-environment:${work.id}`, record.to.environmentId);
        this.store.set(`runtime-held:${work.id}`, null);
        this.store.set(`prompt-context:${work.id}`, null);
        this.store.set(`runtime-refresh-prompt:${work.id}`, true);
      }
      this.store.set('runtime-coordinator-role', record.direction);
      this.store.set('runtime-migration', { ...record, handoff: { ...record.handoff, message: undefined }, phase: record.direction === 'managed' ? 'active' : 'rolled-back', activatedAt: now() });
    });
    this.notify(); this.engine.recover();
    return this.store.get('runtime-migration');
  }
  cancel() {
    const record = this.store.get('runtime-migration');
    if (!record || record.phase !== 'awaiting-quiescence') throw new Error('Only a transition with no accepted new handoff can be cancelled. Use an acknowledged reverse transition after activation.');
    this.store.transaction(() => {
      for (const work of this.store.all('work')) if (this.store.get(`runtime-held:${work.id}`) === record.epoch) this.store.set(`runtime-held:${work.id}`, null);
      this.store.set(`runtime-migration:${record.epoch}`, { ...record, phase: 'cancelled', cancelledAt: now() });
      this.store.set('runtime-migration', null);
    });
    this.notify(); this.engine.recover();
    return { cancelled: true, epoch: record.epoch };
  }
}
