import { releaseEvents } from './releases.js';
import { workerEnvironment } from './connections.js';

const stamp = () => new Date().toISOString();

// Shipment evidence and native thread settlement are separate durable receipts.
// No worktree, branch, deployment or release mutation happens here.
export class ShipmentSettlement {
  constructor(store, t3, notify = () => {}) { Object.assign(this, { store, t3, notify }); this.inflight = new Map(); }
  reconcile(releaseId) {
    if (this.recovering) return this.recovering;
    this.recovering = (async () => {
      const results = [];
      for (const release of releaseEvents(this.store, this.t3.connection()?.environmentId).filter(item => !releaseId || item.id === releaseId)) {
        const prior = this.store.get(`shipment-settlement:${release.id}`);
        if (!releaseId && prior?.status !== 'settled' && Date.now() - Date.parse(prior?.checkedAt ?? '') < 60000) continue;
        results.push(await this.settle(release));
      }
      return results;
    })().finally(() => { this.recovering = null; });
    return this.recovering;
  }
  settle(release) {
    if (this.inflight.has(release.id)) return this.inflight.get(release.id);
    const promise = this.perform(release).finally(() => this.inflight.delete(release.id));
    this.inflight.set(release.id, promise); return promise;
  }
  async perform(release) {
    const { store, t3 } = this, source = store.get(`release-source:${release.id}`), environmentId = t3.connection()?.environmentId;
    const key = `shipment-settlement:${release.id}`;
    const old = store.get(key);
    if (old?.status === 'settled') return old;
    const save = patch => { const record = { ...old, releaseId: release.id, ...source, ...patch, checkedAt: stamp() }; store.set(key, record); this.notify(['work', 'connection']); return record; };
    const scopeClear = () => {
      const work = store.all('work', 'id=?', release.workId)[0];
      const workers = store.get(`workers:${release.workId}`, []);
      const goal = store.get(`goal:${store.get(`work-goal:${release.workId}`) ?? release.workId}`);
      return work?.status === 'completed' && !store.get(`stop:${work.id}`) && workerEnvironment(store, work.id) === environmentId
        && workers.some(worker => worker.environmentId === environmentId && worker.threadId === source?.threadId && worker.runId === source?.runId)
        && !workers.some(worker => !['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'].includes(worker.status))
        && !(goal?.parts ?? []).some(part => part.state !== 'done')
        && !store.get('queue', []).some(item => (item.workId === work.id || goal?.revisions?.some(revision => revision.workId === item.workId)) && !['completed', 'cancelled'].includes(item.status));
    };
    if (release.status !== 'shipped' || source?.verification !== 'github_default_branch_and_package_version' || source.environmentId !== environmentId || !scopeClear()) return save({ status: 'deferred', reason: 'Shipment verification, ownership or unfinished scope prevents settlement.' });
    try {
      const read = () => t3.call('t3_thread_read', { threadId: source.threadId, itemId: source.itemId, maxCharsPerItem: 12000, runLimit: 50 });
      const safe = page => page.thread.threadId === source.threadId && page.thread.projectId === release.projectId && !page.thread.parentThreadId && !page.thread.archived && !page.thread.activeRunId && page.thread.latestRunId === source.runId && page.thread.pendingRequestCount === 0 && page.recentRuns?.find(run => run.runId === source.runId)?.status === 'completed';
      let page = await read();
      if (!safe(page)) return save({ status: 'deferred', reason: 'The shipment thread has pending input, a newer run or is no longer an idle terminal worker.' });
      const result = page.items?.find(item => item.itemId === source.itemId && item.runId === source.runId && item.type === 'assistant_message' && item.createdBy === 'agent' && item.sourceThreadId === source.threadId && item.visibility === 'local');
      if (!result?.text?.includes(release.commit) || !result.text.includes(release.version) || result.textTruncated || result.nextTextOffset != null) return save({ status: 'deferred', reason: 'The exact complete terminal shipment result could not be inspected.' });
      const [pending, queued] = await Promise.all([t3.call('t3_pending_request_list', { threadId: source.threadId }), t3.call('t3_queue_list', { threadId: source.threadId, limit: 1 })]);
      if (!Array.isArray(pending.requestIds) || !Array.isArray(queued.items) || pending.requestIds.length || queued.items.length || queued.nextCursor != null) return save({ status: 'deferred', reason: 'The worker has pending input or a queued follow-up.' });
      // Recheck after asynchronous reads; native settlement also atomically guards
      // active runs, pending runtime requests and queued user messages.
      page = await read();
      if (!safe(page) || t3.connection()?.environmentId !== environmentId || !scopeClear()) return save({ status: 'deferred', reason: 'The worker or assignment changed during settlement verification.' });
      if (page.thread.settled) return save({ status: 'settled', acknowledgement: old?.acknowledgement ?? 'native-thread-read', settledAt: page.thread.settledAt, verifiedAt: stamp() });
      if (['sending', 'unconfirmed'].includes(old?.status)) return save({ status: 'unconfirmed', reason: 'A previous settlement acknowledgement is uncertain; no duplicate mutation was sent.' });
      save({ status: 'sending', attemptedAt: stamp() });
      const acknowledgement = await t3.call('t3_thread_organize', { threadId: source.threadId, action: 'settle' });
      if (!Number.isSafeInteger(acknowledgement.sequence) || acknowledgement.settlesWhenTurnEnds) return save({ status: 'unconfirmed', acknowledgement, reason: 'Native settlement has not acknowledged an immediate idle settlement.' });
      page = await read();
      if (!safe(page) || !page.thread.settled || t3.connection()?.environmentId !== environmentId) return save({ status: 'unconfirmed', acknowledgement, reason: 'The native settlement acknowledgement could not be verified against the exact terminal thread.' });
      return save({ status: 'settled', acknowledgement, settledAt: page.thread.settledAt, verifiedAt: stamp() });
    } catch (error) {
      const attempt = store.get(key);
      return save({ status: ['sending', 'unconfirmed'].includes(attempt?.status) ? 'unconfirmed' : 'deferred', reason: error.message, ...(attempt?.attemptedAt ? { attemptedAt: attempt.attemptedAt } : {}) });
    }
  }
}
