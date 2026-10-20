import { requestWorkflow, withWorkflowContext } from '../hapstack-context.ts';
import { taskTarget, versionedTitle } from '../task-target.ts';
import { createHash } from 'node:crypto';
import { rememberNativePullRequests } from './result-cards.ts';
import { ensureGoal } from '../goal-progress.ts';
import { assertWriterAvailable, canonicalTaskId, continuationGate, reserveFocusedScope } from '../autonomous-coordination.ts';
import { taskLifecycle } from '../task-lifecycle.ts';
import { projectOwner } from '../project-routing.ts';
import { assertOrderedContinuation, bindOrderedContinuation } from '../ordered-work.ts';
import type { T3ChatCoordinator } from './coordinator.ts';

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const modes = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];

// The regular T3 instance owns the schemas, implementations and execution state.
// Tot supplies caller context across the instance boundary and retains acceptance
// receipts for its project-lead harness. It does not implement another launcher.
export class WorkerMcp {
  chat;
  pending;

  constructor(chat: T3ChatCoordinator                   ) { this.chat = chat; this.pending = new Set(); }
  async tools() {
    const connection = this.chat.worker.connection();
    if (!connection) return [];
    const identity = hash([connection.environmentId, connection.credentialId]);
    if (this.catalog?.identity === identity && Date.now() - this.catalog.checkedAt < 30000) return this.catalog.tools;
    if (!this.refreshing) this.refreshing = this.chat.worker.rpc('tools/list', {}, 10000).then((result) => {
      if (!Array.isArray(result.tools)) throw new Error('Regular T3 did not advertise its MCP tools.');
      this.catalog = { identity, tools: result.tools, checkedAt: Date.now() };
      return result.tools;
    }).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
  async call(binding, name: string        , input) {
    const { chat } = this, { store, worker } = chat;
    const authority = chat.source(binding), verified = await authority.verify();
    if (store.get(`report-only:${binding.sourceWorkId}`)) throw new Error('This pending report permits visible delivery only, not historical reads or mutations.');
    const environmentId = worker.connection()?.environmentId;
    if (!environmentId || !store.get('discovery')?.projects) throw new Error('Connect the regular T3 project environment first.');
    if (!(await this.tools()).some((tool) => tool.name === name)) throw new Error('This tool is not advertised by the connected T3 instance.');
    let args = { ...input };
    const launch = name === 't3_thread_launch';
    const send = name === 't3_thread_send';
    const brief = store.get(`developer-brief:${binding.sourceWorkId}`);
    const selectedBrief = brief && brief.message === input.message && brief.runId === binding.coordinatorRunId ? brief : null;
    const requestWorkId = selectedBrief?.assignmentWorkId ?? binding.workId;
    const reference = store.get(`message-task:${requestWorkId}`);
    const referencedTask = reference?.goalWorkId && canonicalTaskId(store, reference.goalWorkId);
    const unfinishedReference = referencedTask && !['done', 'shipped', 'superseded'].includes(taskLifecycle(store, referencedTask)?.status);
    if (launch && unfinishedReference) throw new Error('This follow-up selected an unfinished canonical task. Continue its suitable accepted owner instead of launching a duplicate.');
    if (launch && selectedBrief?.projectId && selectedBrief.projectId !== args.projectId) throw new Error('The launch project differs from the selected request.');
    const ordered = store.get(`ordered-control:${binding.sourceWorkId}`);
    if (ordered && (launch || send || !/(_read|_list|_status|_capabilities)$/.test(name))) assertOrderedContinuation(store, binding.sourceWorkId);
    const requestKey = `native-mcp:${binding.sourceWorkId}:${hash([name, input, ...(selectedBrief ? [requestWorkId] : [])])}` as const;
    const notification = store.get(`work-kind:${binding.sourceWorkId}`) === 'provider-control';
    if (notification && ['t3_thread_launch', 'create_threads', 'delegate_task'].includes(name)) throw new Error('A worker notification cannot start independent work. Continue only its accepted assignment.');
    let owner, target;
    if (send) {
      const receipt = store.get(requestKey);
      if (receipt?.phase === 'accepted' && receipt.environmentId === environmentId) return receipt.result;
      const ownerIds = new Set(), ownerships = [];
      for (const work of store.all('work')) for (const worker of store.get(`workers:${work.id}`, [])) {
        if (worker.threadId !== args.threadId || worker.environmentId !== environmentId) continue;
        // The receipt's exact assignment wins over a goal's latest revision.
        const anchor = worker.assignmentWorkId ?? work.id;
        ownerIds.add(canonicalTaskId(store, anchor));
        ownerships.push(store.get(`workers:${anchor}`, []).some(saved => saved.threadId === args.threadId && saved.runId === worker.runId) ? anchor : work.id);
      }
      const owners = [...ownerIds].map(id => chat.work(id)).filter(Boolean);
      if (owners.length > 1) throw new Error('This thread has ambiguous assignment ownership. Reconcile its original owner first.');
      owner = ownerships.includes(owners[0]?.id) ? owners[0] : ownerships.map(id => chat.work(id)).filter(Boolean).at(-1);
      if (unfinishedReference && owner && canonicalTaskId(store, owner.id) !== referencedTask) throw new Error('Continue the exact task selected in the composer.');
      if (notification && (!owner || canonicalTaskId(store, owner.id) !== canonicalTaskId(store, binding.workId))) throw new Error('A worker notification can continue only its exact accepted assignment.');
      if (owner) {
        const gate = continuationGate(store, owner.id);
        if (gate) throw new Error(gate);
        assertWriterAvailable(store, owner.id, args.threadId);
        ({ thread: target } = await projectOwner(store, worker, owner.id, args.threadId));
      }
      else {
        const result = await worker.call('t3_thread_read', { threadId: args.threadId, limit: 1, maxCharsPerItem: 1 });
        target = result.thread;
        if (target?.threadId !== args.threadId || !target.projectId || target.archived || target.parentThreadId || ['interrupted', 'cancelled'].includes(target.status)
          || store.get(`stopped-run:${target.latestRunId}`)) throw new Error('The target is unavailable, stopped or a delegated child. Inspect the exact thread before continuing.');
      }
      if (selectedBrief?.projectId && selectedBrief.projectId !== target.projectId) throw new Error('The worker project differs from the selected request.');
    }
    if (send) args.clientRequestId ??= `tot-send-${hash([environmentId, requestWorkId, input]).slice(0, 40)}`;
    if ((launch || send) && typeof args.message === 'string') {
      const content = selectedBrief?.content ?? args.message;
      const workflowWorkId = owner?.id ?? requestWorkId;
      args.message = withWorkflowContext(content, requestWorkflow(store, workflowWorkId, () => chat.engine?.bundleFor(workflowWorkId)));
    }
    if (launch) {
      args.title = versionedTitle(args.title, taskTarget(store, requestWorkId, args.projectId)?.version);
      if (args.title?.length > 160) throw new Error('The version and task title must fit 160 characters.');
      const catalog = await worker.call('orchestrator_capabilities');
      const session = chat.session();
      args.modelSelection ??= chat.modelSelection(session.selection);
      args.runtimeMode ??= session.selection.runtimeMode;
      const ceiling = catalog.runtimeMode ?? 'approval-required';
      if (!modes.includes(args.runtimeMode) || !modes.includes(ceiling) || modes.indexOf(args.runtimeMode) > modes.indexOf(ceiling)
        || modes.indexOf(args.runtimeMode) > modes.indexOf(verified.thread.runtimeMode)) throw new Error('The requested runtime mode exceeds the current caller or worker grant.');
    }
    const key = requestKey;
    const slot = `native-mcp-pending:${requestWorkId}:${args.projectId ?? args.threadId ?? name}`;
    if (launch || send) {
      const previous = store.get(key);
      if (previous?.environmentId && previous.environmentId !== environmentId) throw new Error('This acceptance belongs to another worker environment.');
      if (previous?.phase === 'accepted') return previous.result;
      const pending = store.get(slot);
      if (this.pending.has(slot) || pending && store.get(pending)?.phase === 'uncertain') throw new Error('T3 acceptance is uncertain. Inspect the saved native receipt and exact thread before retrying.');
      const goal = store.get(`goal:${store.get(`work-goal:${requestWorkId}`) ?? requestWorkId}`);
      if (launch && goal && goal.projectId !== args.projectId && !selectedBrief?.coordination) throw new Error('Select the independent accepted request for this project before launching.');
      if (launch) reserveFocusedScope(store, { workId: requestWorkId, projectId: args.projectId, environmentId, receiptKey: key,
        workspace: args.workspaceStrategy ?? { type: 'root' }, scope: selectedBrief?.coordination ?? { key: requestWorkId, files: ['*'], dependsOn: [], integrationOwnerWorkId: requestWorkId } });
      this.pending.add(slot);
      store.set(key, { phase: 'uncertain', environmentId, source: verified.provenance, tool: name, assignmentWorkId: owner?.id ?? requestWorkId, threadId: args.threadId, projectId: target?.projectId ?? args.projectId, workspaceStrategy: args.workspaceStrategy ?? null, coordination: selectedBrief?.coordination ?? null, workflow: store.get('preferences', {})?.hapstack === false ? { enabled: false } : store.get(`work-hapstack-state:${owner?.id ?? requestWorkId}`), brief: selectedBrief, createdAt: new Date().toISOString() });
      store.set(slot, key);
    }
    let dispatchAttempted = false;
    try {
      authority.assertCurrent();
      if (selectedBrief && selectedBrief.feedbackIds.some((id) => store.get(`stop:${id}`))) throw new Error('The selected task feedback was stopped.');
      if (ordered && (launch || send)) assertOrderedContinuation(store, binding.sourceWorkId);
      if (worker.connection()?.environmentId !== environmentId) throw new Error('The connected worker environment changed.');
      if (send && owner) {
        const gate = continuationGate(store, owner.id);
        if (gate) throw new Error(gate);
        assertWriterAvailable(store, owner.id, args.threadId);
      }
      dispatchAttempted = true;
      const result = await worker.rpc('tools/call', { name, arguments: args });
      if (name === 'list_thread_pull_requests') rememberNativePullRequests(store, worker, binding.sourceWorkId, args.threadId, result);
      if (launch || send) {
        const accepted = result.structuredContent ?? result.content?.filter((item: { type: string; })                    => item.type === 'text').map((item: { text: string; })                    => { try { return JSON.parse(item.text); } catch { return null; } }).find(Boolean);
        if (result.isError) {
          // A tool-level error is not evidence that an attempted launch never existed.
          store.set(key, { ...store.get(key), result, phase: 'uncertain' });
          return result;
        }
        if (!accepted?.threadId) throw new Error('T3 acceptance did not identify its thread. Preserve the receipt for reconciliation.');
        if (send && accepted.threadId !== args.threadId) throw new Error('T3 acceptance identified a different target thread. Preserve its receipt for reconciliation.');
        const projectId = accepted.projectId ?? target?.projectId ?? args.projectId;
        const workId = owner?.id ?? requestWorkId;
        store.transaction(() => {
          store.set(key, { ...store.get(key), phase: 'accepted', accepted, result });
          const workers = store.get(`workers:${workId}`, []);
          const previous = workers.find((item) => item.threadId === accepted.threadId);
          store.set(`workers:${workId}`, [...workers.filter((item) => item.threadId !== accepted.threadId), { ...previous, threadId: accepted.threadId, runId: accepted.runId ?? previous?.runId, ...(accepted.modelSelection?.instanceId ? { modelSelection: { instanceId: accepted.modelSelection.instanceId, model: accepted.modelSelection.model ?? null } } : {}), projectId, environmentId, status: accepted.status ?? 'preparing', title: args.title ?? previous?.title, targetVersion: taskTarget(store, workId, projectId)?.version, originRunId: binding.coordinatorRunId, sourceEnvironmentId: verified.provenance.environmentId, assignmentWorkId: workId, routingReceipt: key }]);
          store.set(`work-worker-environment:${workId}`, environmentId);
          store.set(`waiting-workers:${workId}:${binding.coordinatorRunId}`, true);
          if (projectId) ensureGoal(store, workId, projectId, workId, true);
          const requestGoal = store.get(`goal:${store.get(`work-goal:${requestWorkId}`) ?? requestWorkId}`);
          if (projectId && send && requestWorkId !== workId && (!requestGoal || requestGoal.projectId === projectId)) ensureGoal(store, requestWorkId, projectId, workId);
          bindOrderedContinuation(store, binding.sourceWorkId, workId);
        });
      }
      return result;
    } catch (error) {
      if ((launch || send) && (!dispatchAttempted || error.nonAccepted === true)) store.set(key, { ...store.get(key), phase: 'rejected' });
      throw error;
    } finally { this.pending.delete(slot); }
  }
}
