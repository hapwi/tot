import { createHash } from 'node:crypto';

const active = new Set(['saved', 'sending', 'preparing', 'queued', 'starting', 'running', 'waiting', 'waiting_for_workers', 'recovering', 'unverified']);
const unfinished = new Set([...active, 'blocked', 'failed']);
const stopped = new Set(['interrupted', 'cancelled']);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const workById = (store, id) => store.all('work', 'id=?', id)[0];

// Turn completion does not establish assignment completion. Ownership is the
// exact tracked run, never a project match or a linked historical PR.
export async function projectOwner(store, t3, workId, threadId, { reopen = false, shipment = false, ordinaryOnly = true, manualContinuation = null } = {}) {
  const work = workById(store, workId);
  const tracked = store.get(`workers:${workId}`, []).filter(worker => worker.threadId === threadId);
  if (!work || !tracked.length) throw new Error('No exact assignment owner is tracked. Inspect the original assignment; do not reuse a project-matching thread.');
  const data = await t3.call('t3_thread_read', { threadId, limit: 1, runLimit: manualContinuation ? 50 : 1, maxCharsPerItem: manualContinuation ? 2000 : 1, ...(manualContinuation ? { itemId: manualContinuation.itemId } : {}) });
  const thread = data.thread;
  let owner = tracked.find(worker => worker.runId && worker.runId === thread.latestRunId);
  if (manualContinuation) {
    const item = data.items?.find(item => item.itemId === manualContinuation.itemId);
    const previous = tracked.find(worker => data.recentRuns?.some(run => run.runId === worker.runId && run.status === 'failed'));
    if (!previous || !['blocked', 'failed'].includes(work.status) || thread.latestRunId !== manualContinuation.runId || thread.activeRunId !== manualContinuation.runId
      || !item || item.runId !== manualContinuation.runId || item.createdBy !== 'user' || !['web', 'mobile'].includes(item.creationSource) || item.type !== 'user_message'
      || store.get(`stopped-run:${previous.runId}`) || stopped.has(previous.status)) throw new Error('The exact user-started continuation of failed unfinished work could not be verified.');
    owner = { ...previous, runId: manualContinuation.runId, status: thread.status, previousRunId: previous.runId, manualSourceItemId: item.itemId };
  }
  if (!owner) throw new Error('The owner has moved to another run. Inspect its current assignment before routing.');
  if (store.get(`work-environment:${workId}`) !== t3.connection()?.environmentId || owner.environmentId !== t3.connection()?.environmentId) throw new Error('The owner belongs to another or unverified environment.');
  if (thread.threadId !== threadId || thread.projectId !== owner.projectId || ordinaryOnly && thread.parentThreadId || thread.archived) throw new Error('The owner is not an available ordinary thread in the expected project.');
  let openShipment = false;
  if (shipment && work.status === 'completed' && !thread.settled) {
    const linked = await t3.call('list_thread_pull_requests', { threadId });
    openShipment = linked.pullRequests?.some(pr => pr.state === 'open') === true;
  }
  if (!reopen && (thread.settled || !unfinished.has(work.status) && !openShipment)) throw new Error('This assignment is historical. New independent work requires a fresh ordinary project thread.');
  if (!reopen && (store.get(`stop:${workId}`) || store.get(`stopped-run:${owner.runId}`) || stopped.has(thread.status) || stopped.has(owner.status))) throw new Error('The owner was stopped. Only an explicit request to resume this exact thread can continue it.');
  return { work, owner, thread };
}

export class ProjectRouter {
  constructor(store, t3) { this.store = store; this.t3 = t3; this.inflight = new Map(); }
  dispatch(input) {
    // Serialize routes within a request/project, including different route IDs.
    const key = JSON.stringify([input.workId, input.projectId]);
    if (this.inflight.has(key)) throw new Error('A route for this assignment/project is in progress. Reconcile it before dispatching again.');
    const pending = this.route(input).finally(() => this.inflight.delete(key));
    this.inflight.set(key, pending);
    return pending;
  }
  async route(input) {
    const { store, t3 } = this;
    const { workId, coordinatorRunId, projectId, workspaceRoot, intent, threadId, assignmentWorkId = workId, routeId, message } = input;
    if (!['new', 'continue', 'reopen'].includes(intent) || !/^[a-zA-Z0-9-]{16,80}$/.test(routeId ?? '') || !message?.trim() || message.length > 30000) throw new Error('Provide intent (new/continue/reopen), a stable routeId and a bounded task message.');
    const work = workById(store, workId), environmentId = t3.connection()?.environmentId;
    const current = () => {
      const saved = workById(store, workId);
      if (!environmentId || store.get(`work-environment:${workId}`) !== environmentId || t3.connection()?.environmentId !== environmentId || !saved || saved.run_id !== coordinatorRunId || !active.has(saved.status) || store.get(`stop:${workId}`)) throw new Error('This routing request is not the current unfinished assignment in the authorized environment.');
    };
    current();
    if (input.manualContinuation && (intent !== 'continue' || !/\b(?:restarted|resumed|continued)\b/i.test(work.request)
      || !input.manualContinuation.runId || !input.manualContinuation.itemId)) throw new Error('Manual continuation tracking requires the recorded user restart and exact run/message identities.');
    if (input.purpose != null && (input.purpose !== 'shipment' || !/\b(?:ship|release|merge)\b/i.test(work.request))) throw new Error('Shipment routing requires shipping authority in the recorded user request.');
    const key = `project-route:${workId}:${routeId}`, fingerprint = hash(input), previous = store.get(key);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error('This routeId belongs to another routing decision.');
      if (previous.accepted) return previous.accepted;
      throw new Error('Routing acceptance is uncertain. Inspect T3 and this saved route before retrying; do not launch a duplicate.');
    }
    const slot = `project-route-owner:${workId}:${projectId}`, pendingRoute = store.get(slot);
    if (pendingRoute && store.get(pendingRoute)?.phase !== 'accepted') throw new Error('A prior route for this assignment/project has uncertain acceptance. Reconcile it instead of using a new routeId.');
    if (!store.get('discovery')?.projects.some(project => project.id === projectId) || (work.project_id !== '__workspace__' && work.project_id !== projectId)) throw new Error('The project is outside this assignment’s authorized scope.');
    const project = await t3.call('t3_project_read', { projectId });
    if (project.id !== projectId || project.deletedAt || project.workspaceRoot !== workspaceRoot) throw new Error('The registered project/root binding changed. Resolve the actual root before dispatch.');
    let args, name, candidate;
    if (intent === 'new') {
      if (threadId) throw new Error('New work cannot target an old thread. Use a fresh ordinary project thread.');
      const prior = workById(store, assignmentWorkId);
      if (assignmentWorkId !== workId && (!prior || unfinished.has(prior.status) || stopped.has(prior.status) || store.get(`stop:${assignmentWorkId}`))) throw new Error('The original assignment is unfinished or stopped. Preserve its owner and children instead of duplicating it.');
      const existing = store.get(`workers:${workId}`, []).filter(worker => worker.projectId === projectId);
      if (existing.length) throw new Error('This assignment already has project work. Inspect its exact owner and children before another launch.');
      if (prior && assignmentWorkId !== workId) {
        const old = store.get(`workers:${assignmentWorkId}`, []);
        if (old.some(worker => active.has(worker.status) || stopped.has(worker.status))) throw new Error('The original assignment still has unfinished children or stopped work. Reconcile it before a replacement.');
        for (const owner of old) {
          const page = await t3.call('t3_thread_read', { threadId: owner.threadId, limit: 1, runLimit: 1, maxCharsPerItem: 1 });
          if (page.thread.activeRunId || page.thread.pendingRequestCount || stopped.has(page.thread.status)) throw new Error('The historical owner is active, waiting or stopped. Reconcile the original assignment first.');
        }
      }
      if (!input.title?.trim() || input.title.length > 160 || input.workspaceStrategy?.type !== 'root') throw new Error('Provide a concise title and explicit root workspaceStrategy. Other workspace strategies require a separately verified route.');
      name = 't3_thread_launch';
      args = { projectId, workspaceStrategy: { type: 'root' }, title: `${input.title} [tot:${routeId}]`, message: `Current Tot assignment: ${workId}. Project root: ${workspaceRoot}. This is new independent work. Historical PR links and prior thread outcomes are context only, not the current assignment or shipment lineage.\n\n${message}`, ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}) };
    } else {
      if (!threadId) throw new Error('An exact owner threadId is required.');
      if (intent === 'reopen') {
        // The model cannot grant itself a reopen by setting a boolean. Require
        // action-specific authority in the original, app-recorded user request.
        if (!/\b(?:resume|reopen|unsettle|continue)\b/i.test(work.request) || !work.request.includes(threadId)) throw new Error('Explicit reopen requires the exact threadId and resume/reopen instruction in the recorded user request.');
      }
      candidate = await projectOwner(store, t3, assignmentWorkId, threadId, { reopen: intent === 'reopen', shipment: input.purpose === 'shipment' && /\b(?:ship|release|merge)\b/i.test(work.request), manualContinuation: input.manualContinuation });
      if (candidate.thread.projectId !== projectId) throw new Error('The owner belongs to another project.');
      if (intent === 'reopen' && (candidate.thread.activeRunId || candidate.thread.pendingRequestCount)) throw new Error('The requested reopen target is busy or waiting. Preserve its current run.');
      name = 't3_thread_send';
      args = { threadId, message, mode: 'auto', clientRequestId: `tot-route-${hash([environmentId, workId, routeId]).slice(0, 40)}` };
    }
    const source = await t3.call('t3_thread_read', { threadId: work.thread_id, limit: 1, runLimit: 1, maxCharsPerItem: 1 });
    if ((source.thread.activeRunId ?? source.thread.latestRunId) !== coordinatorRunId || source.thread.threadId !== work.thread_id) throw new Error('The coordinator has moved to another run. Reconcile the original request.');
    const modes = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];
    if (candidate && (!modes.includes(source.thread.runtimeMode) || !modes.includes(candidate.thread.runtimeMode) || modes.indexOf(candidate.thread.runtimeMode) > modes.indexOf(source.thread.runtimeMode))) throw new Error('The target owner would expand the coordinator’s permissions.');
    if (intent === 'new') { args.runtimeMode = source.thread.runtimeMode; args.interactionMode = source.thread.interactionMode; }
    current();
    store.set(key, { fingerprint, intent, projectId, assignmentWorkId, threadId, phase: 'dispatching', createdAt: new Date().toISOString() });
    store.set(slot, key);
    if (candidate?.thread.settled) await t3.call('t3_thread_organize', { threadId, action: 'unsettle' });
    current();
    const accepted = input.manualContinuation
      ? { threadId, runId: candidate.thread.activeRunId, projectId, status: candidate.thread.status, delivery: 'observed-user-continuation' }
      : await t3.call(name, args);
    if (accepted.projectId && accepted.projectId !== projectId || intent !== 'new' && accepted.threadId !== threadId || !accepted.threadId) throw new Error('T3 returned a different routing identity; reconcile the saved route.');
    // A preparing launch may not yet have a run. Retain its thread identity;
    // normal reconciliation resolves the exact run without another launch.
    store.transaction(() => {
      if (input.manualContinuation) {
        const original = workById(store, assignmentWorkId);
        if (!['blocked', 'failed'].includes(original?.status) || store.get(`stop:${assignmentWorkId}`)
          || store.get(`stopped-run:${candidate.owner.previousRunId}`) || store.get(`stopped-run:${accepted.runId}`)
          || !store.get(`workers:${assignmentWorkId}`, []).some(worker => worker.threadId === threadId && worker.runId === candidate.owner.previousRunId)) throw new Error('The original assignment changed or stopped during continuation verification.');
      }
      store.set(key, { ...store.get(key), phase: 'accepted', accepted });
      const workers = store.get(`workers:${workId}`, []);
      store.set(`workers:${workId}`, [...workers.filter(worker => worker.threadId !== accepted.threadId), { threadId: accepted.threadId, runId: accepted.runId, status: accepted.status ?? 'preparing', environmentId, projectId, projectTitle: project.title, title: input.title ?? candidate?.thread.title, originRunId: coordinatorRunId, routingReceipt: key }]);
      store.set(`waiting-workers:${workId}:${coordinatorRunId}`, true);
      if (input.manualContinuation) {
        const original = workById(store, assignmentWorkId);
        const tracked = store.get(`workers:${assignmentWorkId}`, []);
        store.set(`workers:${assignmentWorkId}`, [...tracked.filter(worker => worker.threadId !== threadId), { ...candidate.owner, routingReceipt: key }]);
        store.set(`waiting-workers:${assignmentWorkId}:${original.run_id}`, true);
        store.put('work', { ...original, status: 'waiting_for_workers', result: null, error: null, updated_at: new Date().toISOString() });
        const queue = store.get('queue', []), entry = queue.find(item => item.workId === assignmentWorkId);
        if (entry) { entry.status = 'running'; entry.completion = null; entry.blockKind = null; entry.updatedAt = new Date().toISOString(); store.set('queue', queue); }
      }
      if (input.purpose === 'shipment') store.set(`release-required:${workId}`, true);
    });
    return accepted;
  }
}
