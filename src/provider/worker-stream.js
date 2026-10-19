import { createHash } from 'node:crypto';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = () => new Date().toISOString();

// T3's scoped environment auth and Effect JSON stream framing, adapted without Effect.
export class WorkerStream {
  constructor(store, worker, coordinator, notify) { Object.assign(this, { store, worker, coordinator, notify }); this.sockets = new Map(); }
  view() {
    const auth = this.store.get('worker-stream-auth');
    return { authenticated: Boolean(auth && auth.expiresAt > Date.now() && auth.environmentId === this.worker.connection()?.environmentId), environmentId: auth?.environmentId ?? this.worker.connection()?.environmentId, expiresAt: auth?.expiresAt ?? null,
      state: this.store.get('worker-stream-state', { phase: 'awaiting-pairing', reason: 'Create a normal T3 pairing link with orchestration:read only, then connect it here. Existing MCP auth cannot read WebSocket events.' }), subscriptions: this.sockets.size };
  }
  async authorize({ credential }) {
    if (typeof credential !== 'string' || credential.length !== 12 || !/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]+$/.test(credential)) throw new Error('Supply the supported 12-character T3 pairing code privately in settings.');
    const connection = this.worker.connection();
    if (!connection) throw new Error('Connect normal T3 project workers first.');
    const descriptor = await this.worker.descriptor(connection.endpoint);
    if (descriptor.environmentId !== connection.environmentId) throw new Error('The worker environment changed.');
    const response = await fetch(`${connection.endpoint}/oauth/token`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: credential, subject_token_type: 'urn:t3:params:oauth:token-type:environment-bootstrap', requested_token_type: 'urn:ietf:params:oauth:token-type:access_token', scope: 'orchestration:read', client_label: 'Tot worker events', client_device_type: 'bot' }) });
    if (!response.ok) throw new Error('T3 did not approve this worker event connection. Use a current read-only pairing link from normal T3.');
    const result = await response.json();
    if (result.token_type !== 'Bearer' || result.scope !== 'orchestration:read' || !result.access_token || !(result.expires_in > 0)) throw new Error('The worker stream grant is not the exact read-only bearer grant.');
    const sessionResponse = await fetch(`${connection.endpoint}/api/auth/session`, { headers: { Authorization: `Bearer ${result.access_token}` }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    const session = sessionResponse.ok && await sessionResponse.json();
    const permissions = session?.permissions ?? session?.scopes;
    if (!session?.authenticated || !Array.isArray(permissions) || permissions.length !== 1 || permissions[0] !== 'orchestration:read') throw new Error('The separately paired worker read grant could not be verified.');
    this.store.set('worker-stream-auth', { environmentId: connection.environmentId, endpoint: connection.endpoint, accessToken: result.access_token, expiresAt: Date.now() + result.expires_in * 1000, grantId: hash([connection.environmentId, now()]) });
    this.store.set('worker-stream-state', { phase: 'authorized', observedAt: now() }); this.notify(['connection']); void this.recover(); return this.view();
  }
  async providerConfig() {
    const auth = this.store.get('worker-stream-auth'), connection = this.worker.connection();
    if (!this.view().authenticated || auth.endpoint !== connection?.endpoint) throw new Error('Comparing public T3 provider settings needs the separate orchestration:read pairing. Existing CLI authentication is unchanged.');
    const descriptor = await this.worker.descriptor(auth.endpoint);
    if (descriptor.environmentId !== auth.environmentId) throw new Error('The worker environment changed.');
    const response = await fetch(`${auth.endpoint}/api/auth/websocket-ticket`, { method: 'POST', headers: { Authorization: `Bearer ${auth.accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('The worker read grant did not authorize a settings ticket. No provider login is implied.');
    const ticket = await response.json(), url = new URL('/ws', auth.endpoint);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('wsTicket', ticket.ticket); url.searchParams.set('orchestrationProtocol', '2');
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const finish = (error, value) => { clearTimeout(timer); socket.close(); error ? reject(error) : resolve(value); };
      const timer = setTimeout(() => finish(new Error('Public T3 provider settings were not confirmed.')), 15000);
      socket.addEventListener('open', () => socket.send(JSON.stringify({ _tag: 'Request', id: '1', tag: 'server.getConfig', payload: {}, headers: [] })));
      socket.addEventListener('message', event => {
        try {
          if (typeof event.data !== 'string' || Buffer.byteLength(event.data) > 4 * 1024 * 1024) throw new Error('Provider settings exceed the frame bound.');
          const frame = JSON.parse(event.data);
          if (frame._tag === 'Ping') { socket.send(JSON.stringify({ _tag: 'Pong' })); return; }
          if (frame._tag !== 'Exit' || frame.requestId !== '1') return;
          if (frame.exit?._tag !== 'Success') throw new Error('The read grant could not read public provider settings.');
          const value = frame.exit.value;
          if (value.environment?.environmentId !== auth.environmentId) throw new Error('Public provider settings belong to another environment.');
          finish(null, value);
        } catch (error) { finish(error); }
      });
      socket.addEventListener('error', () => finish(new Error('The public provider settings connection failed.')));
      socket.addEventListener('close', () => { clearTimeout(timer); reject(new Error('The public provider settings connection closed before confirmation.')); });
    });
  }
  async providerProfile(providerInstanceId) {
    const value = await this.providerConfig();
    const provider = value.providers?.find(p => p.instanceId === providerInstanceId);
    const configured = value.settings?.providerInstances?.[providerInstanceId];
    const instance = configured ?? (providerInstanceId === 'codex' ? { driver: 'codex', config: {} } : null);
    if (!provider || provider.driver !== 'codex' || !provider.enabled || !instance || instance.driver !== 'codex' || instance.enabled === false) throw new Error('The exact selected T3 provider instance is not an enabled Codex instance.');
    const config = instance.config ?? {};
    return { environmentId: value.environment.environmentId, providerInstanceId, settingsMode: configured ? 'configured' : 'implicit-default', providerVersion: provider.version, models: provider.models, binaryPath: config.binaryPath || 'codex', homePath: config.homePath || provider.runtimePaths?.homePath || '', launchArgs: config.launchArgs || '', customModels: config.customModels ?? [], shadowHome: Boolean(config.shadowHomePath?.trim() || provider.runtimePaths?.shadowHomePath), environmentOverrides: Boolean(instance.environment?.length) };
  }
  targets() {
    const targets = new Map(), environmentId = this.worker.connection()?.environmentId;
    for (const work of this.store.all('work').filter(work => !this.store.get(`stop:${work.id}`) && !['completed', 'cancelled', 'interrupted', 'rolled_back'].includes(work.status))) for (const accepted of this.store.get(`workers:${work.id}`, [])) {
      if (['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'].includes(accepted.status)) continue;
      if (accepted.environmentId !== environmentId || !accepted.threadId || !accepted.runId || this.store.get(`work-worker-environment:${work.id}`) !== environmentId) continue;
      const key = hash([environmentId, accepted.threadId]);
      const target = targets.get(key) ?? { key, environmentId, threadId: accepted.threadId, projectId: accepted.projectId, runs: [] };
      target.runs.push({ workId: work.id, runId: accepted.runId }); targets.set(key, target);
    }
    return targets;
  }
  async recover() {
    if (this.closed || this.recovering) return;
    this.recovering = true;
    try {
      const auth = this.store.get('worker-stream-auth');
      if (!auth || !this.view().authenticated) return;
      for (const target of this.targets().values()) if (!this.closed && !this.sockets.has(target.key)) await this.subscribe(target, auth);
      for (const [key, socket] of this.sockets) if (!this.targets().has(key)) { socket.close(); this.sockets.delete(key); }
    } catch { this.store.set('worker-stream-state', { phase: 'unverified', reason: 'The authenticated worker event stream disconnected. Cursors and accepted work remain saved.', observedAt: now() }); }
    finally { this.recovering = false; }
  }
  async subscribe(target, auth) {
    if (this.closed) return;
    const descriptor = await this.worker.descriptor(auth.endpoint);
    if (descriptor.environmentId !== target.environmentId) throw new Error('The worker environment changed.');
    const response = await fetch(`${auth.endpoint}/api/auth/websocket-ticket`, { method: 'POST', headers: { Authorization: `Bearer ${auth.accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('Worker stream ticket was rejected.');
    const ticket = await response.json();
    if (this.closed) return;
    const url = new URL('/ws', auth.endpoint); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('wsTicket', ticket.ticket); url.searchParams.set('orchestrationProtocol', '2');
    const socket = new WebSocket(url); this.sockets.set(target.key, socket);
    let disconnectReason = 'The worker stream connection closed.';
    socket.addEventListener('open', () => {
      const cursor = this.store.get(`worker-stream-cursor:${target.key}`, 0);
      socket.send(JSON.stringify({ _tag: 'Request', id: '1', tag: 'orchestration.subscribeThread', payload: { threadId: target.threadId, afterSequence: cursor, requestCompletionMarker: true, acceptBoundedSnapshot: true, acceptCompactTurnItems: true }, headers: [] }));
    });
    socket.addEventListener('message', event => {
      try {
        if (typeof event.data !== 'string') throw new Error('Worker frame is not JSON text.');
        if (Buffer.byteLength(event.data) > 4 * 1024 * 1024) { disconnectReason = `Worker frame exceeds bound (${Buffer.byteLength(event.data)} bytes).`; socket.close(); return; }
        const frame = JSON.parse(event.data);
        if (frame._tag === 'Ping') { socket.send(JSON.stringify({ _tag: 'Pong' })); return; }
        if (frame._tag === 'Chunk' && frame.requestId === '1' && Array.isArray(frame.values)) {
          for (const item of frame.values) this.receive(target, item);
          socket.send(JSON.stringify({ _tag: 'Ack', requestId: '1' }));
        } else if (frame._tag === 'Exit') {
          disconnectReason = `Worker subscription ended: ${String(frame.exit?._tag ?? 'unknown').slice(0, 80)} (${String(frame.exit?.cause?.[0]?.error?._tag ?? 'no public error tag').slice(0, 80)}).`;
          socket.close();
        }
      } catch (error) { disconnectReason = ['Worker frame exceeds bound.', 'Worker snapshot identity mismatch.', 'Untracked worker event.'].includes(error.message) ? error.message : 'Worker frame could not be reconciled with the exact accepted references.'; socket.close(); }
    });
    const disconnect = () => {
      if (this.sockets.get(target.key) === socket) this.sockets.delete(target.key);
      this.store.set('worker-stream-state', { phase: 'disconnected', reason: disconnectReason, threadId: target.threadId, observedAt: now() }); this.notify(['connection']);
    };
    socket.addEventListener('close', disconnect); socket.addEventListener('error', () => socket.close());
  }
  receive(target, item) {
    if (!this.targets().has(target.key) || target.environmentId !== this.worker.connection()?.environmentId) throw new Error('Untracked worker event.');
    if (item.kind === 'synchronized') { this.store.set('worker-stream-state', { phase: 'streaming', observedAt: now() }); this.notify(['connection']); return; }
    const sequence = item.kind === 'snapshot' ? item.snapshotSequence : item.sequence;
    if (!Number.isSafeInteger(sequence) || sequence < 0) return;
    const cursor = this.store.get(`worker-stream-cursor:${target.key}`, 0);
    if (sequence <= cursor && item.kind !== 'snapshot') return;
    if (item.kind === 'snapshot' && (item.projection?.thread?.id !== target.threadId || item.projection?.thread?.projectId !== target.projectId)) throw new Error('Worker snapshot identity mismatch.');
    const changes = item.kind === 'snapshot' ? (item.projection?.runs ?? []) : item.event?.type === 'run.updated' ? [item.event.payload?.run ?? item.event.payload] : [];
    this.store.transaction(() => {
      for (const run of changes) for (const owner of this.targets().get(target.key).runs) if (run?.threadId === target.threadId && run.id === owner.runId) {
        const status = run.status;
        if (!['preparing', 'queued', 'starting', 'running', 'waiting', 'completed', 'failed', 'cancelled', 'interrupted'].includes(status)) continue;
        const workers = this.store.get(`workers:${owner.workId}`, []);
        const previous = workers.find(worker => worker.environmentId === target.environmentId && worker.threadId === target.threadId && worker.runId === owner.runId);
        if (previous?.status === status) continue;
        this.store.set(`workers:${owner.workId}`, workers.map(worker => worker.environmentId === target.environmentId && worker.threadId === target.threadId && worker.runId === owner.runId ? { ...worker, status, completedAt: run.completedAt ?? worker.completedAt } : worker));
        const key = `worker-wake:${hash([target.environmentId, target.threadId, owner.runId, sequence])}`;
        this.store.set(key, { key, environmentId: target.environmentId, threadId: target.threadId, runId: owner.runId, workId: owner.workId, sequence, status, observedAt: now(), phase: 'pending' });
      }
      this.store.set(`worker-stream-cursor:${target.key}`, Math.max(sequence, cursor));
    });
    this.notify(); void this.wake();
  }
  async wake() {
    const session = this.coordinator.session();
    if (!this.view().authenticated || !this.coordinator.active() || session?.state !== 'idle' || this.coordinator.pending().some(request => request.blocking !== false)) return;
    const rows = this.store.db.prepare("SELECT settings.key,settings.value FROM settings JOIN work ON work.id=json_extract(settings.value,'$.workId') WHERE settings.key LIKE 'worker-wake:%' AND json_extract(settings.value,'$.phase')='pending' AND work.status IN ('running','waiting','waiting_for_workers','recovering') ORDER BY settings.key LIMIT 8").all();
    for (const row of rows) {
      const saved = JSON.parse(row.value);
      const { key, environmentId, threadId, runId, workId, sequence, status, observedAt } = saved;
      const event = { key, environmentId, threadId, runId, workId, sequence, status, observedAt }; let work = this.coordinator.work(event.workId);
      if (!work || this.store.get(`stop:${work.id}`) || this.store.get(`stopped-run:${event.runId}`) || ['interrupted', 'cancelled'].includes(event.status)) continue;
      if (!this.coordinator.owns(work)) {
        try { work = this.coordinator.retainedEventWork(event); } catch { continue; }
      }
      const source = this.store.get(`work-source:${work.id}`);
      if (source.sessionId !== session.id || source.epoch !== session.epoch) continue;
      const inputId = `worker:${hash([event])}`;
      this.store.set(row.key, { ...event, inputId, phase: 'dispatching' });
      try { await this.coordinator.dispatch(work, [event]); this.store.set(row.key, { ...event, inputId, phase: 'accepted' }); }
      catch (error) { this.store.set(row.key, { ...event, inputId, phase: error.nonAccepted ? 'pending' : 'uncertain' }); }
      return;
    }
  }
  close() { this.closed = true; for (const socket of this.sockets.values()) socket.close(); this.sockets.clear(); }
}
