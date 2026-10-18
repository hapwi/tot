import { validateScope } from './queue.js';

export function knowledgeDetails(row) { try { return JSON.parse(row?.details ?? '{}'); } catch { return {}; } }
export function updateKnowledge(store, input) {
  validateScope(store, input.projectId);
  const now = new Date().toISOString();
  const row = store.all('knowledge', 'project_id=?', input.projectId)[0] ?? { project_id: input.projectId, text: '', updated_at: now };
  const details = knowledgeDetails(row);
  if (input.action === 'brief') {
    const allowed = ['purpose', 'architecture', 'releaseProcess', 'priorities', 'knownProblems'];
    if (!input.brief || Object.keys(input.brief).some(key => !allowed.includes(key)) || Object.values(input.brief).some(value => typeof value !== 'string' || value.length > 3000)) throw new Error('Use concise purpose, architecture, releaseProcess, priorities and knownProblems fields.');
    if (!Array.isArray(input.sources) || !input.sources.length || input.sources.length > 20 || input.sources.some(source => typeof source.reference !== 'string' || !source.reference.trim() || source.reference.length > 1000 || !Number.isFinite(Date.parse(source.observedAt)))) throw new Error('Each brief needs source references and observedAt dates.');
    details.brief = { ...details.brief, ...input.brief, sources: input.sources.map(s => ({ reference: s.reference, observedAt: s.observedAt })), updatedAt: now };
  } else if (input.action === 'correct') {
    if (typeof input.key !== 'string' || !/^[a-z0-9.-]{1,100}$/.test(input.key) || typeof input.fact !== 'string' || !input.fact.trim() || input.fact.length > 3000) throw new Error('A correction needs a stable fact key and a concise replacement fact.');
    const corrections = details.corrections ?? {};
    const previous = corrections[input.key];
    const replace = input.replaces ?? previous?.fact;
    if (replace) {
      if (typeof replace !== 'string' || replace.length > 6000) throw new Error('Use the exact superseded fact.');
      row.text = row.text.replaceAll(replace, '');
    }
    corrections[input.key] = { fact: input.fact.trim(), source: input.source?.slice(0, 1000) || 'Explicit user correction', updatedAt: now };
    if (Object.keys(corrections).length > 100) throw new Error('This scope has too many correction keys.');
    details.corrections = corrections;
  } else throw new Error('Choose brief or correct.');
  store.put('knowledge', { ...row, updated_at: now, details: JSON.stringify(details) });
  return { projectId: input.projectId, text: row.text, ...details, updatedAt: now, freshness: 'stored knowledge; not a live check' };
}
