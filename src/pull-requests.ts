import type { T3 } from './t3.ts';
import { sourceClient, assertWorker, isTotSource } from './connections.ts';
// Adapted from T3 ThreadStatusIndicators' host/repository/number identity and
// list_thread_pull_requests snapshots. Tot persists references, never T3 state.
// Adapted from T3 ThreadStatusIndicators' host/repository/number identity and
// list_thread_pull_requests snapshots. Tot persists references, never T3 state.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Store } from './store.ts';
import type { WorkRow } from './shared/records.ts';
const execute = promisify(execFile);

export function pullRequestIdentity(pr) {
  const url = new URL(pr.url);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || typeof pr.repository !== 'string' || !Number.isSafeInteger(pr.number) || pr.number < 1 || pr.host?.toLowerCase() !== url.host.toLowerCase()) throw new Error('Invalid T3 pull request reference.');
  const host = url.hostname === 'cursor.com' && url.pathname.startsWith('/codebase/') ? 'origin.cursor.com' : url.host.toLowerCase();
  return `${host}/${pr.repository.toLowerCase()}#${pr.number}`;
}
export function githubSnapshot(value) {
  const checks = value.statusCheckRollup;
  return { title: value.title, state: value.state?.toLowerCase(), isDraft: value.isDraft, headBranch: value.headRefName, baseBranch: value.baseRefName,
    checks: Array.isArray(checks) ? { total: checks.length, passed: checks.filter(check => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(check.conclusion) || check.state === 'SUCCESS').length, failed: checks.filter(check => ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'].includes(check.conclusion) || ['FAILURE', 'ERROR'].includes(check.state)).length, pending: checks.filter(check => ['QUEUED', 'IN_PROGRESS', 'PENDING', 'WAITING', 'REQUESTED'].includes(check.status ?? check.state)).length } : null,
    review: value.reviewDecision || null, mergeState: value.mergeStateStatus || null };
}
export async function syncPullRequests(store: Store       , t3: T3, work: WorkRow, { readGithub } = {}) {
  const now = Date.now(), key = `pr-check:${work.id}` as const;
  if (now - store.get(key, 0) < 30000) return;
  store.set(key, now);
  const cards = store.get('pull-request-cards', []);
  const threads = [...(isTotSource(store.get(`work-source:${work.id}`)) ? [] : [{ threadId: work.thread_id, client: sourceClient(store, t3, work) }]), ...store.get(`workers:${work.id}`, []).map((worker: null|undefined)                 => { assertWorker(store, t3, work.id, worker); return { threadId: worker.threadId, client: t3 }; })].filter(reference => reference.threadId);
  // Cards are one shared array, and GitHub reads stay serial so a later card sees the earlier write.
  for (const { threadId, client } of threads) {
    let linked;
    try {
      // eslint-disable-next-line react-doctor/async-await-in-loop -- pull-request cards share one array across threads
      linked = await client.call('list_thread_pull_requests', { threadId });
    }
    catch { continue; } // Unsupported grants leave existing references intact.
    for (const pr of linked.pullRequests ?? []) {
      let id; try { id = pullRequestIdentity(pr); } catch { continue; }
      const previous = cards.find((card: { id: string; })                  => card.id === id);
      if (previous?.host === 'origin.cursor.com' && pr.host === 'cursor.com') continue;
      const associations = [...new Map([...(previous?.associations ?? []), ...(previous?.linkedThreadId && !previous.associations?.some((link) => link.threadId === previous.linkedThreadId && link.workId === previous.workId && link.environmentId === previous.linkedEnvironmentId) ? [{ workId: previous.workId, threadId: previous.linkedThreadId, environmentId: previous.linkedEnvironmentId }] : []),
        { workId: work.id, threadId, environmentId: client.connection()?.environmentId, projectId: store.get(`workers:${work.id}`, []).find((worker) => worker.threadId === threadId)?.projectId ?? work.project_id }]
        .map(link => [JSON.stringify([link.environmentId, link.threadId, link.workId]), link])).values()];
      let card = { ...previous, ...pr, id, workId: previous?.workId ?? work.id, linkedThreadId: threadId, linkedEnvironmentId: client.connection()?.environmentId, associations, checkedAt: new Date(now).toISOString(), source: 't3_snapshot', checks: null, review: null, mergeState: null };
      if (pr.host.toLowerCase() === 'github.com') {
        try {
          const read = readGithub ?? (async () => JSON.parse((await execute('gh', ['pr', 'view', String(pr.number), '--repo', pr.repository, '--json', 'title,state,isDraft,headRefName,baseRefName,statusCheckRollup,reviewDecision,mergeStateStatus,url'], { timeout: 10000, maxBuffer: 500000 })).stdout));
          // eslint-disable-next-line react-doctor/async-await-in-loop -- each card updates the shared cards array before the next GitHub read
          const fresh = await read(pr);
          if (fresh.url !== pr.url) throw new Error('GitHub returned a different PR.');
          card = { ...card, ...githubSnapshot(fresh), source: 'github_live', error: undefined };
        } catch { card.error = 'Live GitHub status unavailable; showing T3’s last known snapshot.'; }
      }
      const index = cards.findIndex((card: { id: string; })                  => card.id === id);
      if (index < 0) cards.push(card); else cards[index] = card;
    }
  }
  store.set('pull-request-cards', cards);
}
