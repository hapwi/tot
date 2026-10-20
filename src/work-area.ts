import { workerEnvironment, sourceClient, isTotSource } from './connections.ts';
import { randomUUID } from 'node:crypto';
import { browserUrl } from '../desktop/guards.ts';
import { coordinatorSource, workById } from './coordinator-source.ts';
import { readThreadWindow } from './thread-window.ts';
import type { Store } from './store.ts';

const active = new Set(['saved', 'sending', 'preparing', 'queued', 'starting', 'running', 'waiting', 'waiting_for_workers', 'recovering']);
const id = (value) => typeof value === 'string' && value.length > 0 && value.length <= 1000;
const deviceKey = (access) => access?.device?.deviceId ?? 'local';
const renewableMs = 24 * 60 * 60 * 1000;
export class WorkArea {
  store;
  t3;
  origin;
  bootId;
  clients;
  opening;

  constructor(store: Store       , t3: { connection: (() => { environmentId: string; })|(() => { environmentId: string; }); }                                                                                        , origin: string        ) { this.store = store; this.t3 = t3; this.origin = origin; this.bootId = randomUUID(); this.clients = new Map(); this.opening = new Set(); }
  session(token, access: {}    ) {
    const client = this.clients.get(token);
    if (!client || client.device !== deviceKey(access) || client.expiresAt <= Date.now() || client.environmentId !== this.t3.connection()?.environmentId) throw new Error('This Tot client is disconnected. Open Tot and send the request from that app.');
    return client;
  }
  register(input, access) {
    const now = Date.now();
    for (const [token, client] of this.clients) if (client.expiresAt <= now - renewableMs) this.clients.delete(token);
    // A suspended phone page misses heartbeats but keeps its token: it renews as the same window.
    // A page without that token is a new window and cannot adopt an older window's requests.
    let client = this.clients.get(input.clientToken);
    if (client && (client.device !== deviceKey(access) || client.environmentId !== this.t3.connection()?.environmentId)) client = null;
    if (!client) {
      for (const [token, lapsed] of [...this.clients].sort((a, b) => a[1].expiresAt - b[1].expiresAt)) if (this.clients.size >= 64 && lapsed.expiresAt <= now) this.clients.delete(token);
      if (this.clients.size >= 64) throw new Error('Too many active Tot clients.');
      client = { clientToken: randomUUID(), clientId: randomUUID(), bootId: this.bootId, device: deviceKey(access), environmentId: this.t3.connection()?.environmentId, registeredAt: Date.now() };
      this.clients.set(client.clientToken, client);
    }
    const projects = this.store.get('discovery');
    client.nativePreview = input.nativePreview === true;
    client.visible = input.visible === true;
    client.open = input.open === true;
    client.projectId = projects?.environmentId === client.environmentId && projects.projects.some((p) => p.id === input.projectId) ? input.projectId : null;
    client.expiresAt = Date.now() + 30000;
    this.expire();
    return { clientToken: client.clientToken, clientId: client.clientId, bootId: this.bootId };
  }
  bind(workId, token, access) {
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(workId ?? '')) throw new Error('A stable Tot message ID is required.');
    if (!token) return;
    const client = this.session(token, access), previous = this.store.get(`work-client:${workId}`);
    if (previous) return;
    this.store.set(`work-client:${workId}`, { clientId: client.clientId, bootId: this.bootId, environmentId: client.environmentId });
  }
  clientFor(workId) {
    const binding = this.store.get(`work-client:${workId}`);
    return binding?.bootId === this.bootId ? [...this.clients.values()].find(client => client.clientId === binding.clientId && client.environmentId === binding.environmentId && client.expiresAt > Date.now() && client.environmentId === this.t3.connection()?.environmentId) : null;
  }
  context(workId) {
    const client = this.clientFor(workId);
    return client ? { available: client.visible, workAreaOpen: client.open, projectId: client.projectId, nativePreview: client.nativePreview, clientId: client.clientId }
      : { available: false, reason: 'No live originating Tot client is associated with this request. Ask the user to send a new request in Tot. Do not open another app.' };
  }
  records() { return this.store.get('work-area-actions', []); }
  expire() {
    const records = this.records(); let changed = false;
    for (const record of records) if (record.status === 'pending' && (!this.valid(record) || !this.clientFor(record.workId)?.visible)) {
      Object.assign(record, { status: 'failed', error: 'The originating Tot client/run became unavailable. This action will not be replayed.', observedAt: new Date().toISOString() }); changed = true;
    }
    if (changed) this.store.set('work-area-actions', records);
  }
  valid(record) {
    const work = workById(this.store, record.sourceWorkId ?? record.workId);
    return record.bootId === this.bootId && record.environmentId === this.t3.connection()?.environmentId && workerEnvironment(this.store, record.workId) === record.environmentId
      && (record.sourceSessionId ? this.store.get(`work-source:${record.sourceWorkId ?? record.workId}`)?.sessionId === record.sourceSessionId && this.store.get(`work-source:${record.sourceWorkId ?? record.workId}`)?.epoch === record.sourceEpoch : this.store.get(`work-environment:${record.workId}`) === (record.sourceEnvironmentId ?? record.environmentId))
      && work?.run_id === record.coordinatorRunId && active.has(work.status) && !this.store.get(`stop:${record.workId}`) && !this.store.get(`stopped-run:${record.coordinatorRunId}`) && record.expiresAt > Date.now();
  }
  async target(input) {
    if (!input || !['conversation', 'worker', 'assignment', 'project', 'file', 'changelog', 'preview', 'coordinator'].includes(input.kind)) throw new Error('Choose a supported Tot destination.');
    const target = { kind: input.kind };
    if (input.kind === 'conversation') return target;
    if (['assignment', 'coordinator'].includes(input.kind)) {
      const work = workById(this.store, input.workId);
      if (!work || workerEnvironment(this.store, work.id) !== this.t3.connection()?.environmentId) throw new Error('This assignment is unavailable in this environment.');
      if (work.project_id !== '__workspace__') this.project(work.project_id);
      return { ...target, workId: work.id };
    }
    if (input.kind === 'worker') {
      if (!id(input.threadId)) throw new Error('An existing thread identity is required.');
      const coordinator = this.store.all('coordinators').find((c) => c.thread_id === input.threadId);
      if (coordinator) {
        if (!this.store.all('work', 'coordinator_id=?', coordinator.id).some((work) => workerEnvironment(this.store, work.id) === this.t3.connection()?.environmentId)) throw new Error('This Tot conversation belongs to another environment.');
        return { kind: 'conversation' };
      }
      const { thread } = await this.t3.call('t3_thread_read', { threadId: input.threadId, limit: 1, runLimit: 1, maxCharsPerItem: 1 });
      this.project(thread.projectId);
      if (thread.threadId !== input.threadId) throw new Error('The requested thread identity changed.');
      return { ...target, threadId: thread.threadId, projectId: thread.projectId, agent: { threadId: thread.threadId, title: thread.title?.slice(0, 160) ?? 'Worker', projectId: thread.projectId, status: thread.status, runId: thread.activeRunId ?? thread.latestRunId, providerInstanceId: thread.providerInstanceId, model: thread.model } };
    }
    this.project(input.projectId);
    target.projectId = input.projectId;
    if (input.kind === 'preview') {
      target.url = browserUrl(input.url, this.origin);
      if (!/^https?:/.test(target.url)) throw new Error('Use an HTTP(S) preview URL.');
      return target;
    }
    if (input.workspace?.kind === 'thread') {
      const { thread } = await this.t3.call('t3_thread_read', { threadId: input.workspace.threadId, limit: 1, runLimit: 1, maxCharsPerItem: 1 });
      if (thread.projectId !== input.projectId || thread.threadId !== input.workspace.threadId || this.store.all('coordinators').some((c) => c.thread_id === thread.threadId)) throw new Error('This workspace is not a worker in the selected project.');
      target.workspace = { kind: 'thread', threadId: thread.threadId };
    } else if (input.workspace != null && input.workspace.kind !== 'checkout') throw new Error('Choose a checkout or thread workspace.');
    else target.workspace = { kind: 'checkout' };
    if (input.kind === 'project') {
      if (!['files', 'changes'].includes(input.view)) throw new Error('Choose Files or Changes.');
      target.view = input.view;
      if (input.scope != null && !['branch', 'working-tree'].includes(input.scope)) throw new Error('Choose a supported changes scope.');
      target.scope = input.scope ?? 'working-tree';
    }
    if (input.kind === 'file') {
      if (!id(input.path) || input.path.startsWith('/') || input.path.split('/').includes('..') || /[\0\\]/.test(input.path)) throw new Error('Use a relative project file path.');
      target.path = input.path;
    }
    return target;
  }
  project(projectId) {
    const discovery = this.store.get('discovery');
    if (!this.t3.connection()?.environmentId || discovery?.environmentId !== this.t3.connection()?.environmentId || !discovery.projects.some((p) => p.id === projectId)) throw new Error('This project is not authorized in the current environment.');
  }
  async open(input) {
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(input.requestId ?? '')) throw new Error('Use a stable 16-80 character action requestId.');
    const key = `${this.t3.connection()?.environmentId}:${input.requestId}`;
    if (this.opening.has(key)) throw new Error('This action is being prepared. Read its receipt before retrying.');
    this.opening.add(key);
    try {
      const fingerprint = JSON.stringify({ workId: input.workId, coordinatorRunId: input.coordinatorRunId, target: input.target });
      this.expire();
      const previous = this.records().find((record) => record.environmentId === this.t3.connection()?.environmentId && record.requestId === input.requestId);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new Error('This action identity belongs to different content.');
        return this.receipt(previous);
      }
      const authority = coordinatorSource(this.store, this.t3, input);
      if (input.sourceWorkId && input.sourceWorkId !== input.workId) throw new Error('UI actions must belong to the current request.');
      const client = this.clientFor(input.workId);
      if (!client?.visible) throw new Error('The originating Tot client is unavailable or hidden. Send the request from the visible Tot app.');
      const target = await this.target(input.target);
      if (target.kind === 'preview' && !client.nativePreview) throw new Error('This Tot client cannot show native previews. Send the request from Tot Desktop.');
      await authority.verify(); authority.assertCurrent();
      if (this.clientFor(input.workId) !== client || !client.visible) throw new Error('The originating Tot client disconnected.');
      const record = { requestId: input.requestId, fingerprint, workId: input.workId, sourceWorkId: input.sourceWorkId ?? input.workId, coordinatorRunId: input.coordinatorRunId, environmentId: this.t3.connection()?.environmentId, sourceEnvironmentId: authority.environmentId, sourceSessionId: this.store.get(`work-source:${input.sourceWorkId ?? input.workId}`)?.sessionId, sourceEpoch: this.store.get(`work-source:${input.sourceWorkId ?? input.workId}`)?.epoch, clientId: client.clientId, bootId: this.bootId, target, status: 'pending', createdAt: new Date().toISOString(), expiresAt: Date.now() + 30000 };
      this.store.set('work-area-actions', [...this.records().slice(-127), record]);
      return this.receipt(record);
    } finally { this.opening.delete(key); }
  }
  receipt(record) {
    if (record.status === 'pending' && (!this.valid(record) || !this.clientFor(record.workId))) return { ...record, fingerprint: undefined, status: 'failed', error: 'The action expired or its originating client/run disconnected.' };
    return { ...record, fingerprint: undefined };
  }
  read(requestId: string|null             ) {
    this.expire();
    const record = this.records().find((r) => r.requestId === requestId && r.environmentId === this.t3.connection()?.environmentId);
    if (!record) throw new Error('This Tot action receipt is unavailable.');
    return this.receipt(record);
  }
  pending(token: string|string[]|undefined                           , access) {
    this.expire();
    const client = this.session(token, access);
    return { requests: this.records().filter((record) => record.clientId === client.clientId && record.status === 'pending' && this.valid(record)).map((record) => this.receipt(record)) };
  }
  check(input, access) {
    const client = this.session(input.clientToken, access), record = this.records().find((r) => r.requestId === input.requestId && r.clientId === client.clientId && r.environmentId === client.environmentId);
    if (!record || !this.valid(record) || !client.visible) throw new Error('This Tot action is stopped, stale, or no longer addressed to this visible app.');
    return record;
  }
  acknowledge(input, access) {
    const record = this.check(input, access);
    if (record.status !== 'pending') return this.receipt(record);
    if (!['accepted', 'failed'].includes(input.status) || input.status === 'accepted' && (!id(input.surfaceId) || record.target.kind === 'preview' && !/^preview-\d+$/.test(input.tabId ?? ''))) throw new Error('Acknowledge the actual local destination or report failure.');
    const records = this.records(), saved = records.find((r) => r.requestId === record.requestId && r.environmentId === record.environmentId);
    Object.assign(saved, { status: input.status, surfaceId: input.surfaceId ?? null, tabId: input.tabId ?? null, error: input.status === 'failed' ? String(input.error ?? 'Tot could not open this view.').slice(0, 500) : null, observedAt: new Date().toISOString() });
    this.store.set('work-area-actions', records); return this.receipt(saved);
  }
  async activity(workId: string|null             , options = {}) {
    const work = workById(this.store, workId);
    if (isTotSource(this.store.get(`work-source:${workId}`)) || this.store.get(`work-activity-provider-session:${workId}`)) return this.t3.roles.provider.activity(workId, options);
    const client = sourceClient(this.store, this.t3, work), environmentId = client.connection()?.environmentId;
    const coordinator = work && this.store.all('coordinators', 'id=?', work.coordinator_id)[0];
    if (!work || !environmentId || this.store.get(`work-environment:${workId}`) !== environmentId || coordinator?.thread_id !== work.thread_id) throw new Error('This Tot activity is unavailable in this environment.');
    const data = await readThreadWindow(client, work.thread_id, options);
    if (client.connection()?.environmentId !== environmentId || data.thread.threadId !== coordinator.thread_id || data.thread.projectId !== coordinator.project_id) throw new Error('The Tot coordinator binding changed.');
    const labels = { command_execution: 'Command', file_change: 'File change', dynamic_tool: 'Tool activity', notification: 'Runtime event', context_compaction: 'Context compacted' };
    return { title: 'Tot activity', status: data.thread.status, historyBefore: data.historyBefore, nextPosition: data.nextPosition, hasMore: data.hasMore,
      items: data.items.filter((item) => labels[item.type] && (!item.runId || item.runId === work.run_id)).map((item) => ({ itemId: item.itemId, position: item.position, type: item.type, title: labels[item.type], status: typeof item.status === 'string' && /^[a-zA-Z_-]{1,40}$/.test(item.status) ? item.status : null, createdAt: Number.isFinite(Date.parse(item.createdAt)) ? new Date(item.createdAt).toISOString() : null })) };
  }
}
