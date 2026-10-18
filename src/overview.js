import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export async function overview(t3, store) {
  const coordinators = new Set(store.all('coordinators').map(c => c.thread_id));
  const providers = store.get('discovery')?.providers ?? [];
  const projects = []; let cursor = 0;
  do {
    const page = await t3.call('t3_project_list', { limit: 100, cursor });
    projects.push(...page.projects); cursor = page.nextCursor;
  } while (cursor != null);
  const rows = [];
  // Bound local git subprocesses and T3 reads, rather than spawning per project at once.
  for (let index = 0; index < projects.length; index += 4) {
    rows.push(...await Promise.all(projects.slice(index, index + 4).map(async project => {
      let threads = []; let error = null; let next = 0;
      try {
        do {
          const page = await t3.call('t3_thread_list', { projectId: project.id, limit: 100, cursor: next, includeSubagents: true, settled: false });
          threads.push(...page.threads.filter(t => !coordinators.has(t.threadId))); next = page.nextCursor;
        } while (next != null);
      } catch (e) { error = e.message; }
      let changes = null; let gitError = null;
      try {
        const { stdout } = await exec('git', ['-C', project.workspaceRoot, 'status', '--porcelain=v1', '-z', '--untracked-files=normal'],
          { timeout: 5000, maxBuffer: 2 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
        const entries = stdout.split('\0').filter(Boolean); let count = 0;
        for (let i = 0; i < entries.length; i++) { count++; if (/[RC]/.test(entries[i].slice(0, 2))) i++; }
        changes = count;
      } catch { gitError = 'Git status unavailable for this project root'; }
      const prs = [...new Map(threads.filter(t => t.linkedPullRequest).map(t => [t.linkedPullRequest.url, t.linkedPullRequest])).values()];
      return { id: project.id, title: project.title, workspaceRoot: project.workspaceRoot, changes, gitError, error,
        threads: threads.map(t => ({ id: t.threadId, title: t.title, status: t.status, settled: t.settled, parentThreadId: t.parentThreadId,
          providerInstanceId: t.providerInstanceId, model: t.model, driverKind: providers.find(p => p.providerInstanceId === t.providerInstanceId)?.driverKind })), prs,
        running: threads.filter(t => ['preparing', 'starting', 'running', 'queued'].includes(t.status)).length,
        waiting: threads.filter(t => t.status === 'waiting').length };
    })));
  }
  return { checkedAt: new Date().toISOString(), projects: rows,
    running: rows.reduce((s, p) => s + p.running, 0), waiting: rows.reduce((s, p) => s + p.waiting, 0),
    goals: store.all('work', '1 ORDER BY created_at DESC').map(w => ({ id: w.id, projectId: w.project_id, request: w.request, status: w.status, threadId: w.thread_id, error: w.error })),
    limits: 'Local changes cover registered project roots. PR links come from unsettled T3 threads and do not indicate whether a PR is open. This is not a complete inventory from your repository host.' };
}
