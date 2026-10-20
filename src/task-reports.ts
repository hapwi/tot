import { taskTitle } from './goal-progress.ts';
import { workById } from './coordinator-source.ts';
import { plain, brief, withoutProject, sameText } from './work-labels.ts';
import type { Store } from './store.ts';

const clean = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
const excerpt = (value) => clean(value).slice(0, 240);

function reportContext(store: Store, work, worker, goal) {
  const source = store.get(`work-source:${work.id}`);
  const project = store.get('discovery')?.projects.find((project) => project.id === worker.projectId);
  const ordered = store.get('ordered-work')?.items ?? [];
  const position = ordered.findIndex((item) => item.workId === work.id);
  const shipment = store.get('release-events', []).find((release) => release.workId === work.id && release.status === 'shipped');
  return { workId: work.id, projectId: worker.projectId, project: clean(project?.title ?? worker.projectId),
    title: clean(taskTitle(goal, [worker], work.request)), request: excerpt(work.request),
    messageId: source?.messageId ?? work.message_id ?? work.id,
    source, worker: { environmentId: worker.environmentId, threadId: worker.threadId, runId: worker.runId },
    done: (goal?.done ?? []).slice(-2).map((item) => excerpt(item.text)),
    next: (goal?.next ?? []).slice(0, 2).map(excerpt),
    parts: (goal?.parts ?? []).filter((part: { state: string; })                     => part.state !== 'done').slice(0, 4).map((part) => ({ label: excerpt(part.label), state: part.state })),
    ordered: position < 0 ? [] : ordered.slice(position + 1).filter((item: { gate: string; })                    => item.gate !== 'cancelled').slice(0, 2).map((item) => ({ title: excerpt(item.title), gate: item.gate })),
    shipment: shipment ? { version: shipment.version, commit: shipment.commit } : null };
}

// Visible wording only. Exact ids and provenance stay in report.context.
const LABELS = { completed: '🟢 **Done**', 'local-review': '🟡 **Ready for your review**', 'needs-input': '🟠 **Needs your input**', blocked: '🔴 **Blocked**', failed: '🔴 **Failed**', running: '🔵 **In progress**' };
const PART_STATES = { planned: 'planned', accepted: 'starting', preparing: 'starting', running: 'in progress', blocked: 'blocked', 'local-review': 'ready for review' };
const GATES = { continue: 'next', check: 'asks first', stopped: 'stopped', deferred: 'on hold' };
function contextText(context, input: { kind: string; status: string; summary: string; }                                                    , store: Store) {
  const project = plain(context.project), title = withoutProject(plain(context.title), project);
  const label = input.kind === 'review' && input.status !== 'needs-input' ? '🟡 **Review ready**' : LABELS[input.status];
  const lines = [[label, project, title].filter(Boolean).join(' · ')];
  const asked = brief(context.request);
  if (asked && !sameText(asked, title)) lines.push(`> You asked: “${asked}”`);
  lines.push('', input.summary.trim());
  const facts = [];
  const open = [...context.next.map((item) => brief(item)), ...context.parts.map((part) => `${brief(part.label, 80)} (${PART_STATES[part.state] ?? part.state})`)];
  if (open.length) facts.push(`- Still open: ${open.join('; ')}`);
  if (context.ordered.length) facts.push(`- Up next: ${context.ordered.map((item) => `${brief(item.title, 60)}${GATES[item.gate] && item.gate !== 'continue' ? ` (${GATES[item.gate]})` : ''}`).join('; ')}`);
  if (context.shipment) facts.push(`- Shipped${context.shipment.version ? ` in ${context.shipment.version}` : ''}`);
  else if (input.status === 'completed' || input.status === 'local-review') facts.push('- Not shipped');
  if (facts.length) lines.push('', ...facts);
  const connection = store.get('connection');
  const endpoint = process.env.TOT_T3_PUBLIC_ENDPOINT ?? connection?.endpoint;
  if (connection?.environmentId === context.worker.environmentId && /^https?:\/\//.test(endpoint ?? '')) {
    const path = `/${encodeURIComponent(context.worker.environmentId)}/${encodeURIComponent(context.worker.threadId)}`;
    lines.push('', `[Open the worker thread](${new URL(path, endpoint).href})`);
  }
  return lines.join('\n');
}

export function prepareTaskReport(store: Store       , control, input) {
  const proof = store.get(`worker-control:${control.id}`), report = proof?.reportKey && store.get(proof.reportKey);
  if (!report || report.event.workId !== proof.workId || report.event.threadId !== proof.threadId || report.event.runId !== proof.runId) throw new Error('Choose the exact pending worker report.');
  if (store.get(`stop:${proof.workId}`) || store.get(`stopped-run:${proof.runId}`)
    || !store.get(`workers:${proof.workId}`, []).some((worker) => worker.threadId === proof.threadId && worker.runId === proof.runId && worker.environmentId === report.event.environmentId)) throw new Error('This report no longer belongs to the exact accepted worker.');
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
    const worker = workers.find((worker) => worker.environmentId === report.event.environmentId && worker.threadId === proof.threadId && worker.runId === proof.runId);
    const goal = store.get(`goal:${store.get(`work-goal:${work.id}`) ?? work.id}`);
    report.context = reportContext(store, work, worker, goal);
    report.text = contextText(report.context, input, store);
    report.kind = input.kind; report.status = input.status;
  }
  const source = store.get(`work-source:${control.id}`);
  store.set(proof.reportKey, { ...report, phase: 'prepared', source: { sessionId: source.sessionId, runId: control.run_id }, preparedAt: new Date().toISOString() });
  return { text: report.text, guidance: 'Output this complete text once in a visible reply. Delivery is acknowledged only after that reply is saved.' };
}

export function reconcileTaskReports(store: Store) {
  const rows = store.db.prepare("SELECT messages.id FROM messages JOIN settings ON settings.key='message-source:' || messages.id WHERE messages.role='assistant' AND json_extract(settings.value,'$.streaming')=0 AND EXISTS (SELECT 1 FROM settings reports WHERE reports.key GLOB 'worker-report:*' AND json_extract(reports.value,'$.phase')='prepared' AND json_extract(reports.value,'$.source.runId')=json_extract(settings.value,'$.runId') AND json_extract(reports.value,'$.source.sessionId')=json_extract(settings.value,'$.sessionId'))").all();
  for (const row of rows) acknowledgeTaskReports(store, row.id);
}

export function acknowledgeTaskReports(store: Store, messageId: string        ) {
  const message = store.all('messages', 'id=?', messageId)[0], source = store.get(`message-source:${messageId}`);
  if (message?.role !== 'assistant' || !source || source.streaming !== false || !message.text.trim()) return;
  for (const row of store.db.prepare("SELECT key,value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.phase')='prepared'").all()) {
    const report = JSON.parse(row.value);
    if (report.source?.sessionId !== source.sessionId || report.source.runId !== source.runId || !message.text.includes(report.text)) continue;
    if (report.context) {
      store.set(`message-report:${messageId}`, { reportKey: row.key, ...report.context, kind: report.kind, status: report.status });
      store.set(`message-reply:${messageId}`, report.context.messageId);
    }
    store.set(row.key, { ...report, phase: 'delivered', messageId, deliveredAt: new Date().toISOString() });
    const wake = store.get(report.key);
    if (wake) store.set(report.key, { ...wake, phase: 'delivered' });
  }
}
