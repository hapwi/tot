import { taskTitle } from './goal-progress.js';
import { workById } from './coordinator-source.js';

const clean = value => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
export function prepareTaskReport(store, control, input) {
  const proof = store.get(`worker-control:${control.id}`), report = proof?.reportKey && store.get(proof.reportKey);
  if (!report || report.event.workId !== proof.workId || report.event.threadId !== proof.threadId || report.event.runId !== proof.runId) throw new Error('Choose the exact pending worker report.');
  if (store.get(`stop:${proof.workId}`) || store.get(`stopped-run:${proof.runId}`)
    || !store.get(`workers:${proof.workId}`, []).some(worker => worker.threadId === proof.threadId && worker.runId === proof.runId && worker.environmentId === report.event.environmentId)) throw new Error('This report no longer belongs to the exact accepted worker.');
  if (report.phase === 'delivered') return { delivered: true, messageId: report.messageId };
  if (input.kind === 'no-change') {
    if (report.event.update.kind !== 'progress') throw new Error('A result or question must remain pending until visibly reported.');
    store.set(proof.reportKey, { ...report, phase: 'dismissed' });
    return { silent: true };
  }
  if (!report.text) {
    if (!['review', 'input', 'result', 'progress'].includes(input.kind) || !clean(input.summary) || input.summary.length > 3000
      || !['needs-input', 'completed', 'blocked', 'failed', 'local-review', 'running'].includes(input.status)) throw new Error('Give a concise review, input, result or progress update with its actual status and summary.');
    if (input.status === 'completed' && store.get(`provider-outcome:${proof.workId}`)?.status !== 'completed') throw new Error('Assess the exact accepted result before reporting completion.');
    if (input.kind === 'input' && report.event.update.kind !== 'question') throw new Error('Input updates need an actual pending worker question.');
    const work = workById(store, proof.workId), workers = store.get(`workers:${work.id}`, []);
    const projectId = workers.find(worker => worker.threadId === proof.threadId && worker.runId === proof.runId)?.projectId;
    const project = store.get('discovery')?.projects.find(project => project.id === projectId);
    const goal = store.get(`goal:${store.get(`work-goal:${work.id}`) ?? work.id}`);
    report.text = `${clean(project?.title ?? projectId)} · ${clean(taskTitle(goal, workers, work.request))} · ${input.kind} · ${input.status}\n${input.summary.trim()}`;
    report.kind = input.kind; report.status = input.status;
  }
  const source = store.get(`work-source:${control.id}`);
  store.set(proof.reportKey, { ...report, phase: 'prepared', source: { sessionId: source.sessionId, runId: control.run_id }, preparedAt: new Date().toISOString() });
  return { text: report.text, guidance: 'Output this complete text once in a visible reply. Delivery is acknowledged only after that reply is saved.' };
}

export function reconcileTaskReports(store) {
  const rows = store.db.prepare("SELECT messages.id FROM messages JOIN settings ON settings.key='message-source:' || messages.id WHERE messages.role='assistant' AND json_extract(settings.value,'$.streaming')=0 AND EXISTS (SELECT 1 FROM settings reports WHERE reports.key LIKE 'worker-report:%' AND json_extract(reports.value,'$.phase')='prepared' AND json_extract(reports.value,'$.source.runId')=json_extract(settings.value,'$.runId') AND json_extract(reports.value,'$.source.sessionId')=json_extract(settings.value,'$.sessionId'))").all();
  for (const row of rows) acknowledgeTaskReports(store, row.id);
}

export function acknowledgeTaskReports(store, messageId) {
  const message = store.all('messages', 'id=?', messageId)[0], source = store.get(`message-source:${messageId}`);
  if (message?.role !== 'assistant' || !source || source.streaming !== false || !message.text.trim()) return;
  for (const row of store.db.prepare("SELECT key,value FROM settings WHERE key LIKE 'worker-report:%' AND json_extract(value,'$.phase')='prepared'").all()) {
    const report = JSON.parse(row.value);
    if (report.source?.sessionId !== source.sessionId || report.source.runId !== source.runId || !message.text.includes(report.text)) continue;
    store.set(row.key, { ...report, phase: 'delivered', messageId, deliveredAt: new Date().toISOString() });
    const wake = store.get(report.key);
    if (wake) store.set(report.key, { ...wake, phase: 'delivered' });
  }
}
