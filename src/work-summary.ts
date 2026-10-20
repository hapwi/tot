import { taskTitle } from './goal-progress.ts';
import { brief, humanText, plain, withoutProject } from './work-labels.ts';
import { lifecycleSnapshot, taskLifecycle, taskCleanups, taskResumeAuthorization, taskReview, verifiedShipments } from './task-lifecycle.ts';
import { taskTarget } from './task-target.ts';
import { Store } from './store.ts';

// One line per user-requested task, derived from the durable records that already own it: goal
// grouping (a follow-up joins its goal), accepted workers on every revision, assessed outcomes,
// delivered reports, ordered follow-through, pending questions, stops, T3-registered pull requests
// and shipment receipts. It stores nothing of its own.

const ACTIVE_WORKER = new Set(['preparing', 'queued', 'starting', 'running', 'waiting']);
const ORDER = ['needs-input', 'working', 'checking', 'queued', 'blocked', 'failed', 'partial', 'ready-to-test', 'held', 'done', 'shipped'];
export const FINISHED = new Set(['done', 'shipped']);
const RECENT_FINISHED = 5;
const RECENT_MS = 12 * 60 * 60 * 1000;
const ATTENTION_MS = 24 * 60 * 60 * 1000;
// Retention: live work, questions and holds always show. Blocked, failed and partly done work shows
// for a day after its last update, test-ready work for 12 hours, and either stays while its ordered
// scope is unfinished. Finished work leaves the list for a short history of the 5 latest from the
// last 12 hours. Nothing here settles, closes or deletes a record.
const ALWAYS = new Set(['needs-input', 'working', 'queued', 'held']);
const ATTENTION = new Set(['blocked', 'failed', 'partial']);
const VERSION_PREFIX = /^\s*v?\d+\.\d+\.\d+(?:-[\w.]+)?\s*[:·-]\s*/i;

/** Each thread's model selection exactly as T3 accepted its launch. A later send to the same thread keeps it. */
export function acceptedSelections(store) {
  const rows = store.db.prepare("SELECT json_extract(value,'$.accepted.threadId') AS threadId, json_extract(value,'$.accepted.modelSelection') AS selection FROM settings WHERE (key GLOB 'native-mcp:*' OR key GLOB 'project-route:*') AND json_extract(value,'$.accepted.modelSelection.instanceId') IS NOT NULL").all();
  return new Map(rows.map((row) => [row.threadId, JSON.parse(row.selection)]));
}

/** The provider T3 accepted the thread with, named from the advertised catalog. Never guessed. */
export function workerIdentity(worker, selections: Map<unknown,unknown>                      , providers = []) {
  const selection = worker.modelSelection ?? selections.get(worker.threadId);
  if (!selection?.instanceId) return { provider: null, model: null };
  const advertised = providers.find(provider => provider.providerInstanceId === selection.instanceId);
  return {
    provider: { instanceId: selection.instanceId, driverKind: advertised?.driverKind ?? null, name: advertised?.displayName ?? selection.instanceId },
    model: selection.model ? advertised?.models?.find((model) => model.id === selection.model)?.label ?? selection.model : null,
  };
}

/** The readable part of a delivered report: its first summary paragraph, without headers, quotes or links. */
function reportSummary(text) {
  const lines = String(text ?? '').split('\n').slice(1);
  const paragraph = lines.join('\n').split(/\n\s*\n/).map(block => block.split('\n').filter(line => !/^\s*(?:>|- |\[)/.test(line)).join(' ')).find(block => humanText(block));
  return paragraph ? brief(humanText(paragraph), 180) : null;
}

function taskState({ live, questions, stopped, holds, rows, shipment, report, ordered, parts, lifecycle, cleanup, review }) {
  if (questions) return { state: 'needs-input', label: 'Needs your input' };
  if (live.some((status: string)         => ['starting', 'running', 'waiting'].includes(status))) return { state: 'working', label: 'Working' };
  if (live.length) return { state: 'queued', label: 'Starting' };
  if (stopped || ordered.some((entry: { gate: string; })                    => entry.gate === 'stopped')) return { state: 'held', label: 'Stopped' };
  // An explicit later hold outranks any earlier result: the remaining scope is waiting on the user.
  if (holds.length) return { state: 'held', label: 'On hold' };
  if (cleanup) return { state: 'blocked', label: shipment ? `Blocked after ${shipment.version ?? 'shipping'}` : 'Cleanup blocked' };
  if (review) return { state: 'ready-to-test', label: 'Ready to test' };
  if (lifecycle?.status === 'done') return { state: 'done', label: 'Done' };
  if (lifecycle?.status === 'shipped') return { state: 'shipped', label: shipment?.version ? `Shipped in ${shipment.version}` : 'Shipped' };
  const owners = rows.filter((row) => row.workers.length);
  const latest = owners.map((row) => row.outcome).filter(Boolean).sort((a, b) => String(b.assessedAt ?? '').localeCompare(String(a.assessedAt ?? '')))[0];
  if (latest?.status === 'blocked') return { state: 'blocked', label: shipment ? `Blocked after ${shipment.version ?? 'shipping'}` : 'Blocked' };
  if (latest?.status === 'failed') return { state: 'failed', label: 'Failed' };
  if (owners.some((row: { outcome: { status: string; }; })                                    => row.outcome?.status !== 'completed')) return { state: 'checking', label: 'Checking result' };
  if (parts.some((part: { state: string; })                     => part.state !== 'done')) return { state: 'partial', label: 'Partly done' };
  // A worker finishing, a PR merging, the user's test and a verified shipment are separate events.
  if (shipment) return shipment.partial ? { state: 'partial', label: 'Partly shipped' } : { state: 'shipped', label: shipment.version ? `Shipped in ${shipment.version}` : 'Shipped' };
  if (report?.phase === 'delivered' && report.status === 'completed' && !ordered.some((entry: { completion: string; })                          => entry.completion === 'shipment')) return { state: 'done', label: 'Done' };
  return { state: 'ready-to-test', label: 'Ready to test' };
}

export function workSummary(store: Store       , pendingInputs = [], now = Date.now()) {
  store = lifecycleSnapshot(store);
  const discovery = store.get('discovery'), providers = discovery?.providers ?? [];
  const projects = new Map((discovery?.projects ?? []).map((project) => [project.id, project]));
  const ordered = store.get('ordered-work')?.items ?? [];
  const cards = [...store.get('pull-request-cards', [])], selections = acceptedSelections(store);
  for (const coverage of store.get('release-coverages', [])) for (const pr of coverage.pullRequests ?? []) {
    if (!cards.some(card => card.url === pr.url)) cards.push({ ...pr, id: `github.com/${pr.repository.toLowerCase()}#${pr.number}`, workId: coverage.workId, linkedThreadId: coverage.threadId, linkedEnvironmentId: coverage.environmentId, state: 'merged', source: 'release-coverage' });
  }
  const reports = new Map();
  for (const row of store.db.prepare("SELECT value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.status') IS NOT NULL").all()) {
    const report = JSON.parse(row.value), at = report.deliveredAt ?? report.preparedAt ?? '';
    if (!report.event?.workId || report.phase === 'dismissed') continue;
    if ((reports.get(report.event.workId)?.at ?? '') <= at) reports.set(report.event.workId, { status: report.status, phase: report.phase, at, summary: reportSummary(report.text) });
  }
  const groups = new Map();
  for (const row of store.all('work', '1=1 ORDER BY created_at ASC')) {
    if (store.get(`work-kind:${row.id}`) === 'provider-control') continue;
    // Steering and follow-ups join the goal they were routed to, so one request stays one task.
    const id = store.get(`work-goal:${row.id}`) ?? row.id;
    const group = groups.get(id) ?? { id, rows: [] };
    group.rows.push({ ...row, workers: store.get(`workers:${row.id}`, []), outcome: store.get(`provider-outcome:${row.id}`) });
    groups.set(id, group);
  }
  const queue = new Map(store.get('queue', []).map((entry) => [entry.workId, entry]));
  // Older backends recorded the assessed outcome on the queue entry instead.
  for (const group of groups.values()) for (const row of group.rows) {
    const legacy = queue.get(row.id);
    row.outcome ??= legacy?.completion === 'assessed_outcome' ? { status: legacy.status, assessedAt: legacy.completedAt ?? legacy.updatedAt ?? row.updated_at } : null;
  }
  const items = [];
  const lifecycles = new Map([...groups.keys()].map(id => [id, taskLifecycle(store, id)]));
  for (const group of groups.values()) {
    const lifecycle = lifecycles.get(group.id);
    if (lifecycle?.status === 'superseded') continue;
    const owner = group.rows.find((row) => row.id === group.id) ?? group.rows[0];
    const goal = store.get(`goal:${group.id}`);
    const workers = group.rows.flatMap((row) => row.workers);
    if (!workers.length && !(goal?.version > 0)) continue;
    const workIds = new Set(group.rows.map((row) => row.id));
    const threads = [...new Map(workers.map((worker) => [worker.threadId, worker])).values()];
    const threadIds = new Set(threads.map(worker => worker.threadId));
    const bound = ordered.filter((entry: { workId: unknown; gate: string; })                                     => entry.workId && workIds.has(entry.workId) && entry.gate !== 'cancelled');
    const holds = bound.filter((entry: { gate: string; })                    => entry.gate === 'deferred');
    const resume = taskResumeAuthorization(store, group.id);
    if (resume) holds.push({ title: 'Waiting for provider usage reset', gate: 'usage-limit' });
    const latestReport = group.rows.map((row) => reports.get(row.id)).filter(Boolean).sort((a, b: { at: string; }                 ) => b.at.localeCompare(a.at))[0];
    const shipped = verifiedShipments(store, group.rows).sort((a, b) => String(b.shippedAt ?? '').localeCompare(String(a.shippedAt ?? '')));
    const contributions = [...groups.values()].filter(other => lifecycles.get(other.id)?.transfers?.some((transfer: { workId: unknown; })                       => workIds.has(transfer.workId)));
    const associatedWorkers = [...workers, ...contributions.flatMap(other => other.rows.flatMap((row) => row.workers))];
    const associatedThreads = [...new Map(associatedWorkers.map(worker => [`${worker.environmentId}:${worker.threadId}`, worker])).values()];
    const associatedIds = new Set([...workIds, ...contributions.flatMap(other => other.rows.map((row) => row.id))]);
    const projectId = workers[0]?.projectId ?? owner.project_id;
    const project = plain(projects.get(projectId)?.title ?? '');
    const cleanup = taskCleanups(store, group.id)[0];
    const review = taskReview(store, group.id);
    const { state, label } = taskState({
      live: threads.filter(worker => ACTIVE_WORKER.has(worker.status)).map(worker => worker.status),
      questions: pendingInputs.some(request => request.status === 'pending' && threadIds.has(request.threadId)),
      stopped: group.rows.some((row) => store.get(`stop:${row.id}`)), holds, rows: group.rows, ordered: bound,
      shipment: shipped[0], report: latestReport, parts: goal?.parts ?? [],
      lifecycle, cleanup, review,
    });
    const blockedPart = (goal?.parts ?? []).find((part: { state: string; })                     => part.state === 'blocked');
    const reason = state === 'held' ? (holds[0] ? brief(humanText(holds[0].title), 120) : null)
      : review ? review.needs
      : ['blocked', 'failed'].includes(state) ? cleanup?.reason ?? latestReport?.summary ?? (state === 'failed' ? 'The run failed before reporting a reason.' : 'The worker stopped at a blocker without a readable summary.')
      : null;
    const next = state === 'held' && resume ? 'Auto-resume authorized; native reset control is not armed'
      : state === 'held' && holds[0] ? 'Waiting for you to resume it'
      : review ? review.needs
      : state === 'blocked' && cleanup?.nextAction ? brief(humanText(cleanup.nextAction), 140)
      : blockedPart?.next ? brief(humanText(blockedPart.next), 140)
      : goal?.next?.[0] && !FINISHED.has(state) ? brief(humanText(goal.next[0]), 140) : null;
    const updatedAt = group.rows.reduce((latest: number        , row: { updated_at: number; }                         ) => row.updated_at > latest ? row.updated_at : latest, '');
    const age = now - Date.parse(updatedAt), openScope = !FINISHED.has(state) && (bound.some((entry: { gate: string; })                    => entry.gate !== 'deferred') || cleanup);
    if (!ALWAYS.has(state) && !openScope && !(age < (ATTENTION.has(state) ? ATTENTION_MS : RECENT_MS))) continue;
    const title = withoutProject(plain(taskTitle(goal, workers, owner.request)).replace(/\s*\[tot:[^\]]*\]/g, ''), project).replace(VERSION_PREFIX, '');
    items.push({
      id: group.id, title: title || brief(owner.request, 80), project, projectId: projectId && projectId !== '__workspace__' ? projectId : null, state, label,
      reason, next, progress: FINISHED.has(state) || ['blocked', 'failed', 'held'].includes(state) ? null : latestReport?.summary ?? (goal?.summary ? brief(humanText(goal.summary), 180) : null),
      asked: brief(owner.request, 140), updatedAt, threadId: threads.at(-1)?.threadId ?? null,
      workIds: [...workIds], followUps: group.rows.filter((row) => row.id !== owner.id && row.request).length,
      projects: [...new Set(associatedWorkers.map(worker => worker.projectId))].filter(id => projects.has(id)).map(id => ({ id, title: plain(projects.get(id).title) })),
      lifecycle, resume, contributions: contributions.map(other => ({ workId: other.id, ...lifecycles.get(other.id) })),
      review, targetVersion: taskTarget(store, group.id, projectId)?.version ?? null,
      versionState: taskTarget(store, group.id, projectId)?.version ?? 'Unreleased',
      shippedVersion: shipped.find((release) => !release.partial)?.version ?? null,
      releaseCoverage: store.get('release-coverages', []).filter((entry) => associatedIds.has(entry.workId)),
      contributionVersions: associatedWorkers.map(worker => ({ threadId: worker.threadId, runId: worker.runId, projectId: worker.projectId, targetVersion: worker.targetVersion ?? taskTarget(store, worker.assignmentWorkId ?? group.id, worker.projectId)?.version ?? null,
        releases: store.get('release-coverages', []).filter((entry) => entry.environmentId === worker.environmentId && entry.threadId === worker.threadId && entry.runId === worker.runId).map((entry) => ({ version: entry.version, releaseId: entry.releaseId, commit: entry.commit })) })),
      threads: associatedThreads.map(worker => ({ threadId: worker.threadId, projectId: worker.projectId, title: plain(worker.title ?? '').replace(/\s*\[tot:[^\]]*\]/g, '').replace(VERSION_PREFIX, ''), status: worker.status, ...workerIdentity(worker, selections, providers) })),
      // Linked only by T3's own registration: the PR's owning request or its registered thread.
      pullRequests: cards.filter(card => [{ workId: card.workId, threadId: card.linkedThreadId }, ...(card.associations ?? [])].some(link => associatedIds.has(link.workId) || associatedThreads.some(worker => worker.threadId === link.threadId))).map(card => ({ id: card.id, url: card.url, repository: card.repository, number: card.number, title: plain(card.title ?? ''), state: card.state ?? null, isDraft: Boolean(card.isDraft), checks: card.checks ?? null, live: card.source === 'github_live', associations: card.associations ?? [],
        versions: store.get('release-coverages', []).filter((entry) => entry.pullRequests?.some((pr) => pr.repository.toLowerCase() === card.repository.toLowerCase() && pr.number === card.number)).map((entry) => ({ version: entry.version, releaseId: entry.releaseId })) })),
      shipments: shipped.map((release) => ({ version: release.version ?? null, shippedAt: release.shippedAt ?? null, commitUrl: release.commitUrl ?? null })),
      remaining: bound.filter((entry: { gate: string; })                    => entry.gate === 'deferred' || entry.gate === 'check').map((entry) => ({ title: brief(humanText(entry.title), 100), gate: entry.gate })),
    });
  }
  for (const entry of ordered) {
    if (entry.workId || entry.gate === 'cancelled') continue;
    items.push({ id: `ordered:${entry.id}`, title: plain(entry.title), project: '', projectId: null, state: entry.gate === 'continue' ? 'queued' : 'held',
      label: { continue: 'Queued', check: 'Asks before starting', stopped: 'Stopped', deferred: 'On hold' }[entry.gate] ?? 'Queued',
      reason: null, next: entry.gate === 'deferred' ? 'Waiting for you to resume it' : null, progress: null, asked: '', updatedAt: '', threadId: null,
      workIds: [], followUps: 0, threads: [], pullRequests: [], shipments: [], remaining: [] });
  }
  const open = items.filter(item => !FINISHED.has(item.state)).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.updatedAt.localeCompare(a.updatedAt));
  const finished = items.filter(item => FINISHED.has(item.state)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT_FINISHED);
  return { items: [...open, ...finished] };
}
