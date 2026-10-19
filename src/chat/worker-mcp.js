import { requestWorkflow, withWorkflowContext } from '../hapstack-context.js';
import { createHash } from 'node:crypto';
import { rememberNativePullRequests } from './result-cards.js';
import { ensureGoal } from '../goal-progress.js';
import { projectOwner } from '../project-routing.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const modes = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];

// The regular T3 instance owns the schemas, implementations and execution state.
// Tot supplies caller context across the instance boundary and retains acceptance
// receipts for its project-lead harness. It does not implement another launcher.
export class WorkerMcp {
  constructor(chat) { this.chat = chat; this.pending = new Set(); }
  async tools() {
    const connection = this.chat.worker.connection();
    if (!connection) return [];
    const identity = hash([connection.environmentId, connection.credentialId]);
    if (this.catalog?.identity === identity && Date.now() - this.catalog.checkedAt < 30000) return this.catalog.tools;
    if (!this.refreshing) this.refreshing = this.chat.worker.rpc('tools/list', {}, 10000).then(result => {
      if (!Array.isArray(result.tools)) throw new Error('Regular T3 did not advertise its MCP tools.');
      this.catalog = { identity, tools: result.tools, checkedAt: Date.now() };
      return result.tools;
    }).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
  async call(binding, name, input) {
    const { chat } = this, { store, worker } = chat;
    const authority = chat.source(binding), verified = await authority.verify();
    const environmentId = worker.connection()?.environmentId;
    if (!environmentId || !store.get('discovery')?.projects) throw new Error('Connect the regular T3 project environment first.');
    if (!(await this.tools()).some(tool => tool.name === name)) throw new Error('This tool is not advertised by the connected T3 instance.');
    let args = { ...input };
    const launch = name === 't3_thread_launch';
    const send = name === 't3_thread_send';
    const requestKey = `native-mcp:${binding.sourceWorkId}:${hash([name, input])}`;
    const notification = store.get(`work-kind:${binding.sourceWorkId}`) === 'provider-control';
    if (notification && ['t3_thread_launch', 'create_threads', 'delegate_task'].includes(name)) throw new Error('A worker notification cannot start independent work. Continue only its accepted assignment.');
    let owner, target;
    if (send) {
      const receipt = store.get(requestKey);
      if (receipt?.phase === 'accepted' && receipt.environmentId === environmentId) return receipt.result;
      const ownerIds = new Set();
      for (const work of store.all('work')) for (const worker of store.get(`workers:${work.id}`, [])) {
        if (worker.threadId !== args.threadId || worker.environmentId !== environmentId) continue;
        const rootId = store.get(`work-goal:${work.id}`) ?? worker.assignmentWorkId ?? work.id;
        ownerIds.add(store.get(`goal:${rootId}`)?.ownerWorkId ?? worker.assignmentWorkId ?? work.id);
      }
      const owners = [...ownerIds].map(id => chat.work(id)).filter(Boolean);
      if (owners.length > 1) throw new Error('This thread has ambiguous assignment ownership. Reconcile its original owner first.');
      owner = owners[0];
      if (notification && owner?.id !== binding.workId) throw new Error('A worker notification can continue only its exact accepted assignment.');
      if (owner) ({ thread: target } = await projectOwner(store, worker, owner.id, args.threadId));
      else {
        const result = await worker.call('t3_thread_read', { threadId: args.threadId, limit: 1, maxCharsPerItem: 1 });
        target = result.thread;
        if (target?.threadId !== args.threadId || !target.projectId || target.archived || target.parentThreadId || ['interrupted', 'cancelled'].includes(target.status)
          || store.get(`stopped-run:${target.latestRunId}`)) throw new Error('The target is unavailable, stopped or a delegated child. Inspect the exact thread before continuing.');
      }
    }
    if ((launch || send) && typeof args.message === 'string') {
      const brief = store.get(`developer-brief:${binding.sourceWorkId}`);
      const content = brief?.message === args.message && typeof brief.content === 'string' ? brief.content : args.message;
      const workflowWorkId = owner?.id ?? binding.sourceWorkId;
      args.message = withWorkflowContext(content, requestWorkflow(store, workflowWorkId, () => chat.engine?.bundleFor(workflowWorkId)));
    }
    if (launch) {
      const catalog = await worker.call('orchestrator_capabilities');
      const session = chat.session();
      args.modelSelection ??= chat.modelSelection(session.selection);
      args.runtimeMode ??= session.selection.runtimeMode;
      const ceiling = catalog.runtimeMode ?? 'approval-required';
      if (!modes.includes(args.runtimeMode) || !modes.includes(ceiling) || modes.indexOf(args.runtimeMode) > modes.indexOf(ceiling)
        || modes.indexOf(args.runtimeMode) > modes.indexOf(verified.thread.runtimeMode)) throw new Error('The requested runtime mode exceeds the current caller or worker grant.');
    }
    const key = requestKey;
    const slot = `native-mcp-pending:${binding.sourceWorkId}:${args.projectId ?? args.threadId ?? name}`;
    if (launch || send) {
      const previous = store.get(key);
      if (previous?.environmentId && previous.environmentId !== environmentId) throw new Error('This acceptance belongs to another worker environment.');
      if (previous?.phase === 'accepted') return previous.result;
      const pending = store.get(slot);
      if (this.pending.has(slot) || pending && store.get(pending)?.phase === 'uncertain') throw new Error('T3 acceptance is uncertain. Inspect the saved native receipt and exact thread before retrying.');
      this.pending.add(slot);
      store.set(key, { phase: 'uncertain', environmentId, source: verified.provenance, tool: name, assignmentWorkId: owner?.id ?? binding.workId, threadId: args.threadId, projectId: target?.projectId ?? args.projectId, workflow: store.get('preferences', {})?.hapstack === false ? { enabled: false } : store.get(`work-hapstack-state:${owner?.id ?? binding.sourceWorkId}`), brief: store.get(`developer-brief:${binding.sourceWorkId}`) ? `developer-brief:${binding.sourceWorkId}` : undefined, createdAt: new Date().toISOString() });
      store.set(slot, key);
    }
    try {
      authority.assertCurrent();
      if (worker.connection()?.environmentId !== environmentId) throw new Error('The connected worker environment changed.');
      const result = await worker.rpc('tools/call', { name, arguments: args });
      if (name === 'list_thread_pull_requests') rememberNativePullRequests(store, worker, binding.sourceWorkId, args.threadId, result);
      if (launch || send) {
        const accepted = result.structuredContent ?? result.content?.filter(item => item.type === 'text').map(item => { try { return JSON.parse(item.text); } catch { return null; } }).find(Boolean);
        if (result.isError) {
          // A tool-level error is not evidence that an attempted launch never existed.
          store.set(key, { ...store.get(key), result, phase: 'uncertain' });
          return result;
        }
        if (!accepted?.threadId) throw new Error('T3 acceptance did not identify its thread. Preserve the receipt for reconciliation.');
        if (send && accepted.threadId !== args.threadId) throw new Error('T3 acceptance identified a different target thread. Preserve its receipt for reconciliation.');
        const projectId = accepted.projectId ?? target?.projectId ?? args.projectId;
        const workId = owner?.id ?? binding.workId;
        store.transaction(() => {
          store.set(key, { ...store.get(key), phase: 'accepted', accepted, result });
          const workers = store.get(`workers:${workId}`, []);
          const previous = workers.find(item => item.threadId === accepted.threadId);
          store.set(`workers:${workId}`, [...workers.filter(item => item.threadId !== accepted.threadId), { ...previous, threadId: accepted.threadId, runId: accepted.runId ?? previous?.runId, projectId, environmentId, status: accepted.status ?? 'preparing', title: args.title ?? previous?.title, originRunId: binding.coordinatorRunId, sourceEnvironmentId: verified.provenance.environmentId, assignmentWorkId: workId, routingReceipt: key }]);
          store.set(`work-worker-environment:${workId}`, environmentId);
          store.set(`waiting-workers:${workId}:${binding.coordinatorRunId}`, true);
          if (projectId) ensureGoal(store, workId, projectId, workId, true);
          if (projectId && workId !== binding.workId) ensureGoal(store, binding.workId, projectId, workId);
        });
      }
      return result;
    } catch (error) {
      if ((launch || send) && error.nonAccepted === true) store.set(key, { ...store.get(key), phase: 'rejected' });
      throw error;
    } finally { this.pending.delete(slot); }
  }
}
