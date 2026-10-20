import { taskTitle } from './goal-progress.js';
import { brief, plain, withoutProject } from './work-labels.js';

// One todo-style line per user-requested piece of T3 work, derived from the durable records that
// already own it: goal grouping, accepted workers, assessed outcomes, delivered reports, ordered
// follow-through, pending questions, stops and shipment receipts. It stores nothing of its own.

const ACTIVE_WORKER = new Set(['preparing', 'queued', 'starting', 'running', 'waiting']);
const ORDER = ['needs-input', 'working', 'checking', 'queued', 'ready-to-test', 'blocked', 'failed', 'held', 'done', 'shipped'];
export const FINISHED = new Set(['done', 'shipped']);
const RECENT_FINISHED = 5;
const RECENT_MS = 12 * 60 * 60 * 1000;
// Live work, questions and saved follow-through always show; anything else only while it is recent.
const ALWAYS = new Set(['needs-input', 'working', 'held']);

function workState({ workers, outcome, report, ordered, stopped, questions, shipment }) {
  if (questions) return { state: 'needs-input', label: 'Needs your input' };
  if (shipment) return { state: 'shipped', label: shipment.version ? `Shipped in ${shipment.version}` : 'Shipped' };
  if (stopped || ordered?.gate === 'stopped') return { state: 'held', label: 'Stopped' };
  if (workers.some(worker => ACTIVE_WORKER.has(worker.status))) {
    return workers.some(worker => ['starting', 'running', 'waiting'].includes(worker.status)) ? { state: 'working', label: 'Working' } : { state: 'queued', label: 'Starting' };
  }
  if (outcome?.status === 'completed') {
    // A finished turn is not delivery; only an assessed outcome reaches here, and only a completed
    // report that needs no shipment counts as done. Everything else waits on the user's test.
    return report?.status === 'completed' && ordered?.completion !== 'shipment' ? { state: 'done', label: 'Done' } : { state: 'ready-to-test', label: 'Ready to test' };
  }
  if (outcome?.status === 'blocked' || report?.status === 'blocked') return { state: 'blocked', label: 'Blocked' };
  if (outcome?.status === 'failed' || report?.status === 'failed') return { state: 'failed', label: 'Failed' };
  if (ordered?.gate === 'deferred') return { state: 'held', label: 'On hold' };
  if (workers.length) return { state: 'checking', label: 'Checking result' };
  return { state: 'queued', label: 'Queued' };
}

export function workSummary(store, pendingInputs = [], now = Date.now()) {
  const projects = new Map((store.get('discovery')?.projects ?? []).map(project => [project.id, project.title]));
  const ordered = store.get('ordered-work')?.items ?? [];
  const shipments = store.get('release-events', []).filter(release => release.status === 'shipped');
  const reports = new Map();
  for (const row of store.db.prepare("SELECT value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.status') IS NOT NULL").all()) {
    const report = JSON.parse(row.value), at = report.deliveredAt ?? report.preparedAt ?? '';
    if (!report.event?.workId || report.phase === 'dismissed') continue;
    if ((reports.get(report.event.workId)?.at ?? '') <= at) reports.set(report.event.workId, { status: report.status, at });
  }
  const groups = new Map();
  for (const row of store.all('work', '1=1 ORDER BY created_at ASC')) {
    if (store.get(`work-kind:${row.id}`) === 'provider-control') continue;
    // Steering and follow-ups join the goal they were routed to, so one request stays one line.
    const id = store.get(`work-goal:${row.id}`) ?? row.id;
    const workers = store.get(`workers:${row.id}`, []);
    const group = groups.get(id) ?? { id, rows: [], workers: [] };
    group.rows.push(row); group.workers.push(...workers);
    groups.set(id, group);
  }
  const items = [];
  for (const group of groups.values()) {
    const owner = group.rows.find(row => row.id === group.id) ?? group.rows[0];
    const goal = store.get(`goal:${group.id}`);
    if (!group.workers.length && !(goal?.version > 0)) continue;
    const threads = new Set(group.workers.map(worker => worker.threadId));
    const item = ordered.find(entry => entry.workId && group.rows.some(row => row.id === entry.workId));
    const projectId = group.workers[0]?.projectId ?? owner.project_id;
    const project = plain(projects.get(projectId) ?? '');
    const { state, label } = workState({
      workers: [...new Map(group.workers.map(worker => [worker.threadId, worker])).values()],
      outcome: store.get(`provider-outcome:${group.id}`), report: reports.get(group.id), ordered: item,
      stopped: group.rows.some(row => store.get(`stop:${row.id}`)),
      questions: pendingInputs.some(request => request.status === 'pending' && threads.has(request.threadId)),
      shipment: shipments.find(release => group.rows.some(row => row.id === release.workId)),
    });
    const updatedAt = group.rows.reduce((latest, row) => row.updated_at > latest ? row.updated_at : latest, '');
    if (!item && !ALWAYS.has(state) && !(now - Date.parse(updatedAt) < RECENT_MS)) continue;
    items.push({ id: group.id, title: withoutProject(plain(taskTitle(goal, group.workers, owner.request)).replace(/\s*\[tot:[^\]]*\]/g, ''), project), project, state, label, asked: brief(owner.request, 90), updatedAt, threadId: group.workers.at(-1)?.threadId ?? null });
  }
  for (const entry of ordered) {
    if (entry.workId || entry.gate === 'cancelled') continue;
    items.push({ id: `ordered:${entry.id}`, title: plain(entry.title), project: '', state: entry.gate === 'continue' ? 'queued' : 'held', label: { continue: 'Queued', check: 'Asks before starting', stopped: 'Stopped', deferred: 'On hold' }[entry.gate] ?? 'Queued', asked: '', updatedAt: '', threadId: null });
  }
  const open = items.filter(item => !FINISHED.has(item.state)).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.updatedAt.localeCompare(a.updatedAt));
  const finished = items.filter(item => FINISHED.has(item.state)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT_FINISHED);
  return { items: [...open, ...finished] };
}
