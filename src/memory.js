import { WORKSPACE_ID } from './engine.js';
import { knowledgeDetails } from './knowledge.js';

// Durable history retrieval is independent of a finite provider context window.
export function readMemory(store, { projectId = WORKSPACE_ID, query = '', before, limit = 20 } = {}) {
  const authorized = new Set(store.get('discovery')?.projects?.map(p => p.id) ?? []);
  if (projectId !== WORKSPACE_ID && !authorized.has(projectId)) throw new Error('This project is not in the authorized T3 inventory.');
  const scopes = projectId === WORKSPACE_ID ? [WORKSPACE_ID, ...authorized] : [projectId];
  const scope = `project_id IN (${scopes.map(() => '?').join(',')})`;
  const totalMessages = store.db.prepare(`SELECT count(*) AS total FROM messages WHERE ${scope}`).get(...scopes).total;
  const firstUserMessage = store.all('messages', `${scope} AND role='user' ORDER BY created_at,rowid LIMIT 1`, ...scopes)[0] ?? null;
  const count = Math.max(1, Math.min(50, Math.floor(Number(limit) || 20)));
  const conditions = [scope]; const values = [...scopes];
  if (query) {
    for (const term of query.trim().slice(0, 500).split(/\s+/).filter(Boolean).slice(0, 12)) {
      conditions.push("text LIKE ? ESCAPE '\\'");
      values.push(`%${term.replace(/[\\%_]/g, c => '\\' + c)}%`);
    }
  }
  let boundary;
  if (before) {
    boundary = store.db.prepare(`SELECT rowid,created_at FROM messages WHERE id=? AND ${scope}`).get(before, ...scopes);
    if (!boundary) throw new Error('Unknown history cursor in this scope.');
    conditions.push('(created_at < ? OR (created_at = ? AND rowid < ?))');
    values.push(boundary.created_at, boundary.created_at, boundary.rowid);
  }
  const messages = store.all('messages', `${conditions.join(' AND ')} ORDER BY created_at DESC,rowid DESC LIMIT ?`, ...values, count + 1);
  const hasMore = messages.length > count;
  const results = messages.slice(0, count);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12);
  const scopeSet = new Set(scopes);
  const storedNotes = store.all('knowledge').filter(note => scopeSet.has(note.project_id) && terms.every(term => `${note.text} ${note.details ?? ''}`.toLowerCase().includes(term)))
    .map(note => ({ projectId: note.project_id, text: note.text, ...knowledgeDetails(note), updatedAt: note.updated_at, source: 'stored knowledge; not a fresh live check' }));
  return { scope: projectId, totalMessages, firstUserMessage, storedNotes, results, hasMore, nextCursor: hasMore ? results.at(-1).id : null };
}
