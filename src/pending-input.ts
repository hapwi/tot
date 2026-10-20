import type { T3 } from './t3.ts';
import { type Connections, workerEnvironment } from './connections.ts';
import { createHash } from 'node:crypto';
import type { Store } from './store.ts';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stamp = () => new Date().toISOString();

// These are questions, never permission requests. T3's dedicated pending-request
// tools provide that boundary; no general runtime-request/approval endpoint is used.
export function validateAnswers(questions, answers: { 'choice id': string; many: string[]; text: string; }|{ extra: string; 'choice id': string; many: string[]; text: string; }                                                                                                                              ) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new Error('Choose an answer for this request.');
  if (Object.keys(answers).some(id => !questions.some((q: { id: string; })                  => q.id === id))) throw new Error('The questions changed. Refresh before answering.');
  const result = Object.create(null);
  for (const question of questions) {
    const answer = answers[question.id];
    if (answer === undefined && question.required === false) continue;
    const options = question.options.map((option) => option.value ?? option.label);
    const optionSet = new Set(options);
    const valid = Array.isArray(answer)
      ? question.multiSelect && answer.length > 0 && new Set(answer).size === answer.length && answer.every(value => typeof value === 'string' && optionSet.has(value))
      : typeof answer === 'string' && answer.length <= 24000 && (optionSet.has(answer) || (question.allowCustomAnswer !== false && (answer.trim().length > 0 || question.initialAnswer !== undefined || question.required === false)));
    if (!valid) throw new Error('Answer the current questions using their available choices or allowed text.');
    result[question.id] = answer;
  }
  return result;
}

function checkedQuestions(data, requestId) {
  const questions = data?.questions;
  if (data?.requestId !== requestId || !Array.isArray(questions) || !questions.length || questions.length > 100 || new Set(questions.map(q => q.id)).size !== questions.length || questions.some(q => typeof q.id !== 'string' || !q.id || typeof q.question !== 'string' || !Array.isArray(q.options) || q.options.some((o) => typeof o.label !== 'string' || (o.value !== undefined && typeof o.value !== 'string')))) throw new Error('T3 returned a question that could not be verified.');
  return questions;
}

export class PendingInputs {
  store;
  t3;
  notify;
  polling;
  responding;
  verified;
  checked;

  constructor(store: Store       , t3: T3, notify = () => {}) {
    this.store = store; this.t3 = t3; this.notify = notify;
    this.polling = null; this.responding = new Map();
    this.verified = false;
    this.checked = new Map();
  }
  environment() { return this.t3.connection()?.environmentId; }
  targets() {
    const connection = this.t3.connection();
    if (!connection) return [];
    const messages = this.store.all('messages');
    const coordinators = new Map();
    for (const coordinator of this.store.all('coordinators')) if (!coordinators.has(coordinator.id)) coordinators.set(coordinator.id, coordinator);
    const targets = new Map();
    for (const work of this.store.all('work')) {
      const environment = this.store.get(`work-environment:${work.id}`);
      const proven = environment ? environment === connection.environmentId : work.credential_id === connection.credentialId || messages.some((m) => m.work_id === work.id && this.store.get(`message-environment:${m.id}`) === connection.environmentId);
      const coordinator = coordinators.get(work.coordinator_id);
      if (proven && coordinator?.thread_id) targets.set(coordinator.thread_id, { threadId: coordinator.thread_id, projectId: coordinator.project_id, title: 'Tot conversation', workId: work.id });
      for (const worker of this.store.get(`workers:${work.id}`, [])) if (worker.threadId && worker.environmentId === connection.environmentId && workerEnvironment(this.store, work.id) === connection.environmentId) targets.set(worker.threadId, { threadId: worker.threadId, projectId: worker.projectId, title: worker.title ?? 'Project work', workId: work.id });
    }
    return [...targets.values()];
  }
  records() { return this.store.get('pending-input-records', []); }
  save(record) {
    const records = this.records(); const index = records.findIndex((r) => r.key === record.key);
    if (index < 0) records.push(record); else records[index] = record;
    this.store.set('pending-input-records', records);
  }
  view() {
    const environmentId = this.environment();
    const tracked = new Set(this.targets().map(t => t.threadId));
    return this.records().filter((r) => r.requestId && r.environmentId === environmentId && tracked.has(r.threadId) && ['pending', 'unverified'].includes(r.status)).map((r) => ({ ...r, status: this.verified ? r.status : 'unverified', error: this.verified ? r.error : 'Checking whether this question is still open…' }));
  }
  async verifyTarget(target, environmentId) {
    if (this.environment() !== environmentId || !this.targets().some(t => t.threadId === target.threadId && t.projectId === target.projectId)) throw new Error('This question belongs to a different connection or assignment.');
    const { thread } = await this.t3.call('t3_thread_read', { threadId: target.threadId, limit: 1, maxCharsPerItem: 1, runLimit: 1 });
    const project = this.t3.catalog()?.projects.find((p) => p.id === thread.projectId)
      ?? this.store.all('coordinators').filter((c) => this.store.get(`coordinator-environment:${c.id}`) === environmentId && c.thread_id === target.threadId && c.project_id === thread.projectId).map((c) => ({ id: c.project_id, title: 'Tot coordinator' }))[0];
    if (!project || (target.projectId && target.projectId !== '__workspace__' && target.projectId !== thread.projectId)) throw new Error('This thread is outside the current project assignment.');
    return { title: thread.title, projectId: project.id, projectTitle: project.title };
  }
  refresh() {
    this.polling ??= this.poll().finally(() => { this.polling = null; });
    return this.polling;
  }
  async poll() {
    const environmentId = this.environment();
    if (!environmentId) return;
    const before = JSON.stringify(this.view());
    // Includes terminal runs: message-mode questions can outlive the provider turn.
    for (const target of this.targets()) {
      if (this.environment() !== environmentId) return;
      const key = `${environmentId}:${target.threadId}`;
      const open = this.records().some((record) => record.environmentId === environmentId && record.threadId === target.threadId && ['pending', 'unverified'].includes(record.status));
      const work = this.store.all('work', 'id=?', target.workId)[0];
      const active = work && !['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back', 'blocked'].includes(work.status);
      if (!open && !active && Date.now() - (this.checked.get(key) ?? 0) < 120000) continue;
      this.checked.set(key, Date.now());
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each target updates the shared question records before the next thread is listed
        const { requestIds } = await this.t3.call('t3_pending_request_list', { threadId: target.threadId });
        if (!Array.isArray(requestIds) || requestIds.some(id => typeof id !== 'string')) throw new Error('T3 could not verify pending questions.');
        let origin = {};
        if (requestIds.length) {
          // eslint-disable-next-line react-doctor/async-await-in-loop -- origin is saved onto the records this target is about to update
          origin = await this.verifyTarget(target, environmentId);
        }
        // Each save read-modify-writes the shared records array, so these reads stay in order.
        for (const requestId of requestIds) {
          const key = digest([environmentId, target.threadId, requestId]);
          const old = this.records().find((r: { key: string; })                   => r.key === key);
          if (old?.status === 'answered') continue;
          try {
            // eslint-disable-next-line react-doctor/async-await-in-loop -- pending-input records are updated one request at a time
            const questions = checkedQuestions(await this.t3.call('t3_pending_request_read', { threadId: target.threadId, requestId }), requestId);
            if (this.environment() !== environmentId) return;
            this.save({ ...old, key, environmentId, threadId: target.threadId, requestId, ...origin, questions, schemaHash: digest(questions), status: 'pending', error: null, firstSeenAt: old?.firstSeenAt ?? stamp() });
          } catch (error) {
            if (this.environment() !== environmentId) return;
            this.save({ ...old, key, environmentId, threadId: target.threadId, requestId, ...origin, questions: old?.questions ?? [], status: 'unverified', error: error.message, firstSeenAt: old?.firstSeenAt ?? stamp() });
          }
        }
        if (this.environment() !== environmentId) return;
        const openStatus = new Set(['pending', 'unverified']);
        const requestIdSet = new Set(requestIds);
        for (const old of this.records().filter((r) => r.environmentId === environmentId && r.threadId === target.threadId && openStatus.has(r.status))) if (!requestIdSet.has(old.requestId)) this.save({ ...old, status: 'resolved', error: null, resolvedAt: stamp() });
      } catch (error) {
        if (this.environment() !== environmentId) return;
        // A failed list is not a question. T3 only has pending input when list returns request ids.
        const existing = this.records().filter((r) => r.requestId && r.environmentId === environmentId && r.threadId === target.threadId && ['pending', 'unverified'].includes(r.status));
        for (const record of existing) this.save({ ...record, status: 'unverified', error: error.message });
      }
    }
    this.verified = true;
    if (JSON.stringify(this.view()) !== before) this.notify();
  }
  respond(input) {
    if (typeof input.key !== 'string' || typeof input.schemaHash !== 'string') throw new Error('Refresh the question before answering.');
    const fingerprint = digest([input.schemaHash, input.answers]);
    const existing = this.responding.get(input.key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new Error('An earlier answer is still being confirmed.');
      return existing.promise;
    }
    const promise = this.send(input).finally(() => this.responding.delete(input.key));
    this.responding.set(input.key, { promise, fingerprint }); return promise;
  }
  async send({ key, schemaHash, answers }) {
    if (this.polling) await this.polling;
    const record = this.records().find((r) => r.key === key);
    const environmentId = this.environment();
    const target = record && this.targets().find(t => t.threadId === record.threadId);
    if (!record || !target || record.environmentId !== environmentId || !record.requestId) throw new Error('This question no longer belongs to the current assignment.');
    if (record.status === 'answered') {
      const attempt = this.store.get(`pending-input-attempt:${key}`);
      if (attempt?.schemaHash !== schemaHash || digest(attempt.answers) !== digest(validateAnswers(record.questions, answers))) throw new Error('A different answer was already confirmed for this question.');
      return { status: 'answered', sequence: record.sequence };
    }
    if (record.status === 'resolved') return { status: 'resolved' };
    await this.verifyTarget(target, environmentId);
    const args = { threadId: record.threadId, requestId: record.requestId };
    const listed = await this.t3.call('t3_pending_request_list', { threadId: record.threadId });
    if (!listed.requestIds?.includes(record.requestId)) { this.save({ ...record, status: 'resolved', resolvedAt: stamp() }); this.notify(); return { status: 'resolved' }; }
    const questions = checkedQuestions(await this.t3.call('t3_pending_request_read', args), record.requestId);
    if (digest(questions) !== schemaHash || schemaHash !== record.schemaHash) { await this.refresh(); throw new Error('The questions changed. Review the current version before sending.'); }
    const validated = validateAnswers(questions, answers);
    const previous = this.store.get(`pending-input-attempt:${key}`);
    if (previous && ['sending', 'unconfirmed'].includes(previous.status)) throw new Error('An earlier answer is not confirmed. Its native request must be reconciled before another answer can be sent.');
    // Recheck ownership after asynchronous reads, immediately before the write.
    if (this.environment() !== environmentId || !this.targets().some(t => t.threadId === record.threadId && t.projectId === target.projectId)) throw new Error('The connection or assignment changed. Your answer was not sent.');
    this.store.set(`pending-input-attempt:${key}`, { answers: validated, schemaHash, status: 'sending', startedAt: stamp() });
    try {
      const result = await this.t3.call('t3_pending_request_respond', { ...args, answers: validated });
      if (!Number.isSafeInteger(result.sequence)) throw new Error('T3 did not confirm the answer. Check its current status before retrying.');
      this.store.set(`pending-input-attempt:${key}`, { answers: validated, schemaHash, status: 'answered', sequence: result.sequence, confirmedAt: stamp() });
      this.save({ ...record, status: 'answered', sequence: result.sequence, resolvedAt: stamp(), error: null });
      this.notify(); return { status: 'answered', sequence: result.sequence };
    } catch (error) {
      this.store.set(`pending-input-attempt:${key}`, { answers: validated, schemaHash, status: 'unconfirmed', error: error.message, updatedAt: stamp() });
      this.save({ ...record, status: 'unverified', error: 'Answer not confirmed. Check the current question before retrying.' });
      this.notify(); throw error;
    }
  }
}

export class PendingInputConnections {
  store;
  inputs;

  constructor(store: Store       , roles: Connections             , notify: (() => void)|undefined                        ) {
    this.store = store;
    this.inputs = [new PendingInputs(store, roles.worker, notify), new PendingInputs(store, roles.managed, notify)];
  }
  view() { return this.inputs.flatMap((input) => input.view()); }
  async refresh() { for (const input of this.inputs) await input.refresh(); }
  respond(input) {
    const record = this.store.get('pending-input-records', []).find((record) => record.key === input.key);
    const target = record && this.inputs.find((item) => item.environment() === record.environmentId);
    if (!target) throw new Error('This pending question has no authorized environment.');
    return target.respond(input);
  }
}
